use crate::rules::{Rule, RuleResult, default_rules};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct School {
    pub title: String,
    pub weeks: usize,
    pub buffer: u32,
    pub periods: Vec<Period>,
    pub buildings: Vec<String>,
    pub walk: Vec<Vec<u32>>,
    pub rooms: Vec<Room>,
    pub teachers: Vec<Teacher>,
    pub groups: Vec<Group>,
    pub lessons: Vec<Lesson>,
    pub weights: Weights,
    // Missing (v0.1) means apply the original objectives. [] explicitly opts out.
    #[serde(default = "default_rules")]
    pub rules: Vec<Rule>,
    #[serde(default)]
    pub intensity: std::collections::BTreeMap<String, u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Period {
    pub start: u32, // minutes since midnight
    pub end: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Room {
    pub name: String,
    pub building: String,
    pub capacity: u32,
    pub kind: String,
    #[serde(default)]
    pub blocked: Vec<String>, // 1-2 = Monday, second block
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Teacher {
    pub name: String,
    #[serde(default)]
    pub blocked: Vec<String>,
    #[serde(default)]
    pub prefer: Vec<String>,
    #[serde(default)]
    pub avoid: Vec<String>,
    pub max_daily: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Group {
    pub name: String,
    pub size: u32,
    pub max_daily: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Lesson {
    pub id: String,
    pub course: String,
    pub teacher: String,
    pub groups: Vec<String>,
    pub kind: String,
    pub weeks: Vec<usize>, // 1-based, all selected weeks share one placement
    #[serde(default)]
    pub allowed: Vec<String>, // [] = all weekdays and periods
    #[serde(default)]
    pub lock: Option<Placement>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Placement {
    pub day: usize,    // 1 = Monday ... 5 = Friday
    pub period: usize, // 1-based
    pub room: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Weights {
    pub teacher: u32, // 0..=10
    pub travel: u32,
    pub rhythm: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Report {
    pub assignments: std::collections::BTreeMap<String, Placement>, // lesson.id -> placement
    pub satisfaction: Option<f64>, // 0..100 %, mean of teachers with preferences
    pub worst: Option<f64>,        // 0..100 %
    pub walking: f64,              // mean walk minutes per student transition (0 if none)
    pub transitions: u64,          // person-transitions
    pub tight: u64,                // person-transitions with <3 minutes spare after buffer
    pub idle: u64,                 // idle blocks, student-weighted
    pub notes: Vec<String>,        // actionable Chinese-language review items
    #[serde(default)]
    pub rule_results: Vec<RuleResult>,
    pub evaluations: usize,
    pub elapsed_ms: u64,
}
