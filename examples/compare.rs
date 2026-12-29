//! Reproduce the trade-offs in the design note on the bundled school.
use campus_scheduler::{Weights, sample, solve};

fn main() -> Result<(), String> {
    let mut school = sample();
    println!("方案,教师权重,步行权重,节奏权重,均分%,最低分%,步行分钟,转场人次,紧张人次,空档人节");
    for (label, teacher, travel, rhythm) in [
        ("初始可行解", 0, 0, 0),
        ("教师优先", 10, 2, 2),
        ("少走路优先", 2, 10, 2),
        ("均衡", 7, 6, 5),
    ] {
        school.weights = Weights {
            teacher,
            travel,
            rhythm,
        };
        let r = solve(&school)?;
        println!(
            "{label},{teacher},{travel},{rhythm},{:.2},{:.2},{:.2},{},{},{}",
            r.satisfaction.unwrap(),
            r.worst.unwrap(),
            r.walking,
            r.transitions,
            r.tight,
            r.idle
        );
    }
    Ok(())
}
