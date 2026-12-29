use crate::*;
use std::collections::{BTreeMap, HashMap};

pub const MAX_WEEKS: usize = 32;
pub const DAYS: usize = 5;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Choice {
    pub slot: usize,
    pub room: usize,
}

pub struct Task {
    pub weeks: u32,
    pub teacher: usize,
    // Resource indexes are shared by teachers and student groups.
    pub people: Vec<usize>,
    pub choices: Vec<Choice>,
}

pub struct Problem<'s> {
    pub school: &'s School,
    pub book: crate::rules::RuleBook,
    pub tasks: Vec<Task>,
    pub periods: usize,
    pub daily_limits: Vec<usize>,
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

impl<'s> Problem<'s> {
    pub fn compile(s: &'s School) -> Result<Self, String> {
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
        let buildings = names(s.buildings.iter().map(String::as_str), "教学楼", 96)?;
        let rooms = names(s.rooms.iter().map(|r| r.name.as_str()), "教室", 128)?;
        let teachers = names(s.teachers.iter().map(|t| t.name.as_str()), "教师", 256)?;
        let groups = names(s.groups.iter().map(|g| g.name.as_str()), "学生组", 128)?;
        names(s.lessons.iter().map(|l| l.id.as_str()), "课次", 200)?;
        let b = buildings.len();
        if s.walk.len() != b
            || s.walk
                .iter()
                .enumerate()
                .any(|(i, row)| row.len() != b || row[i] != 0 || row.iter().any(|&v| v > 1440))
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
        let mut max_loss = vec![0; teachers.len()];
        let mut tasks = vec![];
        let mut attendance = 0;
        for l in &s.lessons {
            let label = format!("{}（{}）", l.course, l.id);
            if l.course.trim().is_empty() || l.groups.is_empty() || l.weeks.is_empty() {
                return Err(format!("{label} 缺少课程名、学生组或上课周次"));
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
            attendance += size * u64::from(weeks.count_ones());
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
            let mut choices = vec![];
            for (r, room) in s.rooms.iter().enumerate() {
                if room.kind != l.kind
                    || u64::from(room.capacity) < size
                    || l.lock.as_ref().is_some_and(|p| p.room != room.name)
                {
                    continue;
                }
                let mut mask = allowed & !closed[r];
                while mask != 0 {
                    choices.push(Choice {
                        slot: mask.trailing_zeros() as usize,
                        room: r,
                    });
                    mask &= mask - 1;
                }
            }
            if choices.is_empty() {
                return Err(format!(
                    "{label} 需要 {size} 人的{}，没有可用教室。请检查容量、教室开放时间和锁定设置",
                    l.kind
                ));
            }
            choices.sort_by_key(|c| (loss[teacher][c.slot], c.slot, c.room));
            tasks.push(Task {
                weeks,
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
            book: crate::rules::RuleBook::compile(s)?,
            tasks,
            periods: n,
            daily_limits,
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
        } else {
            &self.school.groups[index - self.school.teachers.len()].name
        }
    }

    // Necessary capacity bound, including tasks restricted to the same few slots.
    fn check_load(&self) -> Result<(), String> {
        for &(bit, _) in &self.patterns {
            let mut loads = vec![(0usize, 0u64); self.daily_limits.len()];
            for t in &self.tasks {
                if t.weeks & bit == 0 {
                    continue;
                }
                let times = t.choices.iter().fold(0u64, |m, c| m | (1 << c.slot));
                for &p in &t.people {
                    loads[p].0 += 1;
                    loads[p].1 |= times;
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

    pub fn transit(&self, from: Choice, to: Choice) -> (u32, i32) {
        let mins = self.walk[self.room_building[from.room]][self.room_building[to.room]];
        let gap = self.school.periods[to.slot % self.periods].start
            - self.school.periods[from.slot % self.periods].end;
        (mins, gap as i32 - mins as i32 - self.school.buffer as i32)
    }
}
