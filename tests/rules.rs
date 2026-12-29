use campus_scheduler::{Placement, School, sample, solve, solve_with_previous};

fn two_classes() -> School {
    let mut s = sample();
    s.lessons.truncate(2);
    for (i, l) in s.lessons.iter_mut().enumerate() {
        l.teacher = s.teachers[i].name.clone();
        l.groups = vec![s.groups[i].name.clone()];
        l.allowed.clear();
        l.weeks = vec![1, 2];
        l.lock = Some(Placement {
            day: 1,
            period: 1,
            room: s.rooms[0].name.clone(),
        });
    }
    s
}

#[test]
fn room_can_be_reused_only_across_disjoint_weeks() {
    let mut s = two_classes();
    let err = solve(&s).unwrap_err();
    assert!(err.contains("知远101") && err.contains("M01") && err.contains("M02"));
    s.lessons[0].weeks = vec![1];
    s.lessons[1].weeks = vec![2];
    let plan = solve(&s).unwrap();
    assert_eq!(plan.assignments["M01"], plan.assignments["M02"]);
}

#[test]
fn locks_do_not_override_teacher_or_room_rules() {
    let mut s = two_classes();
    s.lessons.truncate(1);
    s.teachers[0].blocked.push("1-1".into());
    s.teachers[0].prefer.clear();
    assert!(solve(&s).unwrap_err().contains("禁用"));
    s.teachers[0].blocked.clear();
    s.rooms[0].capacity = 30;
    assert!(solve(&s).unwrap_err().contains("36 人"));
    s.rooms[0].capacity = 36;
    s.rooms[0].blocked.push("1-1".into());
    assert!(solve(&s).is_err());
    s.rooms[0].blocked.clear();
    s.lessons[0].kind = "机房".into();
    assert!(solve(&s).is_err());
}

#[test]
fn teacher_and_students_both_need_transfer_time() {
    let mut s = two_classes();
    s.lessons[0].lock.as_mut().unwrap().room = "明理302".into();
    s.lessons[1].lock = Some(Placement {
        day: 1,
        period: 2,
        room: "综合馆".into(),
    });
    s.lessons[1].kind = "体育场地".into();
    s.rooms.last_mut().unwrap().blocked.clear();
    s.lessons[1].teacher = s.teachers[0].name.clone();
    let message = solve(&s).unwrap_err();
    assert!(message.contains("林清和") && message.contains("差 5 分钟"));
    s.lessons[1].teacher = s.teachers[1].name.clone();
    assert!(solve(&s).is_ok());
    s.lessons[1].groups = s.lessons[0].groups.clone();
    assert!(solve(&s).unwrap_err().contains("计科一班"));
    s.lessons[0].lock.as_mut().unwrap().room = "知远101".into();
    let report = solve(&s).unwrap();
    assert_eq!(report.walking, 12.0);
    assert_eq!(report.tight, 72);
    s.walk[0][3] = 20;
    s.walk[2][3] = 3;
    assert_eq!(solve(&s).unwrap().walking, 11.0);
}

#[test]
fn capacity_check_accounts_for_daily_limits_and_weeks() {
    let mut s = two_classes();
    s.teachers[0].max_daily = 1;
    s.lessons[1].teacher = s.teachers[0].name.clone();
    s.lessons[1].lock.as_mut().unwrap().period = 2;
    assert!(solve(&s).unwrap_err().contains("最多只能排 1 个"));
    s.lessons[0].weeks = vec![1];
    s.lessons[1].weeks = vec![2];
    assert!(solve(&s).is_ok());
}

#[test]
fn fairness_is_per_teacher_and_skips_unspecified_preferences() {
    let mut s = two_classes();
    s.lessons[1].lock.as_mut().unwrap().period = 2;
    s.lessons[1].weeks = vec![1];
    s.teachers[1].prefer.clear();
    s.teachers[1].avoid = vec!["1-2".into()];
    let report = solve(&s).unwrap();
    assert_eq!(report.satisfaction, Some(50.0));
    assert_eq!(report.worst, Some(0.0));
    s.teachers[1].avoid.clear();
    assert_eq!(solve(&s).unwrap().satisfaction, Some(100.0));
    s.teachers[0].prefer.clear();
    s.teachers[0].avoid.clear();
    assert!(solve(&s).unwrap().satisfaction.is_none());
}

#[test]
fn reject_malformed_input_early() {
    let mut s = two_classes();
    s.lessons[0].weeks = vec![0, 1];
    assert!(solve(&s).unwrap_err().contains("越界"));
    s.lessons[0].weeks = vec![1];
    s.teachers[0].blocked.push("1-1".into());
    assert!(solve(&s).unwrap_err().contains("相互重叠"));
    s.teachers[0].blocked.clear();
    s.walk[0].clear();
    assert!(solve(&s).unwrap_err().contains("通行矩阵"));
}

#[test]
fn locking_an_existing_class_keeps_every_other_assignment() {
    let mut s = sample();
    let prior = solve(&s).unwrap();
    s.lessons[1].lock = Some(prior.assignments["M02"].clone());
    let new = solve_with_previous(&s, Some(&prior.assignments)).unwrap();
    assert_eq!(prior.assignments, new.assignments);
}
