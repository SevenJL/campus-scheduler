use crate::compile::*;

#[derive(Clone)]
pub struct Calendar {
    pub placed: Vec<Option<Choice>>,
    // Each teacher, group and room has five lists, ordered by start time.
    pub rows: Vec<Vec<usize>>,
}

#[derive(Debug)]
pub enum Conflict {
    Overlap(usize, usize),
    TooFar(usize, usize, i32),
    Disconnected(usize, usize),
    Full(usize, u32),
    Policy {
        rule: usize,
        person: usize,
        week: u32,
        actual: u32,
    },
}

impl Calendar {
    pub fn empty(pb: &Problem) -> Self {
        Self {
            placed: vec![None; pb.tasks.len()],
            rows: vec![vec![]; (pb.daily_limits.len() + pb.school.rooms.len()) * DAYS],
        }
    }

    pub fn get(&self, i: usize) -> Choice {
        self.placed[i].expect("课次已排入课表")
    }

    pub fn fits(&self, pb: &Problem, i: usize, c: Choice) -> Result<(), Conflict> {
        self.fits_base(pb, i, c)?;
        crate::evaluate::check_insertion(pb, self, i, c)
    }

    pub fn fits_base(&self, pb: &Problem, i: usize, c: Choice) -> Result<(), Conflict> {
        let t = &pb.tasks[i];
        let day = c.slot / pb.periods;
        let room = pb.daily_limits.len() + c.room;
        for &j in &self.rows[room * DAYS + day] {
            if self.get(j).slot == c.slot && t.weeks & pb.tasks[j].weeks != 0 {
                return Err(Conflict::Overlap(j, room));
            }
        }
        for &p in &t.people {
            let mut load = [0u8; MAX_WEEKS];
            for &j in &self.rows[p * DAYS + day] {
                let mut common = t.weeks & pb.tasks[j].weeks;
                if common == 0 {
                    continue;
                }
                let other = self.get(j);
                if c.slot == other.slot {
                    return Err(Conflict::Overlap(j, p));
                }
                // With shortest paths, an intermediate class cannot make an
                // already impossible transfer possible. This prunes partial plans.
                let (walk, slack) = if c.slot < other.slot {
                    pb.transit(p, c, other)
                } else {
                    pb.transit(p, other, c)
                };
                if walk == UNREACHABLE {
                    return Err(Conflict::Disconnected(j, p));
                }
                if slack < 0 {
                    return Err(Conflict::TooFar(j, p, -slack));
                }
                if pb.daily_limits[p] == pb.periods {
                    continue;
                }
                while common != 0 {
                    let w = common.trailing_zeros();
                    load[w as usize] += 1;
                    if load[w as usize] as usize >= pb.daily_limits[p] {
                        return Err(Conflict::Full(p, w + 1));
                    }
                    common &= common - 1;
                }
            }
        }
        Ok(())
    }

    pub fn put(&mut self, pb: &Problem, i: usize, c: Choice) {
        debug_assert!(self.placed[i].is_none());
        self.placed[i] = Some(c);
        for p in pb.tasks[i]
            .people
            .iter()
            .copied()
            .chain([pb.daily_limits.len() + c.room])
        {
            let row = &mut self.rows[p * DAYS + c.slot / pb.periods];
            let pos = row.partition_point(|&j| self.placed[j].unwrap().slot < c.slot);
            row.insert(pos, i);
        }
    }

    pub fn take(&mut self, pb: &Problem, i: usize) -> Choice {
        let c = self.placed[i].take().unwrap();
        for p in pb.tasks[i]
            .people
            .iter()
            .copied()
            .chain([pb.daily_limits.len() + c.room])
        {
            self.rows[p * DAYS + c.slot / pb.periods].retain(|&j| j != i);
        }
        c
    }
}

impl Conflict {
    pub fn explain(&self, pb: &Problem, i: usize) -> String {
        let name = |j: usize| {
            format!(
                "{}（{}）",
                pb.school.lessons[j].course, pb.school.lessons[j].id
            )
        };
        match *self {
            Self::Overlap(j, p) => {
                let resource = if p < pb.daily_limits.len() {
                    pb.person(p)
                } else {
                    &pb.school.rooms[p - pb.daily_limits.len()].name
                };
                format!("{} 与 {} 同时占用 {resource}", name(i), name(j))
            }
            Self::TooFar(j, p, m) => format!(
                "{} 在 {} 与 {} 之间转场还差 {m} 分钟（含缓冲）",
                pb.person(p),
                name(i),
                name(j)
            ),
            Self::Disconnected(j, p) => format!(
                "{} 的 {} 与 {} 之间缺少楼间步行路线，请补充通行数据或分开日期",
                pb.person(p),
                name(i),
                name(j)
            ),
            Self::Full(p, w) => format!(
                "{} 第 {w} 周某日已达到每日上限，无法再排 {}",
                pb.person(p),
                name(i)
            ),
            Self::Policy {
                rule,
                person,
                week,
                actual,
            } => {
                let r = &pb.school.rules[rule];
                format!(
                    "硬约束「{}」阻止排入 {}。{} 第 {} 周的实际值为 {actual}，要求{} {}",
                    r.kind.title(),
                    name(i),
                    pb.person(person),
                    week.trailing_zeros() + 1,
                    if r.kind.minimum() { "至少" } else { "至多" },
                    r.limit
                )
            }
        }
    }
}
