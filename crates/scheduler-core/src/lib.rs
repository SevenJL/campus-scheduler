mod calendar;
mod compile;
mod evaluate;
mod joint;
mod model;
mod rules;
mod score;
mod search;
mod students;
pub use joint::{Department, DepartmentReport, JointReport, joint, joint_optimize, joint_review};
pub use model::*;
pub use rules::{Level, Rule, RuleKind, RuleResult, default_rules};

use std::collections::BTreeMap;
use std::time::Instant;

pub fn sample() -> School {
    serde_json::from_str(include_str!("../../../examples/school.json")).expect("内置示例格式错误")
}

pub fn solve(school: &School) -> Result<Report, String> {
    solve_with_previous(school, None)
}

/// Validate input and its references without searching for a timetable.
pub fn validate_input(school: &School) -> Result<(), String> {
    compile::Problem::compile(school).map(|_| ())
}

pub fn solve_with_previous(
    school: &School,
    previous: Option<&BTreeMap<String, Placement>>,
) -> Result<Report, String> {
    let start = Instant::now();
    let pb = compile::Problem::compile(school)?;
    solve_compiled(&pb, previous, start, search::Goal::Stability)
}

fn solve_compiled(
    pb: &compile::Problem,
    previous: Option<&BTreeMap<String, Placement>>,
    start: Instant,
    goal: search::Goal,
) -> Result<Report, String> {
    let school = pb.school;
    let old: Vec<_> = school
        .lessons
        .iter()
        .map(|l| {
            let p = previous?.get(&l.id)?;
            if !(1..=compile::DAYS).contains(&p.day) || !(1..=pb.periods).contains(&p.period) {
                return None;
            }
            Some(compile::Choice {
                slot: (p.day - 1) * pb.periods + p.period - 1,
                room: school.rooms.iter().position(|r| r.name == p.room)?,
            })
        })
        .collect();
    let first = search::construct(pb, &old)?;
    let (best, evaluations) = search::improve(pb, first, &old, goal);
    validate_plan(pb, &best, evaluations, start)
}

fn validate_plan(
    pb: &compile::Problem,
    best: &calendar::Calendar,
    evaluations: usize,
    start: Instant,
) -> Result<Report, String> {
    // Rebuild from scratch and check hard rules over complete daily agendas,
    // independently of which partial plans were pruned during construction.
    let mut verified = calendar::Calendar::empty(pb);
    for (i, t) in pb.tasks.iter().enumerate() {
        let choice = best.placed[i].ok_or("课次缺失，已拦截结果")?;
        if !t.choices.contains(&choice) {
            return Err("有课次超出允许范围，已拦截结果".into());
        }
        verified
            .fits_base(pb, i, choice)
            .map_err(|e| e.explain(pb, i))?;
        verified.put(pb, i, choice);
    }
    let metrics = score::Score::compute(pb, &verified, true);
    for (rule, row) in pb.school.rules.iter().zip(&metrics.rule_results) {
        if rule.level == Level::Hard && row.violations > 0 {
            return Err(format!(
                "硬约束「{}」未通过。{}",
                rule.kind.title(),
                row.examples[0]
            ));
        }
    }
    Ok(metrics.report(
        pb,
        &verified,
        evaluations,
        start.elapsed().as_millis() as u64,
    ))
}

fn read_assignments(
    pb: &compile::Problem,
    assignments: &BTreeMap<String, Placement>,
) -> Result<calendar::Calendar, String> {
    if assignments.len() != pb.tasks.len() {
        return Err("课表与教学任务的数量不一致".into());
    }
    let mut cal = calendar::Calendar::empty(pb);
    for (i, l) in pb.school.lessons.iter().enumerate() {
        let p = assignments
            .get(&l.id)
            .ok_or_else(|| format!("未找到课次 {} 的安排", l.id))?;
        let c = pb.tasks[i]
            .choices
            .iter()
            .copied()
            .find(|c| {
                c.slot / pb.periods + 1 == p.day
                    && c.slot % pb.periods + 1 == p.period
                    && pb.school.rooms[c.room].name == p.room
            })
            .ok_or_else(|| {
                if (1..=compile::DAYS).contains(&p.day)
                    && (1..=pb.periods).contains(&p.period)
                    && let Some(reason) = compile::leave_conflict(
                        l,
                        &pb.teacher_leave[pb.tasks[i].teacher],
                        1 << ((p.day - 1) * pb.periods + p.period - 1),
                        pb.periods,
                    )
                {
                    return reason;
                }
                format!(
                    "{}（{}）的安排超出允许范围，请检查时间、教室和锁定",
                    l.course, l.id
                )
            })?;
        cal.fits_base(pb, i, c).map_err(|e| e.explain(pb, i))?;
        cal.put(pb, i, c);
    }
    Ok(cal)
}

/// Preview policy changes without moving courses or certifying the old solution.
pub fn inspect_rules(
    school: &School,
    assignments: &BTreeMap<String, Placement>,
) -> Result<Vec<RuleResult>, String> {
    let pb = compile::Problem::compile(school)?;
    let cal = read_assignments(&pb, assignments)?;
    Ok(evaluate::evaluate(&pb, &cal, true).1)
}

/// Validate an existing snapshot exactly, with no search or changes.
pub fn review(
    school: &School,
    assignments: &BTreeMap<String, Placement>,
) -> Result<Report, String> {
    let start = Instant::now();
    let pb = compile::Problem::compile(school)?;
    let cal = read_assignments(&pb, assignments)?;
    validate_plan(&pb, &cal, 0, start)
}
