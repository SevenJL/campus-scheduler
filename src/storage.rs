//! Keep validated inputs and their exact assignments together. The caller
//! checks the assignments and recomputes scores when restoring a snapshot.
use campus_scheduler::{Placement, Report, School};
use serde::Serialize;
use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions};
use std::{
    collections::BTreeMap,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const KEEP: i64 = 30;

#[derive(Serialize)]
pub struct Summary {
    pub id: i64,
    pub title: String,
    pub saved_at: i64,
    pub lessons: usize,
    pub rules: usize,
}

fn db_error(e: sqlx::Error) -> String {
    format!("无法访问本地课表历史，请检查目录权限和可用空间。{e}")
}

async fn open(path: &Path) -> Result<SqliteConnection, String> {
    if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
        std::fs::create_dir_all(dir).map_err(|e| format!("无法创建本地课表目录。{e}"))?;
    }
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .busy_timeout(Duration::from_secs(5));
    let mut db = SqliteConnection::connect_with(&options)
        .await
        .map_err(db_error)?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            saved_at INTEGER NOT NULL,
            lessons INTEGER NOT NULL CHECK (lessons >= 0),
            rules INTEGER NOT NULL CHECK (rules >= 0),
            payload TEXT NOT NULL
        )",
    )
    .execute(&mut db)
    .await
    .map_err(db_error)?;
    Ok(db)
}

pub async fn save(path: &Path, school: &School, report: &Report) -> Result<i64, String> {
    let mut data = serde_json::to_value((school, &report.assignments))
        .map_err(|e| format!("无法序列化课表。{e}"))?;
    data.sort_all_objects();
    let payload = data.to_string();
    let mut db = open(path).await?;
    // Serialize writers before looking at the latest version. Restoring an
    // older snapshot after an intervening change must create a new version.
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await.map_err(db_error)?;
    let latest: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM snapshots WHERE id = (SELECT MAX(id) FROM snapshots) AND payload = ?",
    )
    .bind(&payload)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_error)?;
    let id = if let Some(id) = latest {
        id
    } else {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "无法保存，请检查系统时间")?
            .as_millis() as i64;
        let result = sqlx::query(
            "INSERT INTO snapshots (title, saved_at, lessons, rules, payload) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&school.title)
        .bind(now)
        .bind(school.lessons.len() as i64)
        .bind(school.rules.len() as i64)
        .bind(&payload)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        sqlx::query(
            "DELETE FROM snapshots WHERE id NOT IN (SELECT id FROM snapshots ORDER BY id DESC LIMIT ?)",
        )
        .bind(KEEP)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        result.last_insert_rowid()
    };
    tx.commit().await.map_err(db_error)?;
    db.close().await.map_err(db_error)?;
    Ok(id)
}

pub async fn list(path: &Path) -> Result<Vec<Summary>, String> {
    let mut db = open(path).await?;
    let rows = sqlx::query_as::<_, (i64, String, i64, i64, i64)>(
        "SELECT id, title, saved_at, lessons, rules FROM snapshots ORDER BY id DESC LIMIT ?",
    )
    .bind(KEEP)
    .fetch_all(&mut db)
    .await
    .map_err(db_error)?;
    db.close().await.map_err(db_error)?;
    Ok(rows
        .into_iter()
        .map(|(id, title, saved_at, lessons, rules)| Summary {
            id,
            title,
            saved_at,
            lessons: lessons as usize,
            rules: rules as usize,
        })
        .collect())
}

pub async fn load(
    path: &Path,
    id: Option<i64>,
) -> Result<Option<(School, BTreeMap<String, Placement>, i64)>, String> {
    let mut db = open(path).await?;
    let row: Option<(i64, String)> = sqlx::query_as(
        "SELECT id, payload FROM snapshots WHERE id = COALESCE(?, (SELECT MAX(id) FROM snapshots))",
    )
    .bind(id)
    .fetch_optional(&mut db)
    .await
    .map_err(db_error)?;
    db.close().await.map_err(db_error)?;
    row.map(|(version, payload)| {
        serde_json::from_str(&payload)
            .map(|(school, assignments)| (school, assignments, version))
            .map_err(|e| format!("课表版本 {version} 无法解析，请尝试其他版本。{e}"))
    })
    .transpose()
}

#[cfg(test)]
mod tests {
    use super::*;
    use campus_scheduler::{sample, solve};

    #[test]
    fn snapshots_round_trip_deduplicate_and_retain_the_latest_thirty() {
        tauri::async_runtime::block_on(async {
            let dir = std::env::temp_dir().join(format!("知序排课-{:016x}", rand::random::<u64>()));
            let path = dir.join("history.db");
            assert!(list(&path).await.unwrap().is_empty());
            assert!(load(&path, None).await.unwrap().is_none());
            let mut school = sample();
            let mut report = solve(&school).unwrap();
            let first = save(&path, &school, &report).await.unwrap();
            report.elapsed_ms += 1;
            assert_eq!(first, save(&path, &school, &report).await.unwrap());
            let title = school.title.clone();
            school.title = "第二学期 ' 课表".into();
            let second = save(&path, &school, &report).await.unwrap();
            let (loaded, placements, latest) = load(&path, None).await.unwrap().unwrap();
            assert_eq!(latest, second);
            assert_eq!(loaded.title, school.title);
            assert_eq!(placements, report.assignments);
            let versions = list(&path).await.unwrap();
            assert_eq!(versions.len(), 2);
            assert_eq!(versions[0].id, second);
            assert_eq!(versions[0].lessons, school.lessons.len());
            assert_eq!(versions[0].rules, school.rules.len());
            let old = load(&path, Some(first)).await.unwrap().unwrap().0;
            assert_eq!(old.title, title);
            assert!(save(&path, &old, &report).await.unwrap() > second);
            for i in 0..KEEP {
                school.title = format!("测试学期 {i}");
                save(&path, &school, &report).await.unwrap();
            }
            let versions = list(&path).await.unwrap();
            assert_eq!(versions.len(), KEEP as usize);
            assert_eq!(versions[0].title, school.title);
            assert_eq!(versions.last().unwrap().title, "测试学期 0");
            assert!(load(&path, Some(first)).await.unwrap().is_none());
            std::fs::remove_file(path).unwrap();
            std::fs::remove_dir(dir).unwrap();
        });
    }
}
