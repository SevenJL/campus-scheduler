use crate::{calendar::Calendar, compile::*, score::Score};
use rand::{Rng, SeedableRng, rngs::SmallRng};
use std::time::{Duration, Instant};

struct Search<'a> {
    previous: &'a [Option<Choice>],
    deadline: Instant,
    nodes: usize,
}

enum Branch {
    Done,
    Blocked,
    Choices(usize, std::vec::IntoIter<Choice>),
}

impl Search<'_> {
    // Forward check every remaining domain. Stop counting once it cannot
    // beat the current smallest domain. An empty domain forces backtracking.
    fn next(&mut self, pb: &Problem, cal: &Calendar) -> Result<Branch, String> {
        self.nodes += 1;
        let mut next = None;
        let mut width = usize::MAX;
        for (i, t) in pb.tasks.iter().enumerate() {
            if cal.placed[i].is_some() {
                continue;
            }
            if self.nodes > 100_000 || Instant::now() >= self.deadline {
                return Err("已达到搜索预算，尚未找到完整课表，不能判定无解。可先缩小排课范围或检查紧张资源。".into());
            }
            let options: Vec<_> = t
                .choices
                .iter()
                .copied()
                .filter(|&c| cal.fits(pb, i, c).is_ok())
                .take(width)
                .collect();
            if options.is_empty() {
                return Ok(Branch::Blocked);
            }
            if options.len() < width {
                width = options.len();
                next = Some((i, options));
            }
        }
        let Some((i, mut options)) = next else {
            return Ok(Branch::Done);
        };
        // When a class outgrows its room, try another room at the same time
        // before changing everyone's calendar.
        let t = &pb.tasks[i];
        let loads: [usize; DAYS] =
            std::array::from_fn(|d| t.people.iter().map(|&p| cal.rows[p * DAYS + d].len()).sum());
        options.sort_by_key(|&c| {
            (
                self.previous[i] != Some(c),
                self.previous[i].is_some_and(|old| old.slot != c.slot),
                pb.loss[t.teacher][c.slot],
                loads[c.slot / pb.periods],
            )
        });
        Ok(Branch::Choices(i, options.into_iter()))
    }

    // Each frame owns the untried candidates of one lesson. Large joint plans
    // must not grow the OS call stack with the number of scheduled lessons.
    fn construct(&mut self, pb: &Problem, cal: &mut Calendar) -> Result<bool, String> {
        let mut stack = Vec::new();
        loop {
            match self.next(pb, cal)? {
                Branch::Done => return Ok(true),
                Branch::Choices(i, choices) => stack.push((i, choices)),
                Branch::Blocked => {}
            }
            loop {
                let Some((i, choices)) = stack.last_mut() else {
                    return Ok(false);
                };
                if cal.placed[*i].is_some() {
                    cal.take(pb, *i);
                }
                if let Some(c) = choices.next() {
                    cal.put(pb, *i, c);
                    break;
                }
                stack.pop();
            }
        }
    }
}

// Independently feasible department plans often have only a few shared
// collisions. Retain the most constrained old placements first, then search
// over the holes. These tentative placements are discarded if repair fails.
fn repair(
    pb: &Problem,
    fixed: &Calendar,
    previous: &[Option<Choice>],
    deadline: Instant,
) -> Option<Calendar> {
    let mut retained: Vec<_> = previous
        .iter()
        .enumerate()
        .filter_map(|(i, &old)| {
            let choice = old?;
            let task = &pb.tasks[i];
            (fixed.placed[i].is_none() && task.choices.contains(&choice)).then_some((
                task.choices.len(),
                i,
                choice,
            ))
        })
        .collect();
    if retained.is_empty() {
        return None;
    }
    // For equally constrained courses try to preserve the larger commitment.
    retained.sort_by_key(|&(size, i, _)| (size, std::cmp::Reverse(pb.tasks[i].attendance)));
    let mut trial = fixed.clone();
    for (_, i, c) in retained {
        if Instant::now() >= deadline {
            return None;
        }
        if trial.fits(pb, i, c).is_ok() {
            trial.put(pb, i, c);
        }
    }
    let mut search = Search {
        previous,
        deadline,
        nodes: 0,
    };
    search.construct(pb, &mut trial).ok()?.then_some(trial)
}

pub fn construct(pb: &Problem, previous: &[Option<Choice>]) -> Result<Calendar, String> {
    crate::evaluate::check_capacity(pb)?;
    let mut cal = Calendar::empty(pb);
    // Singleton domains are compulsory even if no explicit lock was set.
    for (i, t) in pb.tasks.iter().enumerate() {
        if let [c] = t.choices.as_slice() {
            cal.fits(pb, i, *c).map_err(|e| {
                format!(
                    "固定安排冲突。{}。请调整限定条件或解锁课次",
                    e.explain(pb, i)
                )
            })?;
            cal.put(pb, i, *c);
        }
    }
    for (i, t) in pb.tasks.iter().enumerate() {
        if cal.placed[i].is_none() && t.choices.iter().all(|&c| cal.fits(pb, i, c).is_err()) {
            let cause = cal.fits(pb, i, t.choices[0]).unwrap_err().explain(pb, i);
            return Err(format!(
                "所有候选均与固定安排冲突。例如{cause}。请检查固定课次或扩大可选范围"
            ));
        }
    }
    let start = Instant::now();
    if let Some(repaired) = repair(pb, &cal, previous, start + Duration::from_millis(450)) {
        return Ok(repaired);
    }
    let mut search = Search {
        previous,
        deadline: start + Duration::from_secs(4),
        nodes: 0,
    };
    if !search.construct(pb, &mut cal)? {
        return Err(
            "所有候选组合均已排除。请检查教室开放时间、教师禁用时段、每日上限与转场限制。".into(),
        );
    }
    Ok(cal)
}

// Lexicographic order: number of affected lessons, student sessions moved to
// a new time, then sessions that only need a room change.
#[derive(Default, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Disruption {
    lessons: usize,
    rescheduled: u64,
    relocated: u64,
}

fn changes(pb: &Problem, cal: &Calendar, previous: &[Option<Choice>]) -> Disruption {
    let mut impact = Disruption::default();
    for (i, &old) in previous.iter().enumerate() {
        let Some(old) = old else { continue };
        let new = cal.get(i);
        if old == new {
            continue;
        }
        impact.lessons += 1;
        if old.slot != new.slot {
            impact.rescheduled += pb.tasks[i].attendance;
        } else {
            impact.relocated += pb.tasks[i].attendance;
        }
    }
    impact
}

fn room_at(task: &Task, slot: usize, rng: &mut SmallRng) -> Option<Choice> {
    use rand::seq::IteratorRandom;
    task.choices
        .iter()
        .filter(|c| c.slot == slot)
        .choose(rng)
        .copied()
}

// Reversible neighbourhoods. Both individual relocations and two-class
// exchanges are needed when the best periods are already occupied.
fn propose(
    pb: &Problem,
    cal: &Calendar,
    free: &[usize],
    rng: &mut SmallRng,
) -> Option<Vec<(usize, Choice)>> {
    let i = free[rng.random_range(0..free.len())];
    let t = &pb.tasks[i];
    if free.len() > 1 && rng.random_bool(0.38) {
        let j = free[rng.random_range(0..free.len())];
        if i == j || cal.get(i).slot == cal.get(j).slot {
            return None;
        }
        let a = room_at(t, cal.get(j).slot, rng)?;
        let b = room_at(&pb.tasks[j], cal.get(i).slot, rng)?;
        Some(vec![(i, a), (j, b)])
    } else {
        let c = t.choices[rng.random_range(0..t.choices.len())];
        (cal.get(i) != c).then(|| vec![(i, c)])
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Goal {
    Stability,
    Quality,
}

pub fn improve(
    pb: &Problem,
    mut cal: Calendar,
    previous: &[Option<Choice>],
    goal: Goal,
) -> (Calendar, usize) {
    let free: Vec<_> = pb
        .tasks
        .iter()
        .enumerate()
        .filter_map(|(i, t)| (t.choices.len() > 1).then_some(i))
        .collect();
    let w = &pb.school.weights;
    if free.is_empty()
        || goal == Goal::Stability
            && previous.iter().all(Option::is_some)
            && changes(pb, &cal, previous).lessons == 0
        || (w.teacher + w.travel + w.rhythm == 0 && previous.iter().all(Option::is_none))
    {
        return (cal, 1);
    }
    let mut rng = SmallRng::seed_from_u64(202612);
    let mut best = cal.clone();
    // In quality mode movement breaks ties only. Keep the starting plan as
    // an incumbent so a valid timetable can never be replaced by a worse one.
    let rank = |cal: &Calendar, moved: Disruption| {
        (
            if goal == Goal::Stability {
                moved
            } else {
                Disruption::default()
            },
            Score::compute(pb, cal, false).cost,
            moved,
        )
    };
    let mut current = rank(&cal, changes(pb, &cal, previous));
    let mut best_value = current;
    let mut evaluations = 1;
    let deadline = Instant::now() + Duration::from_millis(1200);
    let attempts = (free.len() * 4500).clamp(2000, 150000);
    let temperature = 0.014 * f64::from(w.teacher + w.travel + w.rhythm) / 3.0;
    for step in 0..attempts {
        if (step % 128 == 0 || pb.roster.cohorts.len() > 256) && Instant::now() >= deadline {
            break;
        }
        let Some(proposal) = propose(pb, &cal, &free, &mut rng) else {
            continue;
        };
        let saved: Vec<_> = proposal
            .iter()
            .map(|&(i, _)| (i, cal.take(pb, i)))
            .collect();
        let feasible = proposal.iter().all(|&(i, c)| {
            if cal.fits(pb, i, c).is_err() {
                return false;
            }
            cal.put(pb, i, c);
            true
        });
        if feasible {
            let moved = changes(pb, &cal, previous);
            if goal == Goal::Quality || moved.lessons <= current.0.lessons {
                let value = rank(&cal, moved);
                evaluations += 1;
                let temp = temperature * (1.0 - step as f64 / attempts as f64).powi(2);
                if value <= current
                    || (temp > 0.0 && rng.random::<f64>() < ((current.1 - value.1) / temp).exp())
                {
                    current = value;
                    if value < best_value {
                        best.clone_from(&cal);
                        best_value = value;
                    }
                    continue;
                }
            }
        }
        for (i, _) in proposal {
            if cal.placed[i].is_some() {
                cal.take(pb, i);
            }
        }
        for (i, c) in saved {
            cal.put(pb, i, c);
        }
    }
    (best, evaluations)
}
