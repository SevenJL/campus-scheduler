use crate::{Report, StudentMetrics, TeacherPreference, calendar::Calendar, compile::*};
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
    students: Option<StudentMetrics>,
    preferences: Vec<TeacherPreference>,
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
        let mut avoided = 0u64;
        let mut sessions = explain.then(|| vec![[0u32; 3]; s.teachers.len()]);
        for (i, t) in pb.tasks.iter().enumerate() {
            let slot = cal.get(i).slot;
            let penalty = pb.loss[t.teacher][slot];
            if let Some(counts) = &mut sessions {
                counts[t.teacher][penalty as usize] += t.weeks.count_ones();
            }
            loss[t.teacher] += u32::from(penalty) * t.weeks.count_ones();
            if penalty == 2 {
                avoided += u64::from(t.weeks.count_ones());
            }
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
            if let Some(counts) = &sessions {
                let t = &s.teachers[i];
                out.preferences.push(TeacherPreference {
                    name: t.name.clone(),
                    sessions: counts[i].iter().sum(),
                    preferred: (!t.prefer.is_empty()).then_some(counts[i][0]),
                    avoided: counts[i][2],
                    satisfaction: 100.0 * (1.0 - fraction),
                });
            }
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
            // Distinguish an explicit request to avoid a slot from two
            // missed positive preferences with the same total loss.
            let avoid_rate = avoided as f64 / pb.book.teacher_load as f64;
            out.cost +=
                f64::from(s.weights.teacher) * (0.65 * mean + 0.35 * worst + 0.25 * avoid_rate);
            if let Some(t) = lowest.filter(|_| explain) {
                out.notes.insert(format!(
                    "{} 的偏好满足度最低（{:.1}%），可优先协调授课时段",
                    pb.person(t),
                    100.0 * (1.0 - worst)
                ));
            }
        }
        let mut travel = 0.0;
        let mut selected_travel = 0.0;
        let mut selected_walk = 0u64;
        let mut overload = 0u64;
        let mut selected = StudentMetrics {
            count: pb.roster.count,
            cross_department: pb.roster.cross_department,
            ..StudentMetrics::default()
        };
        for &(week, multiplicity) in &pb.patterns {
            // Count registered students on their full itinerary only. An
            // elective can fill a gap and change both adjacent transfers.
            for (gi, size) in pb
                .roster
                .remaining
                .iter()
                .copied()
                .chain(pb.roster.cohorts.iter().map(|c| c.size))
                .enumerate()
            {
                if size == 0 {
                    continue;
                }
                let individual = gi >= s.groups.len();
                let people = u64::from(size) * multiplicity;
                let person = s.teachers.len() + gi;
                let base = person * DAYS;
                for day in 0..DAYS {
                    let row = &cal.rows[base + day];
                    let mut last: Option<Choice> = None;
                    let mut load = 0u64;
                    for &i in row {
                        if pb.tasks[i].weeks & week == 0 {
                            continue;
                        }
                        let c = cal.get(i);
                        load += 1;
                        if let Some(prev) = last {
                            let (walk, slack) = pb.transit(person, prev, c);
                            debug_assert!(slack >= 0);
                            let gap = s.periods[c.slot % pb.periods].start
                                - s.periods[prev.slot % pb.periods].end;
                            let idle = (c.slot - prev.slot - 1) as u64;
                            out.idle += people * idle;
                            out.walk += people * u64::from(walk);
                            out.transitions += people;
                            if slack < 3 {
                                out.tight += people;
                                if explain && !individual {
                                    out.notes.insert(format!("{} 周{}第 {} 大节前需步行 {walk} 分钟，扣除缓冲仅余 {slack} 分钟",pb.person(person),weekday(day),c.slot%pb.periods+1));
                                }
                            }
                            let factor = if gap >= 60 { 0.25 } else { 1.0 };
                            let weighted_walk = people as f64 * factor * f64::from(walk);
                            travel += weighted_walk;
                            if individual {
                                selected.transitions += people;
                                selected_walk += people * u64::from(walk);
                                selected_travel += weighted_walk;
                                selected.idle += people * idle;
                                if slack < 3 {
                                    selected.tight += people;
                                }
                            }
                        }
                        last = Some(c);
                    }
                    if individual {
                        overload += people * load.saturating_sub(2).pow(2);
                    }
                }
            }
        }
        let attendance = pb.attendance as f64;
        let (penalty, results) = crate::evaluate::evaluate(pb, cal, explain);
        out.cost += f64::from(s.weights.travel) * travel / (10.0 * attendance) + penalty;
        if selected.count != 0 {
            selected.walking = selected_walk as f64 / selected.transitions.max(1) as f64;
            // Normalize by registered attendance so a small elective cohort
            // still has a voice among large lecture sections.
            let attended = pb.roster.attendance.max(1) as f64;
            out.cost += f64::from(s.weights.rhythm)
                * (0.6 * selected.idle as f64 + 0.25 * overload as f64)
                / attended;
            out.cost += f64::from(s.weights.travel)
                * (selected_travel / 20.0 + 0.3 * selected.tight as f64)
                / attended;
            if explain && selected.tight != 0 {
                out.notes.insert(format!(
                    "已登记学生有 {} 人次转场余量不足 3 分钟，可调整教室或拉开上课时间",
                    selected.tight
                ));
            }
            out.students = Some(selected);
        }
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
            teacher_preferences: self.preferences,
            students: self.students,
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
