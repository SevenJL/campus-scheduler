use scheduler_core::{
    Department, Group, Lesson, Period, Placement, Room, School, Teacher, Weights, joint,
    joint_review,
};
use std::collections::BTreeMap;

// Each pair shares one teacher with a Monday double booking. No locks, five
// classes per department, 25 lessons each. At least 20 of 1,000 must move.
fn department(id: i64) -> Department {
    let mut school = School {
        title: format!("示例学院 {id}"),
        weeks: 16,
        buffer: 3,
        periods: vec![
            Period {
                start: 480,
                end: 570,
            },
            Period {
                start: 590,
                end: 680,
            },
        ],
        buildings: vec!["主楼".into()],
        walk: vec![vec![0]],
        rooms: vec![],
        teachers: vec![],
        groups: vec![],
        students: vec![],
        lessons: vec![],
        weights: Weights {
            teacher: 7,
            travel: 6,
            rhythm: 5,
        },
        rules: vec![],
        intensity: BTreeMap::new(),
    };
    let mut assignments = BTreeMap::new();
    for group in 1..=5 {
        let name = format!("第{group}班");
        let teacher = if group == 1 {
            format!("共享教师{}", (id - 1) / 2)
        } else {
            format!("教师{id}-{group}")
        };
        let room = format!("主楼{id}-{group}");
        school.rooms.push(Room {
            name: room.clone(),
            building: "主楼".into(),
            capacity: 45,
            kind: "普通".into(),
            blocked: vec![],
        });
        school.teachers.push(Teacher {
            name: teacher.clone(),
            max_daily: 2,
            leave: vec![],
            blocked: vec![],
            prefer: vec![],
            avoid: vec![],
        });
        school.groups.push(Group {
            name: name.clone(),
            size: 40,
            max_daily: 1,
        });
        for day in 1..=5 {
            let key = format!("L{group}-{day}");
            school.lessons.push(Lesson {
                id: key.clone(),
                series_id: None,
                course: format!("课程{day}"),
                teacher: teacher.clone(),
                groups: vec![name.clone()],
                kind: "普通".into(),
                weeks: (1..=16).collect(),
                allowed: vec![format!("{day}-1"), format!("{day}-2")],
                lock: None,
            });
            let period = if group == 1 && day > 1 {
                (id % 2) as usize + 1
            } else {
                1
            };
            assignments.insert(
                key,
                Placement {
                    day,
                    period,
                    room: room.clone(),
                },
            );
        }
    }
    Department {
        id,
        name: school.title.clone(),
        school,
        assignments,
    }
}

#[test]
fn repair_twenty_shared_teacher_collisions_across_forty_departments() {
    let mut all: Vec<_> = (1..=40).map(department).collect();
    assert!(joint_review(&all).unwrap_err().contains("共享教师"));
    let result = joint(&all, None).unwrap();
    assert_eq!(result.report.assignments.len(), 1000);
    assert_eq!(result.shared_teachers.len(), 20);
    let mut changed = 0;
    for local in result.departments {
        let dept = &mut all[(local.id - 1) as usize];
        for (key, slot) in &local.report.assignments {
            if dept.assignments[key] != *slot {
                assert_eq!(key, "L1-1");
                changed += 1;
            }
        }
        dept.assignments = local.report.assignments;
    }
    assert_eq!(changed, 20);
    assert_eq!(
        joint_review(&all).unwrap().report.assignments,
        result.report.assignments
    );
}
