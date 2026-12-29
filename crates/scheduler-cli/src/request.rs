//! One request per process. No filenames or shell arguments come from the web client.
use scheduler_core::{
    Department, Placement, School, inspect_rules, review, sample, solve_with_previous,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

type Assignments = BTreeMap<String, Placement>;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Sample,
    Joint {
        departments: Vec<Department>,
        editable_department: Option<i64>,
        #[serde(default)]
        optimize: bool,
    },
    JointReview {
        departments: Vec<Department>,
    },
    Validate {
        school: School,
    },
    Solve {
        school: School,
        previous: Option<Assignments>,
    },
    Inspect {
        school: School,
        assignments: Assignments,
    },
    Review {
        school: School,
        assignments: Assignments,
    },
}

fn execute(request: Request) -> Result<Value, String> {
    let (school, report) = match request {
        Request::Joint {
            departments,
            editable_department,
            optimize,
        } => {
            if optimize {
                if editable_department.is_some() {
                    return Err("单院避让时不能重新优化全校课表".into());
                }
                return Ok(json!(scheduler_core::joint_optimize(&departments)?));
            }
            return Ok(json!(scheduler_core::joint(
                &departments,
                editable_department
            )?));
        }
        Request::JointReview { departments } => {
            return Ok(json!(scheduler_core::joint_review(&departments)?));
        }
        Request::Validate { school } => {
            scheduler_core::validate_input(&school)?;
            return Ok(json!(school));
        }
        Request::Sample => {
            let school = sample();
            let report = scheduler_core::solve(&school)?;
            (school, report)
        }
        Request::Solve { school, previous } => {
            let report = solve_with_previous(&school, previous.as_ref())?;
            (school, report)
        }
        Request::Inspect {
            school,
            assignments,
        } => {
            return Ok(json!(inspect_rules(&school, &assignments)?));
        }
        Request::Review {
            school,
            assignments,
        } => {
            let report = review(&school, &assignments)?;
            (school, report)
        }
    };
    Ok(json!({"school":school, "report":report, "version":null, "warning":null}))
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    let result = serde_json::from_reader(std::io::stdin().lock())
        .map_err(|err| format!("排课数据格式有误。{err}"))
        .and_then(execute);
    let response = match result {
        Ok(data) => json!({"data": data}),
        Err(error) => json!({"error": error}),
    };
    serde_json::to_writer(std::io::stdout().lock(), &response)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_preserves_placements_and_rejects_incomplete_snapshots() {
        let project = execute(Request::Sample).unwrap();
        let school = &project["school"];
        let assignments = &project["report"]["assignments"];
        let inspect = json!({"action":"inspect","school":school,"assignments":assignments});
        assert_eq!(
            execute(serde_json::from_value(inspect).unwrap()).unwrap(),
            project["report"]["rule_results"]
        );
        let mut check = json!({"action":"review","school":school,"assignments":assignments});
        let reviewed = execute(serde_json::from_value(check.clone()).unwrap()).unwrap();
        assert_eq!(reviewed["report"]["assignments"], *assignments);
        check["assignments"] = json!({});
        assert!(execute(serde_json::from_value(check).unwrap()).is_err());
    }
}
