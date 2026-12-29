use scheduler_core::{Department, Level, Placement, Rule, RuleKind, joint, joint_review, review};
use serde_json::json;

fn dept(id: i64, teacher: &str, room: &str) -> Department {
    serde_json::from_value(json!({
        "id":id, "name":format!("学院{id}"),
        "school":{
            "title":"秋季", "weeks":2, "buffer":3,
            "periods":[{"start":480,"end":575},{"start":590,"end":685},{"start":840,"end":935}],
            "buildings":["东楼"],"walk":[[0]],
            "rooms":[{"name":room,"building":"东楼","kind":"普通","capacity":50}],
            "teachers":[{"name":teacher,"max_daily":3}],
            "groups":[{"name":"一班","size":30,"max_daily":3}],
            "lessons":[{"id":"L1","course":"数学","teacher":teacher,"groups":["一班"],
                      "kind":"普通","weeks":[1,2]}],
            "weights":{"teacher":7,"travel":6,"rhythm":5}, "rules":[]
        },
        "assignments":{"L1":{"day":1,"period":1,"room":room}}
    }))
    .unwrap()
}

fn lock(d: &mut Department, day: usize, period: usize) {
    let placement = Placement {
        day,
        period,
        room: d.school.rooms[0].name.clone(),
    };
    d.assignments.insert("L1".into(), placement.clone());
    d.school.lessons[0].lock = Some(placement);
}

fn hard(d: &mut Department, kind: RuleKind, limit: u32) {
    d.school.rules.push(Rule {
        id: "上限".into(),
        kind,
        limit,
        weight: 1,
        level: Level::Hard,
        enabled: true,
        targets: vec![],
        courses: vec![],
    });
}

#[test]
fn exact_review_identifies_collisions_and_joint_repairs_one_lesson() {
    let mut ds = [dept(11, "陈老师", "101"), dept(12, "陈老师", "102")];
    let issue = joint_review(&ds).unwrap_err();
    for name in ["学院11", "学院12", "陈老师", "周一", "L1"] {
        assert!(issue.contains(name), "{issue}")
    }
    let plan = joint(&ds, None).unwrap();
    assert_eq!(plan.shared_teachers, ["陈老师"]);
    assert!(plan.shared_rooms.is_empty());
    assert_eq!(plan.report.assignments.len(), 2);
    assert!(plan.report.assignments.contains_key("11·学院11 / L1"));
    assert_eq!(
        plan.departments
            .iter()
            .zip(&ds)
            .filter(|(p, d)| p.report.assignments != d.assignments)
            .count(),
        1
    );
    for (p, d) in plan.departments.iter().zip(&mut ds) {
        assert_eq!(p.id, d.id);
        assert_eq!(p.report.assignments["L1"].room, d.school.rooms[0].name);
        review(&d.school, &p.report.assignments).unwrap();
        d.assignments = p.report.assignments.clone();
    }
    assert_eq!(
        joint_review(&ds).unwrap().report.assignments,
        plan.report.assignments
    );
    assert_eq!(
        joint(&ds, None).unwrap().report.assignments,
        plan.report.assignments
    );
}

#[test]
fn editable_department_freezes_other_plans_and_keeps_lock_semantics() {
    let mut ds = [dept(1, "陈老师", "101"), dept(2, "吴老师", "101")];
    let p = joint(&ds, Some(1)).unwrap();
    assert_ne!(p.departments[0].report.assignments, ds[0].assignments);
    assert_eq!(p.departments[1].report.assignments, ds[1].assignments);
    assert!(ds[1].school.lessons[0].lock.is_none());
    assert_eq!(p.shared_rooms, ["101"]);
    lock(&mut ds[0], 1, 1);
    assert!(joint(&ds, Some(1)).unwrap_err().contains("教室「101」"));
    assert!(joint(&ds, Some(2)).is_ok());
    assert!(joint(&ds, Some(3)).is_err());
    ds[1].assignments.clear();
    assert!(joint(&ds, Some(1)).unwrap_err().contains("学院2"));
    assert!(joint_review(&ds).is_err());
}

#[test]
fn simultaneous_namespaced_classes_and_nonoverlapping_weeks_share_legally() {
    let mut ds = [dept(1, "陈老师", "101"), dept(2, "吴老师", "102")];
    lock(&mut ds[0], 1, 1);
    lock(&mut ds[1], 1, 1);
    ds[0].school.intensity.insert("数学".into(), 1);
    ds[1].school.intensity.insert("数学".into(), 5);
    hard(&mut ds[0], RuleKind::DailyIntensity, 1);
    hard(&mut ds[1], RuleKind::DailyIntensity, 5);
    let p = joint_review(&ds).unwrap();
    assert_eq!(p.report.rule_results.len(), 2);
    assert_ne!(p.report.rule_results[0].id, p.report.rule_results[1].id);
    for d in p.departments {
        assert_eq!(d.report.rule_results[0].id, "上限")
    }
    ds[1] = dept(2, "陈老师", "101");
    lock(&mut ds[1], 1, 1);
    ds[0].school.lessons[0].weeks = vec![1];
    ds[1].school.lessons[0].weeks = vec![2];
    assert!(joint_review(&ds).is_ok());
    ds[1].school.lessons[0].weeks.push(1);
    let err = joint(&ds, None).unwrap_err();
    assert!(
        err.contains("教师「陈老师」") && err.contains("教室「101」"),
        "{err}"
    );
}

#[test]
fn room_candidates_are_limited_to_the_local_inventory() {
    let mut ds = [dept(1, "陈老师", "101"), dept(2, "吴老师", "101")];
    lock(&mut ds[0], 1, 1);
    let mut extra = ds[0].school.rooms[0].clone();
    extra.name = "仅学院1".into();
    ds[0].school.rooms.push(extra.clone());
    ds[1].school.lessons[0].allowed = vec!["1-1".into(), "1-2".into()];
    let p = joint(&ds, None).unwrap();
    assert_eq!(p.departments[1].report.assignments["L1"].period, 2);
    ds[1].school.lessons[0].allowed.pop();
    assert!(joint(&ds, None).is_err());
    ds[1].school.rooms.push(extra);
    assert_eq!(
        joint(&ds, None).unwrap().departments[1].report.assignments["L1"].room,
        "仅学院1"
    );
}

#[test]
fn merge_shared_prohibitions_preferences_and_daily_load() {
    let mut ds = [dept(1, "陈老师", "101"), dept(2, "陈老师", "101")];
    ds[0].school.teachers[0].prefer = vec!["1-1".into(), "1-2".into()];
    ds[1].school.teachers[0].blocked = vec!["1-1".into()];
    ds[1].school.teachers[0].avoid = vec!["1-2".into()];
    ds[1].school.rooms[0].blocked = vec!["1-3".into()];
    ds[0].school.lessons[0].allowed = vec!["1-1".into(), "1-2".into(), "1-3".into()];
    ds[1].school.lessons[0].allowed = vec!["2-1".into(), "1-2".into()];
    let p = joint(&ds, None).unwrap();
    assert_eq!(p.departments[0].report.assignments["L1"].period, 2);
    assert_eq!(p.report.satisfaction, Some(50.0));
    ds[1].school.lessons[0].allowed = vec!["1-3".into()];
    ds[1].school.rooms[0].blocked.clear();
    ds[0].school.teachers[0].max_daily = 1;
    assert!(joint(&ds, None).unwrap_err().contains("陈老师"));
}

#[test]
fn teacher_rules_cover_all_departments_but_leave_other_teachers_alone() {
    let mut ds = [dept(1, "陈老师", "101"), dept(2, "陈老师", "102")];
    lock(&mut ds[0], 1, 1);
    ds[1].assignments.get_mut("L1").unwrap().day = 3;
    hard(&mut ds[0], RuleKind::TeacherDays, 1);
    assert!(joint_review(&ds).unwrap_err().contains("授课天数"));
    let p = joint(&ds, None).unwrap();
    assert_eq!(p.departments[1].report.assignments["L1"].day, 1);
    ds[1] = dept(2, "吴老师", "102");
    let mut other = ds[1].school.lessons[0].clone();
    other.id = "L2".into();
    other.allowed = vec!["3-1".into()];
    ds[1].school.lessons[0].allowed = vec!["1-1".into()];
    ds[1].school.lessons.push(other);
    assert!(joint(&ds, None).is_ok());
}

#[test]
fn buffers_follow_local_groups_and_shared_teachers_only() {
    let mut ds = [dept(1, "陈老师", "101"), dept(2, "吴老师", "102")];
    ds[1].school.buffer = 16;
    lock(&mut ds[0], 1, 1);
    let mut next = ds[0].school.lessons[0].clone();
    next.id = "L2".into();
    next.lock.as_mut().unwrap().period = 2;
    ds[0]
        .assignments
        .insert(next.id.clone(), next.lock.clone().unwrap());
    ds[0].school.lessons.push(next);
    hard(&mut ds[0], RuleKind::StudentMargin, 12);
    // Only the first department has a 15-minute gap. Its 3-minute buffer
    // leaves precisely 12 minutes of slack, even after merging.
    let report = joint_review(&ds).unwrap().report;
    assert_eq!(report.transitions, 60);
    assert_eq!(report.tight, 0);
    assert!(joint(&ds, None).is_ok());
    ds[1] = dept(2, "陈老师", "102");
    ds[1].school.buffer = 16;
    lock(&mut ds[1], 2, 1);
    let message = joint_review(&ds).unwrap_err();
    assert!(
        message.contains("陈老师") && message.contains("还差 1 分钟"),
        "{message}"
    );
    assert!(joint(&ds, None).is_err());
}

#[test]
fn resolve_directed_paths_and_apply_global_teacher_margin() {
    let mut ds = [dept(1, "陈老师", "101"), dept(2, "陈老师", "202")];
    ds[0].school.buildings.push("桥".into());
    ds[0].school.walk = vec![vec![0, 5], vec![12, 0]];
    ds[1].school.rooms[0].building = "西楼".into();
    ds[1].school.buildings = vec!["西楼".into(), "桥".into()];
    ds[1].school.walk = vec![vec![0, 13], vec![6, 0]];
    lock(&mut ds[0], 1, 1);
    lock(&mut ds[1], 1, 2);
    assert!(joint_review(&ds).is_ok());
    // 15 - (5+6) - 3 = 1 minute after the shared buffer.
    hard(&mut ds[0], RuleKind::TeacherMargin, 2);
    assert!(joint_review(&ds).unwrap_err().contains("余量"));
    ds[1].school.lessons[0].lock = None;
    ds[1].school.lessons[0].allowed = vec!["1-2".into(), "1-3".into()];
    assert_eq!(
        joint(&ds, None).unwrap().departments[1].report.assignments["L1"].period,
        3
    );
    ds[0].school.rules.clear();
    lock(&mut ds[0], 1, 2);
    ds[1].school.lessons[0].allowed.clear();
    lock(&mut ds[1], 1, 1);
    assert!(joint(&ds, None).unwrap_err().contains("差 13 分钟"));
    ds[1].school.buildings[1] = "另一座桥".into();
    lock(&mut ds[0], 1, 3);
    assert!(joint_review(&ds).unwrap_err().contains("缺少楼间步行路线"));
    lock(&mut ds[0], 2, 1);
    assert!(joint_review(&ds).is_ok());
}

#[test]
fn reject_ambiguous_room_calendar_and_map_data() {
    let mut ds = [dept(1, "陈老师", "101"), dept(2, "吴老师", "101")];
    ds[1].school.rooms[0].capacity = 70;
    let err = joint(&ds, None).unwrap_err();
    for name in ["学院1", "学院2", "101", "容量"] {
        assert!(err.contains(name), "{err}")
    }
    ds[1].school.rooms[0].capacity = 50;
    ds[1].school.weeks = 3;
    assert!(joint(&ds, None).unwrap_err().contains("校历"));
    ds[1].school.weeks = 2;
    ds[1].school.periods[0].end = 570;
    assert!(joint(&ds, None).unwrap_err().contains("校历"));
    ds[1].school.periods[0].end = 575;
    for d in &mut ds {
        d.school.buildings.push("西楼".into());
        d.school.walk = vec![vec![0, 8], vec![7, 0]];
    }
    ds[1].school.walk[0][1] = 9;
    assert!(joint(&ds, None).unwrap_err().contains("步行时间不一致"));
    ds[1].school.walk[0][1] = 8;
    ds[1].school.buildings.push("桥".into());
    ds[1].school.walk = vec![vec![0, 8, 1], vec![7, 0, 1], vec![1, 1, 0]];
    assert!(joint(&ds, None).unwrap_err().contains("最短步行时间"));
    ds[1].id = 1;
    assert!(joint(&ds, None).unwrap_err().contains("重复"));
    assert!(joint(&ds[..1], None).is_err());
}

fn campuses(count: i64) -> Vec<Department> {
    let template = scheduler_core::sample();
    let old = scheduler_core::solve(&template).unwrap().assignments;
    let mut depts = Vec::new();
    for id in 1..=count {
        let mut school = template.clone();
        let mut assignments = old.clone();
        let prefix = |s: &str| format!("{id}-{s}");
        for t in &mut school.teachers {
            t.name = prefix(&t.name);
        }
        for r in &mut school.rooms {
            r.name = prefix(&r.name);
        }
        for l in &mut school.lessons {
            l.teacher = prefix(&l.teacher);
            if let Some(lock) = &mut l.lock {
                lock.room = prefix(&lock.room)
            }
        }
        for p in assignments.values_mut() {
            p.room = prefix(&p.room)
        }
        depts.push(Department {
            id,
            name: format!("学院{id}"),
            school,
            assignments,
        });
    }
    depts
}

#[test]
fn large_school_reuses_all_valid_placements_and_only_joint_limits_are_expanded() {
    let mut depts = campuses(12);
    for d in &mut depts {
        let school = &mut d.school;
        // Also exceed single-department teacher, group, room and rule caps.
        for i in 0..12 {
            let extra = format!("{}-备用{i}", d.id);
            let mut teacher = school.teachers[0].clone();
            teacher.name = extra.clone();
            school.teachers.push(teacher);
            let mut room = school.rooms[0].clone();
            room.name = extra.clone();
            school.rooms.push(room);
            let mut group = school.groups[0].clone();
            group.name = extra.clone();
            school.groups.push(group);
            let mut rule = school.rules[0].clone();
            rule.id = extra;
            rule.enabled = true;
            school.rules.push(rule);
        }
    }
    let plan = joint(&depts, None).unwrap();
    assert_eq!(plan.report.assignments.len(), 288);
    assert_eq!(plan.report.evaluations, 0);
    assert!(plan.report.rule_results.len() > 128);
    assert!(plan.shared_teachers.is_empty() && plan.shared_rooms.is_empty());
    for (p, d) in plan.departments.iter().zip(&depts) {
        assert_eq!(p.report.assignments, d.assignments);
    }
    assert_eq!(
        joint_review(&depts).unwrap().report.assignments,
        plan.report.assignments
    );
    let mut single = scheduler_core::sample();
    single.lessons = (0..201)
        .map(|i| {
            let mut lesson = single.lessons[0].clone();
            lesson.id = i.to_string();
            lesson
        })
        .collect();
    assert!(
        scheduler_core::validate_input(&single)
            .unwrap_err()
            .contains("200")
    );
    let too_many: Vec<_> = depts.into_iter().cycle().take(42).collect();
    assert!(joint(&too_many, None).unwrap_err().contains("1000"));
}

#[test]
fn repair_two_shared_teacher_collisions_at_the_joint_lesson_limit() {
    let mut depts = campuses(42);
    // 41 x 24 + 16 tasks. Only the first two departments share one teacher.
    let last = depts.last_mut().unwrap();
    last.school.lessons.truncate(16);
    last.assignments
        .retain(|id, _| last.school.lessons.iter().any(|l| l.id == *id));
    let name = depts[0].school.teachers[0].name.clone();
    let second = &mut depts[1].school;
    let old = std::mem::replace(&mut second.teachers[0].name, name.clone());
    for lesson in &mut second.lessons {
        if lesson.teacher == old {
            lesson.teacher = name.clone();
            lesson.lock = None;
        }
    }
    assert!(joint_review(&depts).unwrap_err().contains(&name));
    let repaired = joint(&depts, None).unwrap();
    assert_eq!(repaired.report.assignments.len(), 1000);
    let mut changes = 0;
    for (prior, next) in depts.iter_mut().zip(repaired.departments) {
        for (id, p) in &next.report.assignments {
            if *p != prior.assignments[id] {
                changes += 1;
                assert!(prior.id <= 2);
            }
        }
        prior.assignments = next.report.assignments;
    }
    assert_eq!(changes, 2);
    assert_eq!(
        joint_review(&depts).unwrap().report.assignments,
        repaired.report.assignments
    );
}
