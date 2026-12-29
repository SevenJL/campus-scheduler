use crate::{Report, calendar::Calendar, compile::*};
use std::collections::BTreeSet;

#[derive(Default)]
pub struct Score {
    pub cost: f64,
    mean: Option<f64>,
    worst: Option<f64>,
    walk: u64,
    transitions: u64,
    tight: u64,
    idle: u64,
    notes: BTreeSet<String>,
    pub rule_results: Vec<crate::RuleResult>,
}

impl Score {
    // Always evaluate a complete feasible timetable. Statistics are accumulated
    // separately from the objective so long breaks still show their real walk.
    pub fn compute(pb: &Problem, cal: &Calendar, explain: bool) -> Self {
        let s = pb.school;
        let mut out = Self::default();
        let mut loss = vec![0u32; s.teachers.len()];
        for (i, t) in pb.tasks.iter().enumerate() {
            let slot = cal.get(i).slot;
            let penalty = pb.loss[t.teacher][slot];
            loss[t.teacher] += u32::from(penalty) * t.weeks.count_ones();
            if explain && penalty == 2 {
                out.notes.insert(format!(
                    "{} 的《{}》在周{}第 {} 大节，属于尽量避开的时段",
                    pb.person(t.teacher),
                    s.lessons[i].course,
                    weekday(slot / pb.periods),
                    slot % pb.periods + 1
                ));
            }
        }
        let (mut total, mut worst, mut count) = (0.0, 0.0_f64, 0);
        let mut lowest = None;
        for (i, (&actual, &max)) in loss.iter().zip(&pb.max_loss).enumerate() {
            if max == 0 {
                continue;
            }
            let fraction = f64::from(actual) / f64::from(max);
            if fraction > worst {
                worst = fraction;
                lowest = Some(i);
            }
            total += fraction;
            count += 1;
        }
        if count > 0 {
            let mean = total / f64::from(count);
            out.mean = Some(100.0 * (1.0 - mean));
            out.worst = Some(100.0 * (1.0 - worst));
            out.cost += f64::from(s.weights.teacher) * (0.65 * mean + 0.35 * worst);
            if let Some(t) = lowest.filter(|_| explain) {
                out.notes.insert(format!(
                    "{} 的偏好满足度最低（{:.1}%），可优先协调授课时段",
                    pb.person(t),
                    100.0 * (1.0 - worst)
                ));
            }
        }
        let mut travel = 0.0;
        for &(week, multiplicity) in &pb.patterns {
            for (gi, g) in s.groups.iter().enumerate() {
                let people = u64::from(g.size) * multiplicity;
                let base = (s.teachers.len() + gi) * DAYS;
                for day in 0..DAYS {
                    let row = &cal.rows[base + day];
                    let mut last: Option<Choice> = None;
                    for &i in row {
                        if pb.tasks[i].weeks & week == 0 {
                            continue;
                        }
                        let c = cal.get(i);
                        if let Some(prev) = last {
                            let (walk, slack) = pb.transit(prev, c);
                            debug_assert!(slack >= 0);
                            let gap = s.periods[c.slot % pb.periods].start
                                - s.periods[prev.slot % pb.periods].end;
                            let idle = (c.slot - prev.slot - 1) as u64;
                            out.idle += people * idle;
                            out.walk += people * u64::from(walk);
                            out.transitions += people;
                            if slack < 3 {
                                out.tight += people;
                                if explain {
                                    out.notes.insert(format!("{} 周{}第 {} 大节前需步行 {walk} 分钟，扣除缓冲仅余 {slack} 分钟",g.name,weekday(day),c.slot%pb.periods+1));
                                }
                            }
                            let factor = if gap >= 60 { 0.25 } else { 1.0 };
                            travel += people as f64 * factor * f64::from(walk);
                        }
                        last = Some(c);
                    }
                }
            }
        }
        let attendance = pb.attendance as f64;
        let (penalty, results) = crate::evaluate::evaluate(pb, cal, explain);
        out.cost += f64::from(s.weights.travel) * travel / (10.0 * attendance) + penalty;
        out.rule_results = results;
        out
    }

    pub fn report(
        self,
        pb: &Problem,
        cal: &Calendar,
        evaluations: usize,
        elapsed_ms: u64,
    ) -> Report {
        Report {
            assignments: pb
                .school
                .lessons
                .iter()
                .enumerate()
                .map(|(i, l)| (l.id.clone(), pb.placement(cal.get(i))))
                .collect(),
            satisfaction: self.mean,
            worst: self.worst,
            walking: self.walk as f64 / self.transitions.max(1) as f64,
            transitions: self.transitions,
            tight: self.tight,
            idle: self.idle,
            notes: self.notes.into_iter().collect(),
            rule_results: self.rule_results,
            evaluations,
            elapsed_ms,
        }
    }
}

fn weekday(day: usize) -> &'static str {
    ["一", "二", "三", "四", "五"][day]
}
