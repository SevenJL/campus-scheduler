use scheduler_core::{School, solve};
use std::collections::{HashMap, HashSet};

#[test]
fn sample_is_feasible_and_metrics_match_the_expanded_calendar() {
    let s: School = serde_json::from_str(include_str!("../../../examples/school.json")).unwrap();
    let report = solve(&s).expect("示例应有可行课表");
    let assignments = &report.assignments;
    assert_eq!(assignments.len(), s.lessons.len());

    let groups: HashMap<_, _> = s.groups.iter().map(|g| (&g.name, g)).collect();
    let teachers: HashMap<_, _> = s.teachers.iter().map(|t| (&t.name, t)).collect();
    let rooms: HashMap<_, _> = s.rooms.iter().map(|r| (&r.name, r)).collect();
    let buildings: HashMap<_, _> = s
        .buildings
        .iter()
        .enumerate()
        .map(|(i, b)| (b, i))
        .collect();
    let mut occupied = HashSet::new();
    let mut agendas = HashMap::<_, Vec<_>>::new();
    for lesson in &s.lessons {
        let p = &assignments[&lesson.id];
        let room = rooms[&p.room];
        let teacher = teachers[&lesson.teacher];
        let slot = format!("{}-{}", p.day, p.period);
        assert!((1..=5).contains(&p.day) && (1..=s.periods.len()).contains(&p.period));
        assert!(lesson.allowed.is_empty() || lesson.allowed.contains(&slot));
        assert!(!teacher.blocked.contains(&slot) && !room.blocked.contains(&slot));
        if let Some(lock) = &lesson.lock {
            assert_eq!(p, lock);
        }
        assert_eq!(room.kind, lesson.kind);
        let size: u32 = lesson.groups.iter().map(|g| groups[g].size).sum();
        assert!(room.capacity >= size);

        for &week in &lesson.weeks {
            assert!(occupied.insert((week, p.day, p.period, &room.name)));
            let entry = (p.period, buildings[&room.building]);
            // None 表示教师，Some 表示学生组。两者均须按真实上课周检查转场。
            agendas
                .entry((week, p.day, &teacher.name, None))
                .or_default()
                .push(entry);
            for g in &lesson.groups {
                agendas
                    .entry((week, p.day, g, Some(groups[g].size)))
                    .or_default()
                    .push(entry);
            }
        }
    }
    let (mut transitions, mut minutes, mut tight, mut idle) = (0_u64, 0_u64, 0_u64, 0_u64);
    for ((week, day, name, size), mut agenda) in agendas {
        let limit = if size.is_some() {
            groups[name].max_daily
        } else {
            teachers[name].max_daily
        };
        assert!(
            agenda.len() <= limit,
            "第 {week} 周周 {day}，{name} 超过日上限"
        );
        agenda.sort_unstable();
        for pair in agenda.windows(2) {
            let ((first, from), (second, to)) = (pair[0], pair[1]);
            assert!(first < second, "第 {week} 周周 {day}，{name} 课时重叠");
            let gap = s.periods[second - 1].start - s.periods[first - 1].end;
            // 示例矩阵已经是楼间最短时间，独立于求解器的内部距离计算。
            let walk = s.walk[from][to];
            assert!(
                gap >= walk + s.buffer,
                "第 {week} 周周 {day}，{name} 转场来不及"
            );
            if let Some(students) = size {
                let n = u64::from(students);
                transitions += n;
                minutes += n * u64::from(walk);
                idle += n * (second - first - 1) as u64;
                if gap - walk - s.buffer < 3 {
                    tight += n;
                }
            }
        }
    }
    assert_eq!(report.transitions, transitions);
    assert_eq!(report.tight, tight);
    assert_eq!(report.idle, idle);
    assert!((report.walking - minutes as f64 / transitions as f64).abs() < 1e-9);
}

#[test]
fn only_immediately_consecutive_lessons_count_in_each_actual_week() {
    let s: School = serde_json::from_str(
        r#"{
        "title":"单双周转场", "weeks":2, "buffer":3,
        "periods":[{"start":480,"end":575},{"start":590,"end":685},{"start":840,"end":935}],
        "buildings":["A","B","C"], "walk":[[0,12,10],[12,0,6],[10,6,0]],
        "rooms":[
            {"name":"A1","building":"A","kind":"普通","capacity":20},
            {"name":"B1","building":"B","kind":"普通","capacity":20},
            {"name":"C1","building":"C","kind":"普通","capacity":20}
        ],
        "teachers":[{"name":"王老师","max_daily":3}],
        "groups":[{"name":"一班","size":7,"max_daily":3}],
        "lessons":[
            {"id":"c","course":"英语","teacher":"王老师","groups":["一班"],"kind":"普通",
             "weeks":[1,2],"lock":{"day":1,"period":3,"room":"C1"}},
            {"id":"a","course":"数学","teacher":"王老师","groups":["一班"],"kind":"普通",
             "weeks":[1,2],"lock":{"day":1,"period":1,"room":"A1"}},
            {"id":"b","course":"写作","teacher":"王老师","groups":["一班"],"kind":"普通",
             "weeks":[1],"lock":{"day":1,"period":2,"room":"B1"}}
        ],
        "weights":{"teacher":7,"travel":6,"rhythm":5}
    }"#,
    )
    .unwrap();
    let report = solve(&s).unwrap();
    // 单周 A→B→C，双周 A→C。只有单周第一段用尽了 15 分钟的课间。
    assert_eq!(report.transitions, 7 * 3);
    assert_eq!(report.tight, 7);
    assert_eq!(report.idle, 7);
    assert!((report.walking - (12.0 + 6.0 + 10.0) / 3.0).abs() < 1e-9);
}
