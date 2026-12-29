use crate::{School, Weights};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuleKind {
    StudentDaily,
    TeacherDaily,
    StudentConsecutive,
    TeacherConsecutive,
    CourseSpacing,
    DailyIntensity,
    StudentMargin,
    TeacherMargin,
    TeacherDays,
    StudentIdle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Soft,
    Hard,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub id: String,
    pub kind: RuleKind,
    pub level: Level,
    pub enabled: bool,
    pub limit: u32,
    pub weight: u32,
    #[serde(default)]
    pub targets: Vec<String>,
    #[serde(default)]
    pub courses: Vec<String>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct RuleResult {
    pub id: String,
    pub violations: u64,
    pub affected: u64,
    pub penalty: f64,
    pub examples: Vec<String>,
}

use RuleKind::*;

pub fn default_rules() -> Vec<Rule> {
    [
        ("student-load", StudentDaily, 2, 5, true),
        ("spacing", CourseSpacing, 1, 6, true),
        ("transfer", StudentMargin, 3, 4, true),
        ("free-periods", StudentIdle, 0, 5, true),
        ("faculty-rest", TeacherConsecutive, 2, 5, false),
        ("faculty-days", TeacherDays, 3, 5, false),
        ("study-load", DailyIntensity, 10, 5, false),
    ]
    .into_iter()
    .map(|(id, kind, limit, weight, enabled)| Rule {
        id: id.into(),
        kind,
        enabled,
        level: Level::Soft,
        limit,
        weight,
        targets: vec![],
        courses: vec![],
    })
    .collect()
}

impl RuleKind {
    pub fn minimum(self) -> bool {
        matches!(self, CourseSpacing | StudentMargin | TeacherMargin)
    }
    pub fn title(self) -> &'static str {
        match self {
            StudentDaily => "班级每日大节上限",
            TeacherDaily => "教师每日大节上限",
            StudentConsecutive => "班级连堂上限",
            TeacherConsecutive => "教师连堂上限",
            CourseSpacing => "同课最小间隔天数",
            DailyIntensity => "班级每日课程强度上限",
            StudentMargin => "学生最少转场余量（分钟）",
            TeacherMargin => "教师最少转场余量（分钟）",
            TeacherDays => "教师每周授课天数上限",
            StudentIdle => "班级每日空档大节上限",
        }
    }

    pub fn teacher(self) -> bool {
        matches!(
            self,
            TeacherDaily | TeacherConsecutive | TeacherMargin | TeacherDays
        )
    }

    fn range(self) -> (u32, u32) {
        match self {
            StudentDaily | TeacherDaily | StudentConsecutive | TeacherConsecutive => (1, 10),
            CourseSpacing => (1, 4),
            DailyIntensity => (1, 50),
            StudentMargin | TeacherMargin => (1, 60),
            TeacherDays => (1, 5),
            StudentIdle => (0, 9),
        }
    }

    // Units are scaled separately: a minute of walking is cheaper than
    // losing a whole period. The three top-level weights still gate each goal.
    pub fn scale(self, weights: &Weights) -> f64 {
        let group = match self {
            StudentMargin => weights.travel,
            kind if kind.teacher() => weights.teacher,
            _ => weights.rhythm,
        };
        let unit = match self {
            StudentDaily | TeacherDaily | StudentMargin | TeacherMargin => 0.1,
            DailyIntensity => 0.05,
            CourseSpacing => 0.5,
            _ => 0.2,
        };
        f64::from(group) * unit
    }
}

// Compile scopes once. Resource keys follow Calendar's teacher/group numbering.
pub struct RuleBook {
    pub by_person: Vec<Vec<usize>>,
    pub hard: Vec<Vec<usize>>,
    pub intensity: Vec<u32>,
    pub teacher_load: u64,
}

impl RuleBook {
    pub fn compile(s: &School) -> Result<Self, String> {
        let mut ids = HashSet::new();
        let teachers: HashMap<_, _> = s
            .teachers
            .iter()
            .enumerate()
            .map(|(i, t)| (&t.name, i))
            .collect();
        let groups: HashMap<_, _> = s
            .groups
            .iter()
            .enumerate()
            .map(|(i, g)| (&g.name, s.teachers.len() + i))
            .collect();
        let courses: HashSet<_> = s.lessons.iter().map(|l| &l.course).collect();
        for (course, value) in &s.intensity {
            if course.trim().is_empty() || !(1..=5).contains(value) {
                return Err(format!("《{course}》的课程强度应为 1 至 5"));
            }
        }
        let mut by_person = vec![vec![]; s.teachers.len() + s.groups.len()];
        let mut hard = by_person.clone();
        for (index, rule) in s.rules.iter().enumerate() {
            let id = &rule.id;
            if id.trim().is_empty() || !ids.insert(id) {
                return Err(format!("规则编号为空或重复「{id}」"));
            }
            let (low, high) = rule.kind.range();
            if !(low..=high).contains(&rule.limit) || !(1..=10).contains(&rule.weight) {
                return Err(format!(
                    "规则 {id}「{}」的阈值须为 {low} 至 {high}，权重须为 1 至 10",
                    rule.kind.title()
                ));
            }
            if rule.kind != CourseSpacing && !rule.courses.is_empty() {
                return Err(format!("规则 {id} 仅同课间隔可指定课程"));
            }
            for c in &rule.courses {
                if !courses.contains(c) {
                    return Err(format!("规则 {id} 指定了未知课程《{c}》"));
                }
            }
            let scope = if rule.kind.teacher() {
                &teachers
            } else {
                &groups
            };
            let mut attach = |p: usize| {
                if rule.enabled && by_person[p].last() != Some(&index) {
                    by_person[p].push(index);
                    if rule.level == Level::Hard {
                        hard[p].push(index);
                    }
                }
            };
            if rule.targets.is_empty() {
                for &p in scope.values() {
                    attach(p);
                }
            } else {
                for target in &rule.targets {
                    let &p = scope.get(target).ok_or_else(|| {
                        format!("规则 {id} 的适用对象「{target}」不存在，请检查教师或班级名称")
                    })?;
                    attach(p);
                }
            }
        }
        Ok(Self {
            by_person,
            hard,
            intensity: s
                .lessons
                .iter()
                .map(|l| u32::from(*s.intensity.get(&l.course).unwrap_or(&3)))
                .collect(),
            teacher_load: s.lessons.iter().map(|l| l.weeks.len() as u64).sum(),
        })
    }
}
