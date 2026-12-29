mod request;
use scheduler_core::{Department, School, joint, sample, solve};
use std::{ffi::OsString, fs};

fn joint_files(paths: impl Iterator<Item = OsString>) -> Result<(), Box<dyn std::error::Error>> {
    let mut departments = Vec::new();
    for (index, path) in paths.enumerate() {
        let bytes =
            fs::read(&path).map_err(|e| format!("无法读取 {}。{e}", path.to_string_lossy()))?;
        let school: School = serde_json::from_slice(&bytes)
            .map_err(|e| format!("{} 格式有误。{e}", path.to_string_lossy()))?;
        departments.push(Department {
            id: index as i64 + 1,
            name: school.title.clone(),
            school,
            assignments: Default::default(),
        });
    }
    if departments.len() < 2 {
        return Err("用法：plan --joint 学院一.json 学院二.json [其他学院.json ...]".into());
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&joint(&departments, None)?)?
    );
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let school: School = match args.next() {
        Some(mode) if mode == "--request" => return request::run(),
        Some(mode) if mode == "--joint" => return joint_files(args),
        Some(path) => serde_json::from_slice(&fs::read(path)?)?,
        None => sample(),
    };
    println!("{}", serde_json::to_string_pretty(&solve(&school)?)?);
    Ok(())
}
