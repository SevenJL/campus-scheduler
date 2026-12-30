use scheduler_core::{Department, Student, joint, joint_optimize, joint_review};
use serde_json::json;

fn course(id: i64, count: u32, weeks: usize) -> Department {
    let room = format!("R{id}");
    let teacher = format!("T{id}");
    serde_json::from_value(json!({
        "id":id, "name":format!("学院{id}"),
        "school":{
            "title":"秋季", "weeks":8, "buffer":3,
            "periods":[{"start":480,"end":570},{"start":590,"end":680}],
            "buildings":["主楼"], "walk":[[0]],
            "rooms":[{"name":room,"building":"主楼","kind":"普通","capacity":count}],
            "teachers":[{"name":teacher,"max_daily":2,"prefer":[format!("1-{id}")]}],
            "groups":[{"name":"本班","size":count,"max_daily":2}],
            "students":[{"id":"001","group":"本班"}],
            "lessons":[{"id":"A","course":"数学","teacher":teacher,"groups":["本班"],
                      "kind":"普通","weeks":(1..=weeks).collect::<Vec<_>>(),"allowed":["1-1","1-2"]}],
            "weights":{"teacher":9,"travel":6,"rhythm":5}, "rules":[]
        },
        "assignments":{"A":{"day":1,"period":1,"room":room}}
    })).unwrap()
}

#[test]
fn repair_prefers_fewer_affected_student_sessions_and_quality_can_choose_otherwise() {
    // Moving department 1 disrupts 5 sessions. Moving 2 disrupts 16, though
    // it would put both teachers in their preferred teaching periods.
    let mut depts = [course(1, 5, 1), course(2, 2, 8)];
    assert!(joint_review(&depts).is_err());
    let stable = joint(&depts, None).unwrap();
    assert_eq!(stable.departments[0].report.assignments["A"].period, 2);
    assert_eq!(stable.departments[1].report.assignments["A"].period, 1);
    let quality = joint_optimize(&depts).unwrap();
    assert_eq!(quality.report.satisfaction, Some(100.0));
    assert_eq!(quality.departments[0].report.assignments["A"].period, 1);
    assert_eq!(quality.departments[1].report.assignments["A"].period, 2);
    depts[0].school.lessons[0].lock = Some(depts[0].assignments["A"].clone());
    let locked = joint(&depts, None).unwrap();
    assert_eq!(locked.departments[0].report.assignments["A"].period, 1);
    assert_eq!(locked.departments[1].report.assignments["A"].period, 2);
}

#[test]
fn extra_elective_seat_can_be_filled_by_changing_only_the_room() {
    let mut depts = [course(1, 20, 8), course(2, 30, 8)];
    let away = &mut depts[1];
    away.school.students[0].id = "002".into();
    away.school.students.push(Student {
        id: "003".into(),
        group: None,
        lessons: vec!["A".into()],
    });
    let mut bigger = away.school.rooms[0].clone();
    bigger.capacity += 1;
    bigger.name = "大教室".into();
    away.school.rooms.push(bigger);
    assert!(joint_review(&depts).is_err());
    let stable = joint(&depts, None).unwrap();
    let revised = &stable.departments[1].report.assignments["A"];
    assert_eq!(revised.room, "大教室");
    assert_eq!(revised.period, 1);
    let quality = joint_optimize(&depts).unwrap();
    assert_eq!(quality.departments[1].report.assignments["A"].period, 2);
    depts[1].assignments = stable.departments[1].report.assignments.clone();
    joint_review(&depts).unwrap();
}
