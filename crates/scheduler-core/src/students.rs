//! A registration in a department contributes the student's class meetings
//! and their individual choices. Combine registrations by campus ID, then
//! coalesce identical timetables so search cost follows distinct itineraries.
use crate::School;
use std::collections::{BTreeMap, HashMap, HashSet};

pub const MAX_RECORDS: usize = 100_000;
const MAX_LOCAL: usize = 10_000;

pub struct Cohort {
    pub label: String,
    pub size: u32,
    pub buffer: u32,
    pub max_daily: usize,
}

pub struct Roster {
    pub count: usize,
    pub cross_department: usize,
    pub cohorts: Vec<Cohort>,
    // Head counts to use for travel statistics. Group rules and room occupancy
    // still use the full declared size, including registered group members.
    pub remaining: Vec<u32>,
    pub attendance: u64,
}

pub struct Enrollment {
    pub roster: Roster,
    pub extra_seats: Vec<u32>,
    pub by_lesson: Vec<Vec<usize>>,
}

#[derive(Default)]
struct Route {
    registrations: usize,
    meetings: Vec<usize>,
    buffer: u32,
    max_daily: usize,
}

// A temporary split changes an instructor or placement, never the course or
// the roster. Series IDs are local to the department, including after import.
fn check_series(
    school: &School,
    lessons: &HashMap<&str, usize>,
) -> Result<Vec<(usize, usize)>, String> {
    let mut links = Vec::new();
    let mut occupied = HashMap::new();
    for (child, part) in school.lessons.iter().enumerate() {
        let Some(id) = &part.series_id else { continue };
        let &root = lessons
            .get(id.as_str())
            .ok_or_else(|| format!("临时任务「{}」的原任务「{id}」不存在", part.id))?;
        let original = &school.lessons[root];
        if root == child || original.series_id.is_some() {
            return Err(format!(
                "临时任务「{}」须直接指向原任务，不能引用自身或其他临时任务",
                part.id
            ));
        }
        if part.course != original.course
            || part.groups.len() != original.groups.len()
            || part.groups.iter().any(|g| !original.groups.contains(g))
        {
            return Err(format!(
                "临时任务「{}」的课程名和班级须与原任务「{id}」一致",
                part.id
            ));
        }
        let weeks = occupied
            .entry(root)
            .or_insert_with(|| original.weeks.iter().copied().collect::<HashSet<_>>());
        for &w in &part.weeks {
            if !weeks.insert(w) {
                return Err(format!(
                    "原任务「{id}」拆分后的授课周次重叠，请核对「{}」的第 {w} 周",
                    part.id
                ));
            }
        }
        links.push((root, child));
    }
    Ok(links)
}

pub fn compile(
    school: &School,
    groups: &HashMap<&str, usize>,
    lessons: &HashMap<&str, usize>,
    // Only the joint compiler supplies this slice, after validating each
    // department independently (including uniqueness within the department).
    buffers: Option<&[u32]>,
) -> Result<Enrollment, String> {
    let limit = if buffers.is_some() {
        MAX_RECORDS
    } else {
        MAX_LOCAL
    };
    if school.students.len() > limit {
        return Err(format!("学生选课记录超过 {limit} 条，请核对学生人数"));
    }
    let series = if buffers.is_none() {
        check_series(school, lessons)?
    } else {
        Vec::new()
    };
    let mut remaining: Vec<_> = school.groups.iter().map(|g| g.size).collect();
    let mut extra_seats = vec![0; lessons.len()];
    let mut curriculum = vec![Vec::new(); groups.len()];
    for (li, lesson) in school.lessons.iter().enumerate() {
        for group in &lesson.groups {
            if let Some(&gi) = groups.get(group.as_str()) {
                curriculum[gi].push(li);
            }
        }
    }
    let mut routes = BTreeMap::<&str, Route>::new();
    for (i, student) in school.students.iter().enumerate() {
        let id = student.id.as_str();
        if id.is_empty()
            || id.chars().count() > 64
            || id.chars().any(|c| c.is_whitespace() || c.is_control())
        {
            return Err(format!(
                "学生选课第 {} 条的编号应为 1 至 64 个字符，不能含空白或控制字符",
                i + 1
            ));
        }
        let route = routes.entry(id).or_insert_with(|| Route {
            max_daily: school.periods.len(),
            ..Route::default()
        });
        if buffers.is_none() && route.registrations != 0 {
            return Err(format!("学生编号「{id}」在同一学院重复，请合并选课记录"));
        }
        route.registrations += 1;
        route.buffer = route.buffer.max(buffers.map_or(school.buffer, |b| b[i]));
        if let Some(name) = &student.group {
            let &gi = groups
                .get(name.as_str())
                .ok_or_else(|| format!("学生「{id}」的所属班级「{name}」未登记"))?;
            remaining[gi] = remaining[gi].checked_sub(1).ok_or_else(|| {
                format!(
                    "班级「{name}」登记的学生超过班级人数 {}",
                    school.groups[gi].size
                )
            })?;
            route.max_daily = route.max_daily.min(school.groups[gi].max_daily);
            route.meetings.extend_from_slice(&curriculum[gi]);
        } else if student.lessons.is_empty() {
            return Err(format!("学生「{id}」没有所属班级，请至少选择一个教学任务"));
        }
        let mut selected = HashSet::new();
        for key in &student.lessons {
            let &li = lessons
                .get(key.as_str())
                .ok_or_else(|| format!("学生「{id}」选了不存在的教学任务「{key}」"))?;
            if !selected.insert(li) {
                return Err(format!("学生「{id}」重复选择了教学任务「{key}」"));
            }
            if student
                .group
                .as_ref()
                .is_some_and(|g| school.lessons[li].groups.contains(g))
            {
                continue;
            }
            extra_seats[li] += 1;
            route.meetings.push(li);
        }
        if !selected.is_empty() {
            for &(root, child) in &series {
                if selected.contains(&root) != selected.contains(&child) {
                    return Err(format!(
                        "学生「{id}」须同时选修或退选原任务「{}」及其全部临时任务，请核对「{}」",
                        school.lessons[root].id, school.lessons[child].id
                    ));
                }
            }
        }
    }
    let mut roster = Roster {
        count: routes.len(),
        cross_department: 0,
        cohorts: Vec::new(),
        remaining,
        attendance: 0,
    };
    let mut by_lesson = vec![Vec::new(); lessons.len()];
    let mut seen = HashMap::new();
    for (id, mut route) in routes {
        roster.cross_department += usize::from(route.registrations > 1);
        if route.meetings.is_empty() {
            continue;
        }
        route.meetings.sort_unstable();
        let key = (route.meetings, route.max_daily, route.buffer);
        let index = *seen.entry(key).or_insert_with_key(|(meetings, _, _)| {
            let index = roster.cohorts.len();
            for &li in meetings {
                by_lesson[li].push(index);
            }
            roster.cohorts.push(Cohort {
                label: format!("学生「{id}」"),
                size: 0,
                max_daily: route.max_daily,
                buffer: route.buffer,
            });
            index
        });
        roster.cohorts[index].size += 1;
    }
    for cohort in &mut roster.cohorts {
        if cohort.size > 1 {
            cohort.label.push_str(&format!("等 {} 人", cohort.size));
        }
    }
    for (li, paths) in by_lesson.iter().enumerate() {
        let size = paths
            .iter()
            .map(|&i| u64::from(roster.cohorts[i].size))
            .sum::<u64>();
        roster.attendance += size * school.lessons[li].weeks.len() as u64;
    }
    Ok(Enrollment {
        roster,
        extra_seats,
        by_lesson,
    })
}
