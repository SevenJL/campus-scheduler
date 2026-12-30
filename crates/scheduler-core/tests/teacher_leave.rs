use scheduler_core::{
    Department, School, TeacherLeave, joint, joint_optimize, joint_review, review, solve,
    solve_with_previous, validate_input,
};
use serde_json::json;

fn department(id: i64, week: usize) -> Department {
    let room = format!("教室{id}");
    serde_json::from_value(json!({
        "id":id, "name":format!("学院{id}"),
        "school":{
            "title":"春季", "weeks":32, "buffer":3,
            "periods":[{"start":480,"end":570},{"start":590,"end":680}],
            "buildings":["主楼"], "walk":[[0]],
            "rooms":[{"name":room,"building":"主楼","kind":"普通","capacity":32}],
            "teachers":[{"name":"周言","max_daily":2,"prefer":["1-1"]}],
            "groups":[{"name":"本班","size":30,"max_daily":2}],
            "lessons":[{"id":"A","course":"写作","teacher":"周言","groups":["本班"],
                       "kind":"普通","weeks":[week],"allowed":["1-1","1-2"]}],
            "weights":{"teacher":9,"travel":6,"rhythm":5},"rules":[]
        },
        "assignments":{"A":{"day":1,"period":1,"room":room}}
    }))
    .unwrap()
}

fn leave(weeks: &[usize], slots: &[&str]) -> TeacherLeave {
    TeacherLeave {
        weeks: weeks.to_vec(),
        slots: slots.iter().map(|s| s.to_string()).collect(),
    }
}

#[test]
fn split_lesson_moves_only_on_leave_and_keeps_its_series_and_preferences() {
    let mut d = department(1, 1);
    let mut split = d.school.lessons[0].clone();
    split.id = "A#32".into();
    split.series_id = Some("A".into());
    split.weeks = vec![32];
    d.assignments
        .insert(split.id.clone(), d.assignments["A"].clone());
    d.school.lessons.push(split);
    d.school.teachers[0].leave.push(leave(&[32], &["1-1"]));
    let json = serde_json::to_value(&d.school).unwrap();
    assert_eq!(json["lessons"][1]["series_id"], "A");
    assert!(json["lessons"][0].get("series_id").is_none());
    let school: School = serde_json::from_value(json).unwrap();
    let error = review(&school, &d.assignments).unwrap_err();
    for detail in ["第 32 周", "周言", "请假", "A#32"] {
        assert!(error.contains(detail), "{error}");
    }
    let revised = solve_with_previous(&school, Some(&d.assignments)).unwrap();
    assert_eq!(revised.assignments["A"], d.assignments["A"]);
    assert_eq!(revised.assignments["A#32"].period, 2);
    assert_eq!(revised.teacher_preferences[0].preferred, Some(1));
    review(&school, &revised.assignments).unwrap();
}

#[test]
fn shared_leave_is_unioned_across_departments_in_every_joint_mode() {
    let mut d = [department(1, 1), department(2, 2)];
    d[0].school.teachers[0].leave.push(leave(&[2, 3], &["1-1"]));
    d[1].school.teachers[0].leave.push(leave(&[3], &[]));
    for dept in &d {
        review(&dept.school, &dept.assignments).unwrap();
    }
    let error = joint_review(&d).unwrap_err();
    assert!(
        error.contains("请假") && error.contains("第 2 周"),
        "{error}"
    );
    assert!(joint(&d, Some(1)).is_err());
    for result in [joint(&d, None), joint(&d, Some(2)), joint_optimize(&d)] {
        let proposal = result.unwrap();
        assert_eq!(proposal.departments[0].report.assignments, d[0].assignments);
        assert_eq!(proposal.departments[1].report.assignments["A"].period, 2);
    }
    d[1].assignments.get_mut("A").unwrap().period = 2;
    joint_review(&d).unwrap();
}

#[test]
fn full_week_lock_and_room_constraints_produce_leave_diagnostics() {
    let mut d = department(1, 7);
    d.school.teachers[0].leave.push(leave(&[6], &[]));
    review(&d.school, &d.assignments).unwrap();
    d.school.teachers[0].leave.push(leave(&[7], &[]));
    assert!(solve(&d.school).unwrap_err().contains("第 7 周"));
    d.school.teachers[0].leave[1] = leave(&[7], &["1-1"]);
    d.school.lessons[0].lock = Some(d.assignments["A"].clone());
    assert!(solve(&d.school).unwrap_err().contains("请假"));
    d.school.lessons[0].lock = None;
    d.school.rooms[0].blocked.push("1-2".into());
    assert!(solve(&d.school).unwrap_err().contains("请假"));
}

#[test]
fn leave_input_validates_weeks_slots_and_local_duplicates() {
    let mut school = department(1, 1).school;
    assert!(
        serde_json::to_value(&school).unwrap()["teachers"][0]
            .get("leave")
            .is_none()
    );
    for invalid in [
        vec![leave(&[], &[])],
        vec![leave(&[0], &[])],
        vec![leave(&[33], &[])],
        vec![leave(&[2, 2], &[])],
        vec![leave(&[1], &["0-1"])],
        vec![leave(&[1], &["6-1"])],
        vec![leave(&[1], &["1-3"])],
        vec![leave(&[2], &["1-1", "1-1"])],
        vec![leave(&[2], &["1-1"]), leave(&[2], &[])],
    ] {
        school.teachers[0].leave = invalid;
        let reason = validate_input(&school).unwrap_err();
        assert!(reason.contains("请假"), "{reason}");
    }
    school.teachers[0].leave = vec![leave(&[2], &["1-1"]), leave(&[2], &["1-2"])];
    validate_input(&school).unwrap();
}

fn split_series() -> Department {
    let mut d = department(1, 1);
    let s = &mut d.school;
    s.rooms[0].capacity = 70;
    let mut extra = s.groups[0].clone();
    extra.name = "合班".into();
    s.groups.push(extra);
    s.lessons[0].groups.push("合班".into());
    for (id, week) in [("B", 2), ("C", 3)] {
        let mut part = s.lessons[0].clone();
        part.id = id.into();
        part.series_id = Some("A".into());
        part.weeks = vec![week];
        part.groups.reverse();
        s.lessons.push(part);
        d.assignments.insert(id.into(), d.assignments["A"].clone());
    }
    // Student 001 attends only by class, 002 selected the entire series.
    s.students = serde_json::from_value(json!([
        {"id":"001","group":"本班"},
        {"id":"002","lessons":["C","A","B"]}
    ]))
    .unwrap();
    d
}

#[test]
fn temporary_parts_need_an_existing_root_and_the_same_course_and_groups() {
    let mut school = split_series().school;
    for invalid in ["未知", "B", "C"] {
        school.lessons[1].series_id = Some(invalid.into());
        let error = validate_input(&school).unwrap_err();
        assert!(error.contains("临时任务") && error.contains("B"), "{error}");
    }
    school.lessons[1].series_id = Some("A".into());
    school.lessons[1].course = "其他课程".into();
    assert!(validate_input(&school).unwrap_err().contains("课程名"));
    school.lessons[1].course = "写作".into();
    school.lessons[1].groups.pop();
    assert!(validate_input(&school).unwrap_err().contains("班级"));
}

#[test]
fn series_disallows_overlapping_weeks_and_incomplete_explicit_selections() {
    let mut d = split_series();
    review(&d.school, &d.assignments).unwrap();
    for week in [1, 2] {
        d.school.lessons[2].weeks = vec![week];
        let error = validate_input(&d.school).unwrap_err();
        assert!(
            error.contains("重叠") && error.contains(&format!("第 {week} 周")),
            "{error}"
        );
    }
    d.school.lessons[2].weeks = vec![3];
    for choices in [vec!["B"], vec!["B", "C"], vec!["A", "C"], vec!["A"]] {
        d.school.students[1].lessons = choices.into_iter().map(String::from).collect();
        let error = validate_input(&d.school).unwrap_err();
        assert!(
            error.contains("002") && error.contains("临时任务"),
            "{error}"
        );
    }
    // Explicit selections are validated separately from automatic class attendance.
    d.school.students[1].group = Some("本班".into());
    assert!(review(&d.school, &d.assignments).is_err());
}

#[test]
fn joint_review_resolves_series_ids_before_namespacing_department_tasks() {
    let mut d = [split_series(), department(2, 4)];
    d[0].school.lessons.reverse();
    joint_review(&d).unwrap();
    d[0].school.students[1].lessons.pop();
    let error = joint_review(&d).unwrap_err();
    assert!(error.contains("学院1") && error.contains("002"), "{error}");
}
