#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod storage;
use campus_scheduler::{Placement, Report, RuleResult, School};
use std::collections::BTreeMap;
use tauri::Manager;

type Assignments = BTreeMap<String, Placement>;

#[derive(serde::Serialize)]
struct Project {
    school: School,
    report: Report,
    version: Option<i64>,
    warning: Option<String>,
}

fn database(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|p| p.join("schedule.sqlite3"))
        .map_err(|e| format!("无法定位本机数据目录。{e}"))
}

impl Project {
    async fn persist(&mut self, app: &tauri::AppHandle) {
        let saved = match database(app) {
            Ok(path) => storage::save(&path, &self.school, &self.report).await,
            Err(e) => Err(e),
        };
        match saved {
            Ok(id) => self.version = Some(id),
            Err(e) => {
                self.warning = Some(format!(
                    "当前课表仅在本次会话生效，未能保存到本机。请先导出备份。{e}"
                ))
            }
        }
    }
}

#[tauri::command]
fn sample() -> School {
    campus_scheduler::sample()
}

#[tauri::command]
async fn solve(
    app: tauri::AppHandle,
    school: School,
    previous: Option<Assignments>,
    persist: Option<bool>,
) -> Result<Project, String> {
    let mut project = tauri::async_runtime::spawn_blocking(move || {
        campus_scheduler::solve_with_previous(&school, previous.as_ref()).map(|report| Project {
            school,
            report,
            version: None,
            warning: None,
        })
    })
    .await
    .map_err(|e| format!("排课任务异常结束：{e}"))??;
    if persist.unwrap_or(true) {
        project.persist(&app).await;
    }
    Ok(project)
}

#[tauri::command]
async fn inspect_rules(
    school: School,
    assignments: Assignments,
) -> Result<Vec<RuleResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        campus_scheduler::inspect_rules(&school, &assignments)
    })
    .await
    .map_err(|e| format!("检查异常结束。{e}"))?
}

#[tauri::command]
async fn list_history(app: tauri::AppHandle) -> Result<Vec<storage::Summary>, String> {
    storage::list(&database(&app)?).await
}

#[tauri::command]
async fn load_plan(app: tauri::AppHandle, id: Option<i64>) -> Result<Option<Project>, String> {
    let Some((school, assignments, version)) = storage::load(&database(&app)?, id).await? else {
        return Ok(None);
    };
    let report = campus_scheduler::review(&school, &assignments)?;
    Ok(Some(Project {
        school,
        report,
        version: Some(version),
        warning: None,
    }))
}

#[tauri::command]
async fn restore_plan(
    app: tauri::AppHandle,
    school: School,
    assignments: Assignments,
) -> Result<Project, String> {
    let report = campus_scheduler::review(&school, &assignments)?;
    let mut project = Project {
        school,
        report,
        version: None,
        warning: None,
    };
    project.persist(&app).await;
    Ok(project)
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
