use crate::*;
use std::collections::{BTreeMap, HashMap};

pub const MAX_WEEKS: usize = 32;
pub const DAYS: usize = 5;
pub const MAX_BUILDINGS: usize = 96;
pub const UNREACHABLE: u32 = u32::MAX / 4;
pub struct JointScope<'a> {
    pub permits: &'a dyn Fn(usize, &str) -> bool,
    pub student_buffers: &'a [u32],
}

pub struct Limits {
    pub lessons: usize,
    pub groups: usize,
    pub teachers: usize,
    pub rooms: usize,
    pub rules: usize,
}
const DEPARTMENT: Limits = Limits {
    lessons: 200,
    groups: 128,
    teachers: 256,
    rooms: 128,
    rules: 128,
};
pub const JOINT: Limits = Limits {
    lessons: 1000,
    groups: 512,
    teachers: 1024,
    rooms: 512,
    rules: 1024,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Choice {
    pub slot: usize,
    pub room: usize,
}

pub struct Task {
    pub weeks: u32,
    /// Number of student sessions over the term, including individual electives.
    pub attendance: u64,
    pub teacher: usize,
    // Resource indexes cover teachers, classes and individual itineraries.
    pub people: Vec<usize>,
    pub choices: Vec<Choice>,
}

pub struct Problem<'s> {
    pub school: &'s School,
    pub roster: crate::students::Roster,
    pub book: crate::rules::RuleBook,
    pub tasks: Vec<Task>,
    pub periods: usize,
    pub daily_limits: Vec<usize>,
    pub teacher_leave: Vec<[u64; MAX_WEEKS]>,
    pub buffers: Vec<u32>,
    pub room_building: Vec<usize>,
    pub walk: Vec<Vec<u32>>,
    pub loss: Vec<Vec<u8>>,
    pub max_loss: Vec<u32>,
    pub attendance: u64,
    // Mask of weeks with identical participating lessons, and its multiplicity.
    pub patterns: Vec<(u32, u64)>,
}

fn names<'a>(
    list: impl Iterator<Item = &'a str>,
    kind: &str,
    max: usize,
) -> Result<HashMap<&'a str, usize>, String> {
    let mut map = HashMap::new();
    for (i, name) in list.enumerate() {
        if name.trim().is_empty() || map.insert(name, i).is_some() {
            return Err(format!("{kind}名称或编号为空或重复「{name}」"));
        }
    }
    if !(1..=max).contains(&map.len()) {
        return Err(format!(
            "当前版本支持 1 至 {max} 个{kind}，收到 {} 个",
            map.len()
        ));
    }
    Ok(map)
}

fn slots(raw: &[String], count: usize, who: &str) -> Result<u64, String> {
    let mut mask = 0;
    for value in raw {
        let invalid = || format!("{who} 的时段「{value}」无效，请使用 星期-大节，例如 2-1");
        let (d, p) = value.split_once('-').ok_or_else(invalid)?;
        let day: usize = d.parse().map_err(|_| invalid())?;
        let period: usize = p.parse().map_err(|_| invalid())?;
        if !(1..=DAYS).contains(&day)
            || !(1..=count).contains(&period)
            || value != &format!("{day}-{period}")
        {
            return Err(invalid());
        }
        mask |= 1 << ((day - 1) * count + period - 1);
    }
    Ok(mask)
}

fn leave_masks(
    teacher: &Teacher,
    weeks: usize,
    periods: usize,
    merged: bool,
) -> Result<[u64; MAX_WEEKS], String> {
    let mut masks = [0; MAX_WEEKS];
    for leave in &teacher.leave {
        let label = format!("教师「{}」请假", teacher.name);
        if leave.weeks.is_empty() {
            return Err(format!("{label}未填写周次"));
        }
        let mask = if leave.slots.is_empty() {
            (1u64 << (DAYS * periods)) - 1
        } else {
            let mask = slots(&leave.slots, periods, &label)?;
            if mask.count_ones() as usize != leave.slots.len() {
                return Err(format!("{label}时段重复"));
            }
            mask
        };
        for &w in &leave.weeks {
            if !(1..=weeks).contains(&w) {
                return Err(format!("{label}第 {w} 周越界，请使用第 1 至 {weeks} 周"));
            }
            // Each department is checked separately before merging. Shared
            // teachers may have the same absence on several departments' books.
            if !merged && masks[w - 1] & mask != 0 {
                return Err(format!("{label}第 {w} 周时段重复"));
            }
            masks[w - 1] |= mask;
        }
    }
    Ok(masks)
}

pub fn leave_conflict(
    lesson: &Lesson,
    masks: &[u64; MAX_WEEKS],
    requested: u64,
    periods: usize,
) -> Option<String> {
    let week = lesson
        .weeks
        .iter()
        .copied()
        .filter(|&w| masks[w - 1] & requested != 0)
        .min()?;
    let slot = (masks[week - 1] & requested).trailing_zeros() as usize;
    Some(format!(
        "第 {week} 周，周{}第 {} 大节，教师「{}」请假，无法安排{}（{}）。请调整时段或安排代课",
        ["一", "二", "三", "四", "五"][slot / periods],
        slot % periods + 1,
        lesson.teacher,
        lesson.course,
        lesson.id
    ))
}

impl<'s> Problem<'s> {
    pub fn compile(s: &'s School) -> Result<Self, String> {
        Self::compile_scoped(s, None)
    }

    // Restrict rooms before computing load bounds, not after solving. Two
    // departments may share a room without sharing their entire inventories.
    pub fn compile_scoped(s: &'s School, scope: Option<JointScope<'_>>) -> Result<Self, String> {
        // Each scoped task is still restricted to one previously validated
        // department (at most 128 rooms x 50 periods = 6,400 choices).
        let limits = if scope.is_some() { JOINT } else { DEPARTMENT };
        let n = s.periods.len();
        if !(1..=MAX_WEEKS).contains(&s.weeks) || !(1..=10).contains(&n) {
            return Err("请设置 1 至 32 个教学周，每天 1 至 10 个大节".into());
        }
        if s.periods.iter().any(|p| p.end <= p.start || p.end > 1440)
            || s.periods.windows(2).any(|w| w[0].end > w[1].start)
        {
            return Err("大节时间必须在一天以内，依次递增且不重叠".into());
        }
        if s.buffer > 1440
            || [s.weights.teacher, s.weights.travel, s.weights.rhythm]
                .iter()
                .any(|&w| w > 10)
        {
            return Err("请检查缓冲时间（0 至 1440 分钟）及三项权重（0 至 10）".into());
        }
        let buildings = names(
            s.buildings.iter().map(String::as_str),
            "教学楼",
            MAX_BUILDINGS,
        )?;
        let rooms = names(
            s.rooms.iter().map(|r| r.name.as_str()),
            "教室",
            limits.rooms,
        )?;
        let teachers = names(
            s.teachers.iter().map(|t| t.name.as_str()),
            "教师",
            limits.teachers,
        )?;
        let groups = if s.groups.is_empty() && !s.students.is_empty() {
            HashMap::new()
        } else {
            names(
                s.groups.iter().map(|g| g.name.as_str()),
                "学生组",
                limits.groups,
            )?
        };
        let lessons = names(
            s.lessons.iter().map(|l| l.id.as_str()),
            "课次",
            limits.lessons,
        )?;
        if s.rules.len() > limits.rules {
            return Err(format!("单份方案最多支持 {} 条规则", limits.rules));
        }
        let b = buildings.len();
        if s.walk.len() != b
            || s.walk.iter().enumerate().any(|(i, row)| {
                row.len() != b
                    || row[i] != 0
                    || row
                        .iter()
                        .any(|&v| v > 1440 && !(scope.is_some() && v == UNREACHABLE))
            })
        {
            return Err("通行矩阵行列数须等于教学楼数量，对角线为 0，每项为 0 至 1440 分钟".into());
        }
        // Directed all-pairs shortest paths. All edge times are non-negative.
        let mut walk = s.walk.clone();
        for k in 0..b {
            for i in 0..b {
                for j in 0..b {
                    walk[i][j] = walk[i][j].min(walk[i][k] + walk[k][j]);
                }
            }
        }
        let mut room_building = vec![];
        let mut closed = vec![];
        for r in &s.rooms {
            if r.capacity == 0 || r.kind.trim().is_empty() {
                return Err(format!("请填写 {} 的容量和类型", r.name));
            }
            room_building.push(
                *buildings
                    .get(r.building.as_str())
                    .ok_or_else(|| format!("{} 所在的 {} 未登记", r.name, r.building))?,
            );
            closed.push(slots(&r.blocked, n, &r.name)?);
        }
        let mut daily_limits = vec![];
        let mut loss = vec![];
        let mut unavailable = vec![];
        let mut teacher_leave = vec![];
        for t in &s.teachers {
            if t.max_daily == 0 {
                return Err(format!("{} 的每日上限须大于 0", t.name));
            }
            daily_limits.push(t.max_daily.min(n));
            let (hard, yes, no) = (
                slots(&t.blocked, n, &t.name)?,
                slots(&t.prefer, n, &t.name)?,
                slots(&t.avoid, n, &t.name)?,
            );
            if (hard & (yes | no)) | (yes & no) != 0 {
                return Err(format!(
                    "{} 的禁用、优先和避开时段相互重叠，请检查偏好",
                    t.name
                ));
            }
            unavailable.push(hard);
            teacher_leave.push(leave_masks(t, s.weeks, n, scope.is_some())?);
            let penalties: Vec<u8> = (0..n * DAYS)
                .map(|slot| {
                    let bit = 1 << slot;
                    if no & bit != 0 {
                        2
                    } else if yes != 0 && yes & bit == 0 {
                        1
                    } else {
                        0
                    }
                })
                .collect();
            loss.push(penalties);
        }
        for g in &s.groups {
            if g.max_daily == 0 || g.size == 0 {
                return Err(format!("{} 的人数和每日上限须大于 0", g.name));
            }
            daily_limits.push(g.max_daily.min(n));
        }
        let enrollment = crate::students::compile(
            s,
            &groups,
            &lessons,
            scope.as_ref().map(|j| j.student_buffers),
        )?;
        let cohort_start = daily_limits.len();
        let mut buffers = vec![s.buffer; cohort_start];
        for cohort in &enrollment.roster.cohorts {
            daily_limits.push(cohort.max_daily);
            buffers.push(cohort.buffer);
        }
        let mut max_loss = vec![0; teachers.len()];
        let mut tasks = vec![];
        let mut attendance = 0;
        for (li, l) in s.lessons.iter().enumerate() {
            let label = format!("{}（{}）", l.course, l.id);
            if l.course.trim().is_empty() || l.weeks.is_empty() {
                return Err(format!("{label} 缺少课程名或上课周次"));
            }
            if l.groups.is_empty() && enrollment.extra_seats[li] == 0 {
                return Err(format!("{label} 缺少学生组，也没有学生选课"));
            }
            let teacher = *teachers
                .get(l.teacher.as_str())
                .ok_or_else(|| format!("{label} 的教师 {} 未登记", l.teacher))?;
            let mut weeks = 0u32;
            for &w in &l.weeks {
                if !(1..=s.weeks).contains(&w) || weeks & (1 << (w - 1)) != 0 {
                    return Err(format!("{label} 的第 {w} 周越界或重复"));
                }
                weeks |= 1 << (w - 1);
            }
            let mut people = vec![teacher];
            let mut size = 0u64;
            for g in &l.groups {
                let index = *groups
                    .get(g.as_str())
                    .ok_or_else(|| format!("{label} 的学生组 {g} 未登记"))?;
                let resource = index + teachers.len();
                if people.contains(&resource) {
                    return Err(format!("{label} 重复选择了 {g}"));
                }
                size += u64::from(s.groups[index].size);
                people.push(resource);
            }
            size += u64::from(enrollment.extra_seats[li]);
            people.extend(enrollment.by_lesson[li].iter().map(|&i| cohort_start + i));
            let sessions = size * u64::from(weeks.count_ones());
            attendance += sessions;
            let t = &s.teachers[teacher];
            max_loss[teacher] += weeks.count_ones()
                * if !t.avoid.is_empty() {
                    2
                } else {
                    u32::from(!t.prefer.is_empty())
                };
            let mut allowed = slots(&l.allowed, n, &label)?;
            if allowed == 0 {
                allowed = (1u64 << (DAYS * n)) - 1;
            }
            if let Some(p) = &l.lock {
                if !(1..=DAYS).contains(&p.day)
                    || !(1..=n).contains(&p.period)
                    || !rooms.contains_key(p.room.as_str())
                {
                    return Err(format!("{label} 的锁定时段或教室无效"));
                }
                allowed &= 1 << ((p.day - 1) * n + p.period - 1);
                if allowed == 0 {
                    return Err(format!("{label} 锁定在允许时段之外，请调整锁定时间"));
                }
            }
            allowed &= !unavailable[teacher];
            if allowed == 0 {
                return Err(format!(
                    "{label} 的可选时间均为 {} 禁用时段，请检查时间或锁定设置",
                    t.name
                ));
            }
            // A task uses one placement in every listed week. Only an absence
            // during one of those weeks can remove that placement.
            let leave = &teacher_leave[teacher];
            let absent = l.weeks.iter().fold(0, |mask, &w| mask | leave[w - 1]);
            let mut open_slots = 0;
            let mut choices = vec![];
            for (r, room) in s.rooms.iter().enumerate() {
                if room.kind != l.kind
                    || u64::from(room.capacity) < size
                    || l.lock.as_ref().is_some_and(|p| p.room != room.name)
                    || scope.as_ref().is_some_and(|j| !(j.permits)(li, &room.name))
                {
                    continue;
                }
                let open = allowed & !closed[r];
                open_slots |= open;
                let mut mask = open & !absent;
                while mask != 0 {
                    choices.push(Choice {
                        slot: mask.trailing_zeros() as usize,
                        room: r,
                    });
                    mask &= mask - 1;
                }
            }
            if choices.is_empty() {
                if let Some(reason) = leave_conflict(l, leave, open_slots, n) {
                    return Err(reason);
                }
                return Err(format!(
                    "{label} 需要 {size} 人的{}，没有可用教室。请检查容量、教室开放时间和锁定设置",
                    l.kind
                ));
            }
            choices.sort_unstable_by_key(|c| (loss[teacher][c.slot], c.slot, c.room));
            tasks.push(Task {
                weeks,
                attendance: sessions,
                teacher,
                people,
                choices,
            });
        }
        let mut patterns = BTreeMap::new();
        for w in 0..s.weeks {
            let bit = 1u32 << w;
            let active: Vec<usize> = tasks
                .iter()
                .enumerate()
                .filter_map(|(i, t)| (t.weeks & bit != 0).then_some(i))
                .collect();
            let pattern = patterns.entry(active).or_insert((0, 0));
            pattern.0 |= bit;
            pattern.1 += 1;
        }
        let pb = Self {
            school: s,
            roster: enrollment.roster,
            book: crate::rules::RuleBook::compile(s)?,
            tasks,
            periods: n,
            buffers,
            daily_limits,
            teacher_leave,
            room_building,
            walk,
            loss,
            max_loss,
            attendance,
            patterns: patterns.into_values().collect(),
        };
        pb.check_load()?;
        Ok(pb)
    }

    pub fn person(&self, index: usize) -> &str {
        if index < self.school.teachers.len() {
            &self.school.teachers[index].name
        } else if index < self.school.teachers.len() + self.school.groups.len() {
            &self.school.groups[index - self.school.teachers.len()].name
        } else {
            &self.roster.cohorts[index - self.school.teachers.len() - self.school.groups.len()]
                .label
        }
    }

    // Necessary capacity bound, including tasks restricted to the same few slots.
    fn check_load(&self) -> Result<(), String> {
        let students = self.school.teachers.len() + self.school.groups.len();
        for &(bit, _) in &self.patterns {
            let mut loads = vec![(0usize, 0u64); self.daily_limits.len()];
            let mut fixed = vec![0u64; self.roster.cohorts.len()];
            for (i, t) in self.tasks.iter().enumerate() {
                if t.weeks & bit == 0 {
                    continue;
                }
                let times = t.choices.iter().fold(0u64, |m, c| m | (1 << c.slot));
                for &p in &t.people {
                    loads[p].0 += 1;
                    loads[p].1 |= times;
                    if p >= students && times.is_power_of_two() {
                        let occupied = &mut fixed[p - students];
                        if *occupied & times != 0 {
                            // Retrieve both original lessons only on the failure path.
                            let slot = times.trailing_zeros() as usize;
                            let j = self.tasks[..i]
                                .iter()
                                .position(|other| {
                                    other.weeks & bit != 0
                                        && other.people.contains(&p)
                                        && other.choices.iter().all(|c| c.slot == slot)
                                })
                                .expect("已有学生固定课次");
                            let label = |k: usize| {
                                let lesson = &self.school.lessons[k];
                                format!("{}（{}）", lesson.course, lesson.id)
                            };
                            return Err(format!(
                                "第 {} 周，周{}第 {} 大节，{} 的 {} 与 {} 撞课。请调整锁定或可选时段",
                                bit.trailing_zeros() + 1,
                                ["一", "二", "三", "四", "五"][slot / self.periods],
                                slot % self.periods + 1,
                                self.person(p),
                                label(j),
                                label(i)
                            ));
                        }
                        *occupied |= times;
                    }
                }
            }
            for (p, (load, mask)) in loads.into_iter().enumerate() {
                let daily = (1 << self.periods) - 1;
                let cap: usize = (0..DAYS)
                    .map(|d| {
                        ((mask >> (d * self.periods) & daily).count_ones() as usize)
                            .min(self.daily_limits[p])
                    })
                    .sum();
                if load > cap {
                    return Err(format!(
                        "第 {} 周，{} 需要 {load} 个大节，按可用时段和每日上限最多只能排 {cap} 个",
                        bit.trailing_zeros() + 1,
                        self.person(p)
                    ));
                }
            }
        }
        Ok(())
    }

    pub fn placement(&self, c: Choice) -> Placement {
        Placement {
            day: c.slot / self.periods + 1,
            period: c.slot % self.periods + 1,
            room: self.school.rooms[c.room].name.clone(),
        }
    }

    pub fn transit(&self, person: usize, from: Choice, to: Choice) -> (u32, i32) {
        let mins = self.walk[self.room_building[from.room]][self.room_building[to.room]];
        let gap = self.school.periods[to.slot % self.periods].start
            - self.school.periods[from.slot % self.periods].end;
        (mins, gap as i32 - mins as i32 - self.buffers[person] as i32)
    }
}
