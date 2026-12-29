use campus_scheduler::{Rule, School, inspect_rules, review, solve};
use serde_json::{Value, json};

// Two fixed lessons. The first transfer has 15 - 10 - 3 = 2 minutes to spare.
// Periods 2 and 3 are separated by exactly one hour.
fn fixture() -> Value {
    json!({
        "title":"规则测试", "weeks":4, "buffer":3, "rules":[],
        "periods":[{"start":480,"end":570},{"start":585,"end":675},
                   {"start":735,"end":825},{"start":840,"end":930}],
        "buildings":["A","B"], "walk":[[0,10],[10,0]],
        "rooms":[{"name":"A1","building":"A","kind":"普通","capacity":25},
                 {"name":"B1","building":"B","kind":"普通","capacity":25}],
        "teachers":[{"name":"林","max_daily":4},{"name":"王","max_daily":4}],
        "groups":[{"name":"甲","size":7,"max_daily":4},{"name":"乙","size":11,"max_daily":4}],
        "lessons":[
            {"id":"a","course":"数学","teacher":"林","groups":["甲"],"kind":"普通",
             "weeks":[1,2,3,4],"lock":{"day":1,"period":1,"room":"A1"}},
            {"id":"b","course":"写作","teacher":"林","groups":["甲"],"kind":"普通",
             "weeks":[1,2,3,4],"lock":{"day":1,"period":2,"room":"B1"}}
        ],
        "weights":{"teacher":5,"travel":5,"rhythm":5}
    })
}

fn school() -> School {
    serde_json::from_value(fixture()).unwrap()
}

fn rule(kind: &str, level: &str, limit: u32, targets: &[&str]) -> Rule {
    serde_json::from_value(json!({
        "id":kind, "kind":kind, "level":level, "enabled":true, "weight":5,
        "targets":targets, "courses":[], "limit":limit
    }))
    .unwrap()
}

#[test]
fn omitted_rules_upgrade_old_json_but_an_explicit_empty_list_is_preserved() {
    let mut data = fixture();
    data.as_object_mut().unwrap().remove("rules");
    let legacy: School = serde_json::from_value(data).unwrap();
    assert!(!legacy.rules.is_empty());
    assert!(solve(&legacy).is_ok());

    let mut s = school();
    assert!(solve(&s).unwrap().rule_results.is_empty());
    s.teachers[0].max_daily = 1;
    assert!(solve(&s).is_err(), "base limits remain mandatory");
}

#[test]
fn count_overlapping_weeks_per_group_but_only_once_per_teacher() {
    let mut s = school();
    for lesson in &mut s.lessons {
        lesson.groups.push("乙".into());
    }
    s.lessons[1].weeks = vec![2, 4];
    s.rules = vec![
        rule("student_daily", "soft", 1, &[]),
        rule("teacher_daily", "soft", 1, &[]),
        rule("student_consecutive", "soft", 1, &["乙"]),
        rule("teacher_consecutive", "hard", 1, &["王"]),
    ];
    let report = solve(&s).unwrap();
    for (id, events, people) in [
        ("student_daily", 4, 36),
        ("teacher_daily", 2, 2),
        ("student_consecutive", 2, 22),
        ("teacher_consecutive", 0, 0),
    ] {
        let r = report.rule_results.iter().find(|r| r.id == id).unwrap();
        assert_eq!((r.violations, r.affected), (events, people), "{id}");
    }
}

#[test]
fn preview_reports_hard_conflicts_without_certifying_the_plan() {
    let mut s = school();
    let plan = solve(&s).unwrap().assignments;
    for kind in ["teacher_margin", "student_margin"] {
        s.rules = vec![rule(kind, "hard", 2, &[])];
        review(&s, &plan).unwrap();
        s.rules = vec![rule(kind, "hard", 3, &[])];
        let hits = inspect_rules(&s, &plan).unwrap();
        assert_eq!(hits[0].violations, 4);
        assert!(!hits[0].examples.is_empty());
        assert!(review(&s, &plan).is_err());
        assert!(solve(&s).is_err(), "locked times cannot change");

        s.rules[0].enabled = false;
        let result = solve(&s).unwrap();
        let row = &result.rule_results[0];
        assert_eq!((row.violations, row.affected, row.penalty), (0, 0, 0.0));
        assert!(row.examples.is_empty());
    }
}

#[test]
fn penalty_respects_rule_weight_and_selected_category() {
    let mut s = school();
    for kind in ["student_daily", "teacher_daily", "student_margin"] {
        s.rules = vec![rule(
            kind,
            "soft",
            if kind == "student_margin" { 3 } else { 1 },
            &[],
        )];
        let base = solve(&s).unwrap().rule_results[0].penalty;
        assert!(base > 0.0);
        s.rules[0].weight = 10;
        let doubled = solve(&s).unwrap().rule_results[0].penalty;
        assert!((2.0 * base - doubled).abs() < 1e-9);
        let mut muted = s.clone();
        match kind {
            "student_daily" => muted.weights.rhythm = 0,
            "teacher_daily" => muted.weights.teacher = 0,
            _ => muted.weights.travel = 0,
        }
        let report = solve(&muted).unwrap();
        assert_eq!(report.rule_results[0].penalty, 0.0);
        assert_eq!(report.rule_results[0].violations, 4);
    }
}

#[test]
fn lunch_break_resets_both_consecutive_limits() {
    let mut s = school();
    s.lessons[0].lock.as_mut().unwrap().period = 2;
    s.lessons[1].lock.as_mut().unwrap().period = 3;
    for kind in ["teacher_consecutive", "student_consecutive"] {
        s.rules = vec![rule(kind, "hard", 1, &[])];
        solve(&s).unwrap();
        let mut shorter = s.clone();
        shorter.periods[2].start -= 1;
        assert!(solve(&shorter).is_err());
    }
}

#[test]
fn spacing_uses_course_filter_week_intersection_and_actual_day_difference() {
    let mut s = school();
    s.lessons[1].course = "数学".into();
    s.lessons[1].lock.as_mut().unwrap().day = 2;
    let mut spare = s.lessons[1].clone();
    spare.id = "c".into();
    spare.course = "写作".into();
    spare.lock.as_mut().unwrap().day = 5;
    s.lessons.push(spare);
    s.rules = vec![rule("course_spacing", "hard", 2, &["甲"])];
    s.rules[0].courses = vec!["写作".into()];
    solve(&s).unwrap();
    s.rules[0].courses = vec!["数学".into()];
    assert!(solve(&s).is_err());
    s.lessons[1].lock.as_mut().unwrap().day = 3;
    solve(&s).unwrap();
    s.lessons[1].lock.as_mut().unwrap().day = 2;
    s.lessons[0].weeks = vec![1, 3];
    s.lessons[1].weeks = vec![2, 4];
    solve(&s).unwrap();
}

#[test]
fn teacher_days_limit_is_checked_within_each_week() {
    let mut s = school();
    s.rules = vec![rule("teacher_days", "hard", 1, &["林"])];
    solve(&s).unwrap();
    s.lessons[1].lock.as_mut().unwrap().day = 2;
    assert!(solve(&s).is_err());
    s.lessons[0].weeks = vec![1, 3];
    s.lessons[1].weeks = vec![2, 4];
    solve(&s).unwrap();
}

#[test]
fn intensity_uses_a_default_of_three_and_respects_class_scope() {
    let mut s = school();
    s.rules = vec![rule("daily_intensity", "hard", 6, &["甲"])];
    solve(&s).unwrap();
    s.intensity.insert("数学".into(), 4);
    assert!(solve(&s).is_err());
    s.rules = vec![rule("daily_intensity", "hard", 6, &["乙"])];
    solve(&s).unwrap();
}

#[test]
fn partial_timetable_gaps_can_be_filled_before_hard_validation() {
    let mut s = school();
    s.rules = vec![rule("student_idle", "hard", 0, &[])];
    s.lessons[1].lock.as_mut().unwrap().period = 3;
    let mut filler = s.lessons[0].clone();
    filler.id = "middle".into();
    filler.lock = None;
    filler.allowed = vec!["2-1".into(), "1-2".into()];
    s.lessons.push(filler);
    let report = solve(&s).unwrap();
    let middle = &report.assignments["middle"];
    assert_eq!((middle.day, middle.period), (1, 2));
    assert_eq!(report.idle, 0);
    review(&s, &report.assignments).unwrap();
    s.lessons[2].weeks = vec![1, 3];
    assert!(solve(&s).is_err(), "even weeks still contain a gap");
}

#[test]
fn soft_rules_improve_the_plan_even_without_a_hard_restriction() {
    let mut s = school();
    s.lessons[1].lock = None;
    s.lessons[1].allowed = vec!["1-2".into(), "2-2".into()];
    s.teachers[0].prefer = vec!["1-2".into()];
    s.weights.teacher = 0;
    s.weights.travel = 0;
    s.rules = vec![rule("student_daily", "soft", 1, &[])];
    let report = solve(&s).unwrap();
    assert_eq!(report.assignments["b"].day, 2);
    assert_eq!(report.rule_results[0].violations, 0);
}

#[test]
fn invalid_policy_data_is_rejected_before_solving() {
    let mut s = school();
    s.rules = vec![rule("student_daily", "hard", 1, &["林"])];
    assert!(solve(&s).is_err(), "teacher is not a class");
    s.rules = vec![rule("student_daily", "soft", 2, &[]); 2];
    assert!(solve(&s).is_err(), "duplicate rule IDs");
    s.rules = vec![rule("teacher_days", "soft", 6, &[])];
    assert!(solve(&s).is_err());
    s.rules.clear();
    s.intensity.insert("数学".into(), 6);
    assert!(solve(&s).is_err());
}

#[test]
fn saved_assignments_are_revalidated_instead_of_silently_rerouted() {
    let s = school();
    let mut plan = solve(&s).unwrap().assignments;
    let expected = plan.clone();
    assert_eq!(review(&s, &plan).unwrap().assignments, expected);
    plan.get_mut("a").unwrap().day = 2;
    assert!(review(&s, &plan).is_err());
    plan.remove("a");
    assert!(review(&s, &plan).is_err());
}

#[test]
fn capacity_diagnostic_does_not_block_a_preview() {
    let mut s = campus_scheduler::sample();
    let original = solve(&s).unwrap();
    s.rules = vec![rule("student_daily", "hard", 2, &["计科一班"])];
    let result = inspect_rules(&s, &original.assignments).unwrap();
    assert!(result[0].violations > 0);
    let error = solve(&s).unwrap_err();
    assert!(
        error.contains("计科一班") && error.contains("13") && error.contains("10"),
        "{error}"
    );
}
