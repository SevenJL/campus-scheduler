use campus_scheduler::{School, sample, solve};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let school: School = match std::env::args_os().nth(1) {
        Some(path) => serde_json::from_slice(&std::fs::read(path)?)?,
        None => sample(),
    };
    println!("{}", serde_json::to_string_pretty(&solve(&school)?)?);
    Ok(())
}
