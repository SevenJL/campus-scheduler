//! Single-request bridge for browser integration tests. It never consults
//! the OS app data directory. The test runner must supply a database path.
use scheduler_core::School;
use scheduler_storage::{Assignments, LocalScheduler};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::PathBuf;

#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Request {
    Sample,
    Solve {
        args: SolveArgs,
    },
    InspectRules {
        args: PlanArgs,
    },
    ListHistory,
    LoadPlan {
        #[serde(default)]
        args: LoadArgs,
    },
    RestorePlan {
        args: PlanArgs,
    },
}

#[derive(Deserialize)]
struct SolveArgs {
    school: School,
    previous: Option<Assignments>,
    persist: Option<bool>,
}

#[derive(Deserialize)]
struct PlanArgs {
    school: School,
    assignments: Assignments,
}

#[derive(Default, Deserialize)]
struct LoadArgs {
    id: Option<i64>,
}

async fn run() -> Result<Value, String> {
    let paths: Vec<_> = std::env::args_os().skip(1).collect();
    let [path] = paths.as_slice() else {
        return Err("Usage: ipc_test <test.sqlite3>".into());
    };
    let path = PathBuf::from(path);
    if path.file_name().is_none() || path.is_dir() {
        return Err("Expected a test database file path".into());
    }
    let db = LocalScheduler::from_location(Ok(path));
    let input: Request =
        serde_json::from_reader(std::io::stdin().lock()).map_err(|e| e.to_string())?;
    Ok(match input {
        Request::Sample => json!(scheduler_core::sample()),
        Request::Solve { args } => json!(db.solve(args.school, args.previous, args.persist).await?),
        Request::InspectRules { args } => {
            json!(scheduler_storage::inspect_rules(args.school, args.assignments).await?)
        }
        Request::ListHistory => json!(db.list_history().await?),
        Request::LoadPlan { args } => json!(db.load_plan(args.id).await?),
        Request::RestorePlan { args } => {
            json!(db.restore_plan(args.school, args.assignments).await?)
        }
    })
}

fn main() -> std::io::Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let response = match runtime.block_on(run()) {
        Ok(data) => json!({"data": data}),
        Err(error) => json!({"error": error}),
    };
    println!("{response}");
    Ok(())
}
