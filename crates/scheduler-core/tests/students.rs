use scheduler_core::{
    Department, School, Student, joint, joint_optimize, joint_review, review, solve, validate_input,
};

fn fixtures() -> [Department; 2] {
    [
        (
            1,
            include_str!("../../../examples/students/humanities.json"),
        ),
        (2, include_str!("../../../examples/students/data.json")),
    ]
    .map(|(id, json)| {
        let school: School = serde_json::from_str(json).unwrap();
        Department {
            id,
            name: school.title.clone(),
            assignments: solve(&school).unwrap().assignments,
            school,
        }
    })
}

#[test]
fn cross_department_identity_joins_class_and_electives_but_keeps_local_lesson_ids() {
    let mut ds = fixtures();
    let error = joint_review(&ds).unwrap_err();
    for tag in ["000041", "第 1 周", "写作基础", "数据可视化", "撞课"] {
        assert!(error.contains(tag), "{error}");
    }
    let stable = joint(&ds, None).unwrap();
    assert!(stable.shared_rooms.is_empty() && stable.shared_teachers.is_empty());
    assert_eq!(stable.departments[0].report.assignments, ds[0].assignments);
    assert_eq!(stable.departments[1].report.assignments["L01"].period, 2);
    // Same Friday slot, disjoint sets of weeks.
    assert_eq!(
        stable.departments[1].report.assignments["L03"],
        ds[1].assignments["L03"]
    );
    ds[1].assignments = stable.departments[1].report.assignments.clone();
    let report = joint_review(&ds).unwrap().report;
    let students = report.students.unwrap();
    assert_eq!((students.count, students.cross_department), (4, 2));
    assert_eq!(
        (students.transitions, students.idle, students.tight),
        (48, 16, 0)
    );
    assert_eq!(report.transitions, students.transitions);
    assert!((students.walking - (8.0 * 32.0 + 3.0 * 16.0) / 48.0).abs() < 1e-9);
    assert_eq!(joint(&ds, None).unwrap().report.evaluations, 0);
}

#[test]
fn quality_mode_can_improve_even_a_valid_saved_plan_without_unlocking_anything() {
    let mut ds = fixtures();
    ds[1].assignments.get_mut("L01").unwrap().period = 4; // feasible, but explicitly avoided
    let stable = joint(&ds, None).unwrap();
    assert_eq!(stable.departments[1].report.assignments, ds[1].assignments);
    assert_eq!(stable.report.students.unwrap().idle, 80);
    let before = stable
        .report
        .teacher_preferences
        .iter()
        .find(|t| t.name == "高岚")
        .unwrap();
    assert_eq!(
        (before.sessions, before.preferred, before.avoided),
        (24, Some(8), 16)
    );
    let improved = joint_optimize(&ds).unwrap();
    assert_eq!(
        improved.departments[0].report.assignments,
        ds[0].assignments
    );
    assert_eq!(improved.report.satisfaction, Some(100.0));
    assert!(improved.report.worst > stable.report.worst);
    let after = improved
        .report
        .teacher_preferences
        .iter()
        .find(|t| t.name == "高岚")
        .unwrap();
    assert_eq!(
        (after.sessions, after.preferred, after.avoided),
        (24, Some(24), 0)
    );
    assert_eq!(improved.report.students.unwrap().idle, 0);
    ds[1].assignments = improved.departments[1].report.assignments.clone();
    assert_eq!(
        joint_review(&ds).unwrap().report.assignments,
        improved.report.assignments
    );
}

#[test]
fn personal_transfers_enforce_direction_buffer_and_combined_daily_limits() {
    let mut ds = fixtures();
    ds[1].assignments.get_mut("L01").unwrap().period = 2;
    ds[1].school.buffer = 12; // 20 minutes - 8 minutes walk - 12 buffer
    let metrics = joint_review(&ds).unwrap().report.students.unwrap();
    assert_eq!(metrics.tight, 32);
    ds[1].school.buffer = 13;
    let error = joint_review(&ds).unwrap_err();
    assert!(
        error.contains("000041") && error.contains("还差 1 分钟"),
        "{error}"
    );
    let relocated = joint(&ds, Some(2)).unwrap();
    assert_eq!(relocated.departments[1].report.assignments["L01"].period, 4);
    ds[1].school.buffer = 3;
    ds[0].school.groups[0].max_daily = 1;
    let error = joint(&ds, None).unwrap_err();
    assert!(
        error.contains("000041") && error.contains("每日上限"),
        "{error}"
    );
}

#[test]
fn one_person_one_seat_and_one_itinerary_even_with_redundant_enrollment() {
    let [home, _] = fixtures();
    let mut school = home.school;
    // The 32-seat room is full. Listing a class meeting explicitly is harmless.
    school.students[0].lessons.push("L01".into());
    let mut late = school.lessons[0].clone();
    late.id = "L06".into();
    late.lock.as_mut().unwrap().period = 3;
    school.lessons.push(late);
    let regular = solve(&school).unwrap();
    assert_eq!((regular.transitions, regular.idle), (32 * 16, 32 * 16));
    assert_eq!(regular.students.unwrap().idle, 3 * 16);
    let mut extra = school.lessons[0].clone();
    extra.groups.clear();
    extra.id = "L07".into();
    extra.teacher = school.teachers[1].name.clone();
    extra.lock.as_mut().unwrap().period = 2;
    school.lessons.push(extra);
    school.students[0].lessons.push("L07".into());
    let filled = solve(&school).unwrap();
    assert_eq!((filled.transitions, filled.idle), (33 * 16, 31 * 16));
    assert_eq!(filled.students.unwrap().idle, 2 * 16);
    review(&school, &filled.assignments).unwrap();
    school.students.push(Student {
        id: "visiting".into(),
        group: None,
        lessons: vec!["L01".into()],
    });
    assert!(validate_input(&school).unwrap_err().contains("33 人"));
}

#[test]
fn malformed_or_ambiguous_rosters_are_rejected_at_input() {
    let [home, away] = fixtures();
    let reject = |mut school: School, edit: fn(&mut School), reason: &str| {
        edit(&mut school);
        let err = validate_input(&school).unwrap_err();
        assert!(err.contains(reason), "{err}");
    };
    reject(
        home.school.clone(),
        |s| s.students[0].id = " A".into(),
        "编号",
    );
    reject(
        home.school.clone(),
        |s| s.students[0].id = "a".repeat(65),
        "编号",
    );
    reject(
        home.school.clone(),
        |s| s.students.push(s.students[0].clone()),
        "重复",
    );
    reject(
        home.school.clone(),
        |s| s.students[0].group = Some("missing".into()),
        "未登记",
    );
    reject(
        home.school.clone(),
        |s| s.groups[0].size = 2,
        "超过班级人数",
    );
    reject(home.school, |s| s.students[0].group = None, "至少选择");
    reject(
        away.school.clone(),
        |s| s.students[0].lessons.push("L01".into()),
        "重复",
    );
    reject(
        away.school.clone(),
        |s| s.students[0].lessons.push("other".into()),
        "不存在",
    );
    reject(
        away.school,
        |s| {
            s.students
                .iter_mut()
                .for_each(|x| x.lessons.retain(|l| l != "L03"))
        },
        "没有学生选课",
    );
}

#[test]
fn large_identical_rosters_keep_every_student_and_merge_by_exact_id() {
    let mut ds = fixtures();
    for d in &mut ds {
        let student = d.school.students[0].clone();
        d.school.students = (0..10_000)
            .map(|i| Student {
                id: format!("{i:05}"),
                ..student.clone()
            })
            .collect();
        for g in &mut d.school.groups {
            g.size = 10_000;
        }
        for room in &mut d.school.rooms {
            room.capacity = 10_000;
        }
    }
    let plan = joint(&ds, None).unwrap();
    let metrics = plan.report.students.unwrap();
    assert_eq!(
        (metrics.count, metrics.cross_department, metrics.transitions),
        (10_000, 10_000, 320_000)
    );
    assert_eq!(plan.report.transitions, 320_000);
    ds[1].school.students[0].id = "0".into();
    let metrics = joint(&ds, None).unwrap().report.students.unwrap();
    assert_eq!((metrics.count, metrics.cross_department), (10_001, 9_999));
    let extra = ds[1].school.students[0].clone();
    ds[1].school.students.push(extra);
    assert!(validate_input(&ds[1].school).unwrap_err().contains("10000"));
}
