//! Build a temporary school with shared physical resources and department-local
//! curricula. Projection always uses the original inputs, never the temporary
//! locks, names or aggregate preferences used during the search.
use crate::{
    Placement, Report, Room, School, Teacher, Weights,
    compile::{JOINT, JointScope, MAX_BUILDINGS, Problem, UNREACHABLE},
    read_assignments, review, search, solve_compiled, validate_plan,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    time::Instant,
};

#[derive(Debug, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Department {
    pub id: i64,
    pub name: String,
    pub school: School,
    #[serde(default)]
    pub assignments: BTreeMap<String, Placement>,
}

impl Department {
    fn key(&self, local: &str) -> String {
        format!("{}·{} / {local}", self.id, self.name)
    }
}

#[derive(Debug, Serialize)]
pub struct DepartmentReport {
    pub id: i64,
    pub report: Report,
}

#[derive(Debug, Serialize)]
pub struct JointReport {
    pub departments: Vec<DepartmentReport>,
    pub report: Report,
    pub shared_teachers: Vec<String>,
    pub shared_rooms: Vec<String>,
}

/// Schedule the entire school, or freeze all departments except one for an edit.
pub fn joint(
    departments: &[Department],
    editable_department: Option<i64>,
) -> Result<JointReport, String> {
    if let Some(id) = editable_department
        && !departments.iter().any(|d| d.id == id)
    {
        return Err(format!("待调整的学院 {id} 不在联合排课范围内"));
    }
    run(departments, Mode::Solve(editable_department))
}

/// Check the exact current placements including inter-department transfers.
pub fn joint_review(departments: &[Department]) -> Result<JointReport, String> {
    run(departments, Mode::Review)
}

/// Use teacher and student quality as the primary objective, even when
/// the currently saved timetable has no hard conflicts.
pub fn joint_optimize(departments: &[Department]) -> Result<JointReport, String> {
    run(departments, Mode::Optimize)
}

#[derive(Clone, Copy)]
enum Mode {
    Review,
    Solve(Option<i64>),
    Optimize,
}

impl Mode {
    fn frozen(self, id: i64) -> bool {
        match self {
            Self::Review => true,
            Self::Optimize => false,
            Self::Solve(editable) => editable.is_some_and(|key| key != id),
        }
    }
}

fn union(target: &mut Vec<String>, incoming: &[String]) {
    target.extend_from_slice(incoming);
    target.sort_unstable();
    target.dedup();
}

fn merge_teacher(t: &mut Teacher, other: &Teacher) {
    t.max_daily = t.max_daily.min(other.max_daily);
    // Leave is a weekly hard constraint; it must not erase normal preferences.
    t.leave.extend_from_slice(&other.leave);
    union(&mut t.blocked, &other.blocked);
    union(&mut t.prefer, &other.prefer);
    union(&mut t.avoid, &other.avoid);
    // A prohibition wins over both preferences. Between two soft signals,
    // keep the request to avoid the time rather than encouraging it.
    t.avoid.retain(|v| !t.blocked.contains(v));
    t.prefer
        .retain(|v| !t.blocked.contains(v) && !t.avoid.contains(v));
}

fn merge_rooms(
    school: &mut School,
    origins: &mut HashMap<String, (usize, String)>,
    shared: &mut BTreeSet<String>,
    d: &Department,
) -> Result<(), String> {
    for room in &d.school.rooms {
        if let Some((index, origin)) = origins.get(&room.name) {
            let registered: &mut Room = &mut school.rooms[*index];
            if registered.kind != room.kind
                || registered.capacity != room.capacity
                || registered.building != room.building
            {
                return Err(format!(
                    "「{origin}」和「{}」的同名教室「{}」资料不一致。请核对教学楼、教室类型和容量，若为不同教室请分别命名",
                    d.name, room.name
                ));
            }
            union(&mut registered.blocked, &room.blocked);
            shared.insert(room.name.clone());
        } else {
            origins.insert(room.name.clone(), (school.rooms.len(), d.name.clone()));
            school.rooms.push(room.clone());
        }
    }
    Ok(())
}

fn add_curriculum(school: &mut School, d: &Department, frozen: bool) {
    let local = &d.school;
    for mut student in local.students.iter().cloned() {
        student.group = student.group.map(|g| d.key(&g));
        student.lessons = student.lessons.iter().map(|key| d.key(key)).collect();
        school.students.push(student);
    }
    for mut group in local.groups.iter().cloned() {
        group.name = d.key(&group.name);
        school.groups.push(group);
    }
    for mut l in local.lessons.iter().cloned() {
        if frozen {
            // Original data and locks were already checked against this exact plan.
            l.lock = Some(d.assignments[&l.id].clone());
        }
        l.id = d.key(&l.id);
        l.course = d.key(&l.course);
        l.groups = l.groups.iter().map(|g| d.key(g)).collect();
        school.lessons.push(l);
    }
    for (course, &value) in &local.intensity {
        school.intensity.insert(d.key(course), value);
    }
    for mut rule in local.rules.iter().filter(|r| r.enabled).cloned() {
        if !rule.kind.teacher() && local.groups.is_empty() {
            // Empty targets would otherwise select all groups of other departments.
            continue;
        }
        rule.id = d.key(&rule.id);
        rule.courses = rule.courses.iter().map(|c| d.key(c)).collect();
        // Expand "all" before merging to prevent policy leakage. When shared,
        // a teacher has one agenda, including classes in other departments.
        rule.targets = if rule.kind.teacher() {
            if rule.targets.is_empty() {
                local.teachers.iter().map(|t| t.name.clone()).collect()
            } else {
                rule.targets
            }
        } else if rule.targets.is_empty() {
            local.groups.iter().map(|g| d.key(&g.name)).collect()
        } else {
            rule.targets.iter().map(|g| d.key(g)).collect()
        };
        school.rules.push(rule);
    }
}

struct MapPart {
    indexes: Vec<usize>,
    shortest: Vec<Vec<u32>>,
    frozen_report: Option<Report>,
}

// Missing edges are not zero-minute walks. Shared buildings link otherwise
// independent directed maps; never make up connections between disconnected maps.
fn merge_maps(
    school: &mut School,
    departments: &[Department],
    mode: Mode,
) -> Result<Vec<MapPart>, String> {
    let names: BTreeSet<_> = departments
        .iter()
        .flat_map(|d| d.school.buildings.iter().cloned())
        .collect();
    let n = names.len();
    if n > MAX_BUILDINGS {
        return Err(format!(
            "全校合计 {n} 栋教学楼，超过 {MAX_BUILDINGS} 栋上限"
        ));
    }
    school.buildings = names.into_iter().collect();
    let building: BTreeMap<_, _> = school
        .buildings
        .iter()
        .enumerate()
        .map(|(i, b)| (b, i))
        .collect();
    school.walk = vec![vec![UNREACHABLE; n]; n];
    let mut sources = vec![vec![""; n]; n];
    let mut parts = Vec::new();
    for d in departments {
        let start = Instant::now();
        let local =
            Problem::compile(&d.school).map_err(|e| format!("「{}」配置有误。{e}", d.name))?;
        let frozen_report = if mode.frozen(d.id) {
            let report = read_assignments(&local, &d.assignments)
                .and_then(|cal| validate_plan(&local, &cal, 0, start))
                .map_err(|e| format!("「{}」现有课表复核失败。{e}", d.name))?;
            Some(report)
        } else {
            None
        };
        let indexes: Vec<_> = d.school.buildings.iter().map(|b| building[b]).collect();
        for (i, &a) in indexes.iter().enumerate() {
            for (j, &b) in indexes.iter().enumerate() {
                let old = school.walk[a][b];
                let minutes = d.school.walk[i][j];
                if old != UNREACHABLE && old != minutes {
                    return Err(format!(
                        "「{}」和「{}」登记的 {} → {} 步行时间不一致，分别为 {old} 分钟和 {minutes} 分钟，请统一楼间步行数据",
                        sources[a][b], d.name, school.buildings[a], school.buildings[b]
                    ));
                }
                sources[a][b] = &d.name;
                school.walk[a][b] = minutes;
            }
        }
        parts.push(MapPart {
            indexes,
            shortest: local.walk,
            frozen_report,
        });
    }
    Ok(parts)
}

fn verify_routes(pb: &Problem, departments: &[Department], maps: &[MapPart]) -> Result<(), String> {
    // An externally supplied shortcut could otherwise pass the global hard
    // margin while making the projected timetable fail its local review.
    for (d, map) in departments.iter().zip(maps) {
        for (i, &a) in map.indexes.iter().enumerate() {
            for (j, &b) in map.indexes.iter().enumerate() {
                if pb.walk[a][b] != map.shortest[i][j] {
                    return Err(format!(
                        "「{}」的 {} → {} 最短步行时间为 {} 分钟，合并楼间路线后为 {} 分钟。请先统一通行数据",
                        d.name,
                        pb.school.buildings[a],
                        pb.school.buildings[b],
                        map.shortest[i][j],
                        pb.walk[a][b]
                    ));
                }
            }
        }
    }
    Ok(())
}

fn fixed_overlaps(school: &School) -> Result<(), String> {
    // Report both original departments before a generic aggregate teacher
    // capacity check can obscure a pair of incompatible locks.
    for (i, l) in school.lessons.iter().enumerate() {
        let Some(a) = &l.lock else { continue };
        for other in &school.lessons[..i] {
            let Some(b) = &other.lock else { continue };
            if a.day != b.day || a.period != b.period {
                continue;
            }
            let Some(w) = l.weeks.iter().find(|w| other.weeks.contains(w)) else {
                continue;
            };
            let mut overlap = vec![];
            if l.teacher == other.teacher {
                overlap.push(format!("教师「{}」", l.teacher));
            }
            if a.room == b.room {
                overlap.push(format!("教室「{}」", a.room));
            }
            if !overlap.is_empty() {
                return Err(format!(
                    "第 {w} 周，周{}第 {} 大节，{} 与 {} 同时占用{}。请调整课次或解除锁定",
                    ["一", "二", "三", "四", "五"][a.day - 1],
                    a.period,
                    other.id,
                    l.id,
                    overlap.join("和")
                ));
            }
        }
    }
    Ok(())
}

fn run(departments: &[Department], mode: Mode) -> Result<JointReport, String> {
    let start = Instant::now();
    if departments.len() < 2 {
        return Err("联合排课至少需要两个学院".into());
    }
    let total: usize = departments.iter().map(|d| d.school.lessons.len()).sum();
    if total > JOINT.lessons {
        return Err(format!(
            "全校合计 {total} 个课次，最多支持 {} 个课次",
            JOINT.lessons
        ));
    }
    let groups: usize = departments.iter().map(|d| d.school.groups.len()).sum();
    let registrations: usize = departments.iter().map(|d| d.school.students.len()).sum();
    if registrations > crate::students::MAX_RECORDS {
        return Err(format!(
            "全校合计 {registrations} 条学生记录，最多支持 {} 条",
            crate::students::MAX_RECORDS
        ));
    }
    let rules = departments
        .iter()
        .flat_map(|d| &d.school.rules)
        .filter(|r| r.enabled)
        .count();
    if groups > JOINT.groups || departments.len() > JOINT.groups {
        return Err(format!(
            "全校合计 {groups} 个学生组，最多支持 {} 个学生组",
            JOINT.groups
        ));
    }
    if rules > JOINT.rules {
        return Err(format!(
            "全校合计启用 {rules} 条规则，最多支持 {} 条启用规则",
            JOINT.rules
        ));
    }
    let mut ids = BTreeSet::new();
    let first = &departments[0];
    let mut weights = Weights {
        teacher: 0,
        travel: 0,
        rhythm: 0,
    };
    for d in departments {
        if d.id <= 0 || d.name.trim().is_empty() || !ids.insert(d.id) {
            return Err(format!(
                "学院名称为空或编号无效、重复。编号 {}，名称「{}」",
                d.id, d.name
            ));
        }
        if d.school.weeks != first.school.weeks || d.school.periods != first.school.periods {
            return Err(format!(
                "「{}」与「{}」的教学周数或大节起止时间不一致，请先统一校历",
                first.name, d.name
            ));
        }
    }
    let mut school = School {
        title: "全校联合排课".into(),
        weeks: first.school.weeks,
        periods: first.school.periods.clone(),
        buffer: 0,
        buildings: vec![],
        walk: vec![],
        rooms: vec![],
        teachers: vec![],
        groups: vec![],
        students: vec![],
        lessons: vec![],
        rules: vec![],
        intensity: BTreeMap::new(),
        weights: first.school.weights.clone(),
    };
    let maps = merge_maps(&mut school, departments, mode)?;
    let mut previous = BTreeMap::new();
    let mut shared_teachers = BTreeSet::new();
    let mut shared_rooms = BTreeSet::new();
    let mut teachers = HashMap::<&str, usize>::new();
    let mut origins = HashMap::new();
    let mut owners = Vec::new();
    let mut access = Vec::new();
    let mut student_buffers = Vec::with_capacity(registrations);
    for (index, d) in departments.iter().enumerate() {
        let frozen = mode.frozen(d.id);
        for t in &d.school.teachers {
            if let Some(&i) = teachers.get(t.name.as_str()) {
                merge_teacher(&mut school.teachers[i], t);
                shared_teachers.insert(t.name.clone());
            } else {
                teachers.insert(&t.name, school.teachers.len());
                school.teachers.push(t.clone());
            }
        }
        merge_rooms(&mut school, &mut origins, &mut shared_rooms, d)?;
        let allowed: BTreeSet<_> = d.school.rooms.iter().map(|r| r.name.as_str()).collect();
        access.push(allowed);
        owners.extend(std::iter::repeat_n(index, d.school.lessons.len()));
        student_buffers.extend(std::iter::repeat_n(
            d.school.buffer,
            d.school.students.len(),
        ));
        add_curriculum(&mut school, d, frozen);
        for (id, placement) in &d.assignments {
            previous.insert(d.key(id), placement.clone());
        }
        weights.teacher += d.school.weights.teacher;
        weights.travel += d.school.weights.travel;
        weights.rhythm += d.school.weights.rhythm;
    }
    let n = departments.len() as u32;
    let mean = |v| (v + n / 2) / n;
    school.weights = Weights {
        teacher: mean(weights.teacher),
        travel: mean(weights.travel),
        rhythm: mean(weights.rhythm),
    };
    fixed_overlaps(&school)?;
    let permits = |i: usize, room: &str| access[owners[i]].contains(room);
    let mut pb = Problem::compile_scoped(
        &school,
        Some(JointScope {
            permits: &permits,
            student_buffers: &student_buffers,
        }),
    )
    .map_err(|e| format!("合并学院后，{e}"))?;
    // Match the person indexes in Problem. A shared teacher needs the strictest
    // buffer of their departments. Other people keep their own campus policy.
    let mut group_start = school.teachers.len();
    for d in departments {
        for teacher in &d.school.teachers {
            let buffer = &mut pb.buffers[teachers[teacher.name.as_str()]];
            *buffer = (*buffer).max(d.school.buffer);
        }
        let end = group_start + d.school.groups.len();
        pb.buffers[group_start..end].fill(d.school.buffer);
        group_start = end;
    }
    verify_routes(&pb, departments, &maps)?;
    // A complete valid snapshot already achieves zero changes. Skipping search
    // is important for large schools and makes repeat previews idempotent.
    let existing = read_assignments(&pb, &previous).and_then(|cal| {
        let report = validate_plan(&pb, &cal, 0, start)?;
        Ok((cal, report))
    });
    let report = match (mode, existing) {
        (Mode::Optimize, Ok((cal, _))) => {
            let old = cal.placed.clone();
            let (best, evaluations) = search::improve(&pb, cal, &old, search::Goal::Quality);
            validate_plan(&pb, &best, evaluations, start)?
        }
        (_, Ok((_, report))) => report,
        (Mode::Review, Err(error)) => return Err(error),
        (Mode::Solve(_), Err(_)) => {
            solve_compiled(&pb, Some(&previous), start, search::Goal::Stability)?
        }
        (Mode::Optimize, Err(_)) => {
            solve_compiled(&pb, Some(&previous), start, search::Goal::Quality)?
        }
    };
    let mut results = Vec::with_capacity(departments.len());
    for (d, map) in departments.iter().zip(maps) {
        if let Some(report) = map.frozen_report {
            // These exact assignments were verified before adding temporary locks.
            results.push(DepartmentReport { id: d.id, report });
            continue;
        }
        let assignments = d
            .school
            .lessons
            .iter()
            .map(|l| (l.id.clone(), report.assignments[&d.key(&l.id)].clone()))
            .collect();
        let local = review(&d.school, &assignments)
            .map_err(|e| format!("「{}」分院复核失败。{e}", d.name))?;
        results.push(DepartmentReport {
            id: d.id,
            report: local,
        });
    }
    Ok(JointReport {
        departments: results,
        report,
        shared_teachers: shared_teachers.into_iter().collect(),
        shared_rooms: shared_rooms.into_iter().collect(),
    })
}
