use crate::{calendar::Calendar, compile::*, score::Score};
use rand::{Rng, SeedableRng, rngs::SmallRng};
use std::time::{Duration, Instant};

struct Search<'a> {
    previous: &'a [Option<Choice>],
    deadline: Instant,
    nodes: usize,
}

impl Search<'_> {
    // Forward check every remaining domain. Stop counting once it cannot
    // beat the current smallest domain. An empty domain forces backtracking.
    fn construct(&mut self, pb: &Problem, cal: &mut Calendar) -> Result<bool, String> {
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
                return Ok(false);
            }
            if options.len() < width {
                width = options.len();
                next = Some((i, options));
            }
        }
        let Some((i, mut options)) = next else {
            return Ok(true);
        };
        // Start with the previous placement, then prefer low teacher loss
        // and days on which this group has fewer lessons.
        let t = &pb.tasks[i];
        let loads: [usize; DAYS] =
            std::array::from_fn(|d| t.people.iter().map(|&p| cal.rows[p * DAYS + d].len()).sum());
        options.sort_by_key(|&c| {
            (
                self.previous[i] != Some(c),
                pb.loss[t.teacher][c.slot],
                loads[c.slot / pb.periods],
            )
        });
        for c in options {
            cal.put(pb, i, c);
            if self.construct(pb, cal)? {
                return Ok(true);
            }
            cal.take(pb, i);
        }
        Ok(false)
    }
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
    let mut search = Search {
        previous,
        deadline: Instant::now() + Duration::from_secs(4),
        nodes: 0,
    };
    if !search.construct(pb, &mut cal)? {
        return Err(
            "所有候选组合均已排除。请检查教室开放时间、教师禁用时段、每日上限与转场限制。".into(),
        );
    }
    Ok(cal)
}

fn changes(cal: &Calendar, previous: &[Option<Choice>]) -> usize {
    previous
        .iter()
        .zip(&cal.placed)
        .filter(|(was, now)| was.is_some() && was != now)
        .count()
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

pub fn improve(pb: &Problem, mut cal: Calendar, previous: &[Option<Choice>]) -> (Calendar, usize) {
    let free: Vec<_> = pb
        .tasks
        .iter()
        .enumerate()
        .filter_map(|(i, t)| (t.choices.len() > 1).then_some(i))
        .collect();
    let w = &pb.school.weights;
    if free.is_empty()
        || (w.teacher + w.travel + w.rhythm == 0 && previous.iter().all(Option::is_none))
    {
        return (cal, 1);
    }
    let mut rng = SmallRng::seed_from_u64(202612);
    let mut best = cal.clone();
    let mut current = (
        changes(&cal, previous),
        Score::compute(pb, &cal, false).cost,
    );
    let mut best_value = current;
    let mut evaluations = 1;
    let deadline = Instant::now() + Duration::from_millis(1200);
    let attempts = (free.len() * 4500).clamp(2000, 150000);
    let temperature = 0.014 * f64::from(w.teacher + w.travel + w.rhythm) / 3.0;
    for step in 0..attempts {
        if step % 128 == 0 && Instant::now() >= deadline {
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
            let moved = changes(&cal, previous);
            if moved <= current.0 {
                let value = (moved, Score::compute(pb, &cal, false).cost);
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
