#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use scheduler_core::{RuleResult, School};
use scheduler_storage::{Assignments, LocalScheduler, Project, Summary};
use tauri::Manager;

fn scheduler(app: &tauri::AppHandle) -> LocalScheduler {
    let location = app
        .path()
        .app_local_data_dir()
        .map(|dir| dir.join("schedule.sqlite3"))
        .map_err(|e| format!("无法定位本机数据目录。{e}"));
    LocalScheduler::from_location(location)
}

#[tauri::command]
fn sample() -> School {
    scheduler_core::sample()
}

#[tauri::command]
async fn solve(
    app: tauri::AppHandle,
    school: School,
    previous: Option<Assignments>,
    persist: Option<bool>,
) -> Result<Project, String> {
    scheduler(&app).solve(school, previous, persist).await
}

#[tauri::command]
async fn inspect_rules(
    school: School,
    assignments: Assignments,
) -> Result<Vec<RuleResult>, String> {
    scheduler_storage::inspect_rules(school, assignments).await
}

#[tauri::command]
async fn list_history(app: tauri::AppHandle) -> Result<Vec<Summary>, String> {
    scheduler(&app).list_history().await
}

#[tauri::command]
async fn load_plan(app: tauri::AppHandle, id: Option<i64>) -> Result<Option<Project>, String> {
    scheduler(&app).load_plan(id).await
}

#[tauri::command]
async fn restore_plan(
    app: tauri::AppHandle,
    school: School,
    assignments: Assignments,
) -> Result<Project, String> {
    scheduler(&app).restore_plan(school, assignments).await
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            sample,
            solve,
            inspect_rules,
            list_history,
            load_plan,
            restore_plan
        ])
        .run(tauri::generate_context!())
        .expect("无法启动知序排课");
}
