use crate::Summary;
use scheduler_core::{Placement, Report, RuleResult, School};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

pub type Assignments = BTreeMap<String, Placement>;

#[derive(Serialize)]
pub struct Project {
    pub school: School,
    pub report: Report,
    pub version: Option<i64>,
    pub warning: Option<String>,
}

/// The host chooses the SQLite file. If the OS cannot provide a local data
/// directory, unsaved solves still work and the user receives a warning.
pub struct LocalScheduler {
    location: Result<PathBuf, String>,
}

impl LocalScheduler {
    pub fn from_location(location: Result<PathBuf, String>) -> Self {
        Self { location }
    }

    fn path(&self) -> Result<&Path, String> {
        self.location.as_deref().map_err(Clone::clone)
    }

    async fn persist(&self, project: &mut Project) {
        let saved = match self.path() {
            Ok(path) => crate::save(path, &project.school, &project.report).await,
            Err(e) => Err(e),
        };
        match saved {
            Ok(id) => project.version = Some(id),
            Err(e) => {
                project.warning = Some(format!(
                    "当前课表仅在本次会话生效，未能保存到本机。请先导出备份。{e}"
                ))
            }
        }
    }

    pub async fn solve(
        &self,
        school: School,
        previous: Option<Assignments>,
        persist: Option<bool>,
    ) -> Result<Project, String> {
        let mut project = tokio::task::spawn_blocking(move || {
            scheduler_core::solve_with_previous(&school, previous.as_ref()).map(|report| Project {
                school,
                report,
                version: None,
                warning: None,
            })
        })
        .await
        .map_err(|e| format!("排课任务异常结束：{e}"))??;
        if persist.unwrap_or(true) {
            self.persist(&mut project).await;
        }
        Ok(project)
    }

    pub async fn list_history(&self) -> Result<Vec<Summary>, String> {
        crate::list(self.path()?).await
    }

    pub async fn load_plan(&self, id: Option<i64>) -> Result<Option<Project>, String> {
        let Some((school, assignments, version)) = crate::load(self.path()?, id).await? else {
            return Ok(None);
        };
        checked_project(school, assignments, Some(version))
            .await
            .map(Some)
    }

    pub async fn restore_plan(
        &self,
        school: School,
        assignments: Assignments,
    ) -> Result<Project, String> {
        let mut project = checked_project(school, assignments, None).await?;
        self.persist(&mut project).await;
        Ok(project)
    }
}

async fn checked_project(
    school: School,
    assignments: Assignments,
    version: Option<i64>,
) -> Result<Project, String> {
    tokio::task::spawn_blocking(move || {
        let report = scheduler_core::review(&school, &assignments)?;
        Ok(Project {
            school,
            report,
            version,
            warning: None,
        })
    })
    .await
    .map_err(|e| format!("课表复核异常结束。{e}"))?
}

pub async fn inspect_rules(
    school: School,
    assignments: Assignments,
) -> Result<Vec<RuleResult>, String> {
    tokio::task::spawn_blocking(move || scheduler_core::inspect_rules(&school, &assignments))
        .await
        .map_err(|e| format!("检查异常结束。{e}"))?
}
