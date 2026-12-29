//! One definition of each rule drives search, preview and final scoring.
use crate::{
    calendar::{Calendar, Conflict},
    compile::{Choice, DAYS, Problem},
    rules::{Level, Rule, RuleKind::*, RuleResult},
};

#[derive(Clone, Copy)]
struct Event {
    lesson: usize,
    at: Choice,
}

/// Early necessary bounds for a NEW plan. Keep this separate from compilation:
/// a policy that cannot be met must still be inspectable on the old timetable.
pub fn check_capacity(pb: &Problem) -> Result<(), String> {
    let s = pb.school;
    for (p, indexes) in pb.book.hard.iter().enumerate() {
        if indexes.is_empty() {
            continue;
        }
        for &(week, _) in &pb.patterns {
            let mut slots = 0u64;
            let mut load = 0;
            let mut intensity = 0;
            let mut counts = std::collections::BTreeMap::new();
            for (i, t) in pb.tasks.iter().enumerate() {
                if t.weeks & week == 0 || !t.people.contains(&p) {
                    continue;
                }
                for c in &t.choices {
                    slots |= 1 << c.slot;
                }
                load += 1;
                intensity += pb.book.intensity[i];
                *counts.entry(&s.lessons[i].course).or_insert(0) += 1;
            }
            if load == 0 {
                continue;
            }
            let context = format!("{} 第 {} 周", pb.person(p), week.trailing_zeros() + 1);
            let mut capacities: [u32; DAYS] = std::array::from_fn(|day| {
                let mask = (1u64 << pb.periods) - 1;
                ((slots >> (day * pb.periods)) & mask)
                    .count_ones()
                    .min(pb.daily_limits[p] as u32)
            });
            let mut days = DAYS;
            let open = capacities.iter().filter(|&&c| c > 0).count() as u32;
            for &index in indexes {
                let rule = &s.rules[index];
                let title = rule.kind.title();
                match rule.kind {
                    TeacherDays => days = days.min(rule.limit as usize),
                    TeacherDaily | StudentDaily => {
                        for n in &mut capacities {
                            *n = (*n).min(rule.limit);
                        }
                    }
                    DailyIntensity if intensity > open * rule.limit => {
                        return Err(format!(
                            "{context} 的课程总强度为 {intensity}，可排 {open} 天，按「{title}」每天 {} 分最多容纳 {} 分。请检查强度或上限。",
                            rule.limit,
                            open * rule.limit
                        ));
                    }
                    CourseSpacing => {
                        let cap = 1 + (DAYS as u32 - 1) / rule.limit;
                        for (&course, &n) in &counts {
                            if (rule.courses.is_empty() || rule.courses.contains(course)) && n > cap
                            {
                                return Err(format!(
                                    "{context} 有 {n} 次《{course}》，按「{title}」{} 天最多能排 {cap} 次。请缩短间隔或调整周次。",
                                    rule.limit
                                ));
                            }
                        }
                    }
                    _ => {}
                }
            }
            capacities.sort_unstable_by(|a, b| b.cmp(a));
            let cap: u32 = capacities[..days].iter().sum();
            if load > cap {
                let restrictions = indexes
                    .iter()
                    .map(|&index| &s.rules[index])
                    .filter(|r| matches!(r.kind, TeacherDays | TeacherDaily | StudentDaily))
                    .map(|r| format!("{} {}", r.kind.title(), r.limit))
                    .collect::<Vec<_>>()
                    .join("、");
                return Err(format!(
                    "{context} 需要 {load} 个大节，按硬约束「{restrictions}」及可用时段最多能排 {cap} 个。请调整适用对象、阈值或改为软约束。"
                ));
            }
        }
    }
    Ok(())
}

fn agenda(out: &mut Vec<Event>, pb: &Problem, cal: &Calendar, p: usize, week: u32) {
    out.clear();
    for day in 0..DAYS {
        for &i in &cal.rows[p * DAYS + day] {
            if pb.tasks[i].weeks & week != 0 {
                out.push(Event {
                    lesson: i,
                    at: cal.get(i),
                });
            }
        }
    }
}

fn runs(pb: &Problem, first: Event, second: Event) -> bool {
    let periods = &pb.school.periods;
    first.at.slot + 1 == second.at.slot
        && periods[second.at.slot % pb.periods].start - periods[first.at.slot % pb.periods].end < 60
}

// Each hit represents one affected day, run, pair, or week. Reporting expands
// it by the number of real weeks sharing this timetable.
fn visit(pb: &Problem, p: usize, rule: &Rule, items: &[Event], mut hit: impl FnMut(u32, &[Event])) {
    let day = |e: &Event| e.at.slot / pb.periods;
    let course = |e: &Event| &pb.school.lessons[e.lesson].course;
    let days = || items.chunk_by(|a, b| day(a) == day(b));
    match rule.kind {
        TeacherDays => {
            let count = days().count() as u32;
            if count > rule.limit {
                hit(count, items);
            }
        }
        CourseSpacing => {
            for (i, a) in items.iter().enumerate() {
                if !rule.courses.is_empty() && !rule.courses.contains(course(a)) {
                    continue;
                }
                for b in &items[i + 1..] {
                    let gap = (day(b) - day(a)) as u32;
                    if gap >= rule.limit {
                        break;
                    }
                    if course(a) == course(b) {
                        hit(gap, &[*a, *b]);
                    }
                }
            }
        }
        kind => {
            for row in days() {
                match kind {
                    TeacherConsecutive | StudentConsecutive => {
                        for run in row.chunk_by(|a, b| runs(pb, *a, *b)) {
                            if run.len() > rule.limit as usize {
                                hit(run.len() as u32, run);
                            }
                        }
                    }
                    StudentMargin | TeacherMargin => {
                        for pair in row.windows(2) {
                            let (_, slack) = pb.transit(p, pair[0].at, pair[1].at);
                            if slack < rule.limit as i32 {
                                hit(slack.max(0) as u32, pair);
                            }
                        }
                    }
                    _ => {
                        let actual = match kind {
                            StudentDaily | TeacherDaily => row.len() as u32,
                            DailyIntensity => row.iter().map(|e| pb.book.intensity[e.lesson]).sum(),
                            StudentIdle => {
                                (row.last().unwrap().at.slot + 1 - row[0].at.slot - row.len())
                                    as u32
                            }
                            _ => unreachable!(),
                        };
                        if actual > rule.limit {
                            hit(actual, row);
                        }
                    }
                }
            }
        }
    }
}

pub fn check_insertion(pb: &Problem, cal: &Calendar, i: usize, c: Choice) -> Result<(), Conflict> {
    let t = &pb.tasks[i];
    let mut items = Vec::new();
    for &p in &t.people {
        // Class policies apply to the class agenda. Individual itineraries
        // have their own base overlap, travel and daily limits in Calendar.
        if p >= pb.book.hard.len() || pb.book.hard[p].is_empty() {
            continue;
        }
        for &(week, _) in &pb.patterns {
            if t.weeks & week == 0 {
                continue;
            }
            agenda(&mut items, pb, cal, p, week);
            let pos = items.partition_point(|e| e.at.slot < c.slot);
            items.insert(pos, Event { lesson: i, at: c });
            for &index in &pb.book.hard[p] {
                let rule = &pb.school.rules[index];
                let mut violation = None;
                let mut gaps = 0;
                visit(pb, p, rule, &items, |actual, _| {
                    violation.get_or_insert(actual);
                    if rule.kind == StudentIdle {
                        gaps += actual - rule.limit;
                    }
                });
                if let Some(actual) = violation {
                    // A gap in a partial timetable can still be filled. Each
                    // remaining lesson can remove at most one missing block.
                    if gaps > 0 {
                        let remaining = pb
                            .tasks
                            .iter()
                            .enumerate()
                            .filter(|(j, other)| {
                                i != *j
                                    && cal.placed[*j].is_none()
                                    && other.weeks & week != 0
                                    && other.people.contains(&p)
                            })
                            .take(gaps as usize)
                            .count();
                        if remaining >= gaps as usize {
                            continue;
                        }
                    }
                    return Err(Conflict::Policy {
                        rule: index,
                        person: p,
                        week,
                        actual,
                    });
                }
            }
        }
    }
    Ok(())
}

fn example(
    pb: &Problem,
    p: usize,
    week: u32,
    actual: u32,
    rule: &Rule,
    events: &[Event],
) -> String {
    let weeks = (0..pb.school.weeks)
        .filter(|w| week & (1 << w) != 0)
        .map(|w| (w + 1).to_string())
        .collect::<Vec<_>>();
    let when = if weeks.len() == pb.school.weeks {
        "每周".to_owned()
    } else {
        format!("第 {} 周", weeks.join("、"))
    };
    let detail = events
        .iter()
        .take(5)
        .map(|e| {
            let l = &pb.school.lessons[e.lesson];
            let day = ["一", "二", "三", "四", "五"][e.at.slot / pb.periods];
            format!(
                "周{day}第 {} 大节《{}》",
                e.at.slot % pb.periods + 1,
                l.course
            )
        })
        .collect::<Vec<_>>()
        .join("、");
    format!(
        "{} · {when} · {detail}{}，实际 {actual}，要求{} {}",
        pb.person(p),
        if events.len() > 5 { "等" } else { "" },
        if rule.kind.minimum() {
            "至少"
        } else {
            "至多"
        },
        rule.limit
    )
}

pub fn evaluate(pb: &Problem, cal: &Calendar, explain: bool) -> (f64, Vec<RuleResult>) {
    let s = pb.school;
    let mut results = if explain {
        s.rules
            .iter()
            .map(|r| RuleResult {
                id: r.id.clone(),
                ..Default::default()
            })
            .collect()
    } else {
        vec![]
    };
    let mut items = Vec::new();
    let mut cost = 0.0;
    for (p, indexes) in pb.book.by_person.iter().enumerate() {
        if indexes.is_empty() {
            continue;
        }
        let (size, denominator) = if p < s.teachers.len() {
            (1, pb.book.teacher_load)
        } else {
            (
                u64::from(s.groups[p - s.teachers.len()].size),
                pb.attendance,
            )
        };
        for &(week, times) in &pb.patterns {
            agenda(&mut items, pb, cal, p, week);
            if items.is_empty() {
                continue;
            }
            for &idx in indexes {
                let rule = &s.rules[idx];
                if !explain && rule.level == Level::Hard {
                    continue;
                }
                visit(pb, p, rule, &items, |actual, events| {
                    let excess = f64::from(actual.abs_diff(rule.limit));
                    let severity = if matches!(rule.kind, StudentDaily | TeacherDaily) {
                        excess * excess
                    } else {
                        excess
                    };
                    let penalty = if rule.level == Level::Hard {
                        0.0
                    } else {
                        severity
                            * f64::from(rule.weight)
                            * rule.kind.scale(&s.weights)
                            * (size * times) as f64
                            / denominator as f64
                    };
                    cost += penalty;
                    if explain {
                        let result = &mut results[idx];
                        result.violations += times;
                        result.affected += size * times;
                        result.penalty += penalty;
                        if result.examples.len() < 5 {
                            result
                                .examples
                                .push(example(pb, p, week, actual, rule, events));
                        }
                    }
                });
            }
        }
    }
    (cost, results)
}
