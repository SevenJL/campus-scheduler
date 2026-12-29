# Campus Scheduler · 知序排课

[中文](README.md) · [User guide (Chinese)](docs/guide.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [License](LICENSE)

Campus Scheduler builds weekly university timetables around instructor availability, room requirements and the time people need to walk between buildings. Use the Rust command-line solver to process JSON, or use the Tauri desktop app to preview rules, lock classes and compare schedules. The desktop interface and diagnostic messages are in Simplified Chinese.

![Weekly timetable with walking times, instructor preference scores and optimization controls](docs/images/overview.png)

## Try the solver

Install a current stable Rust toolchain with Cargo. Run these commands from the repository root to solve the [sample semester](examples/school.json), compare four sets of weights and run the core tests. These commands skip the desktop dependencies.

```sh
cargo run --locked --no-default-features --bin plan -- examples/school.json
cargo run --locked --no-default-features --example compare
cargo test --locked --no-default-features
```

Replace `examples/school.json` with your own file. The first command prints a JSON report with assignments keyed by lesson ID, instructor preference scores, student walking times and rule violations. The [Rust data model](src/model.rs) defines the input and output fields.

## Run the Windows app

Use the Rust MSVC toolchain, Visual Studio C++ Build Tools with the Windows SDK, and the WebView2 runtime. The app bundles its HTML, CSS and JavaScript directly.

```powershell
cargo run --release --locked
```

On first launch, the app schedules the sample semester. Open **约束中心** (Rules), edit a rule and choose **检查当前课表** (Check current timetable) to see which classes it affects. **应用并排课** (Apply and schedule) runs the solver. If the new rules conflict, the app keeps the previous timetable and your draft.

## How scheduling works

- **Feasibility.** The solver filters time and room choices, then schedules the most constrained lessons first using forward checking and backtracking. It checks overlapping teaching weeks, room capacity and type, availability, daily limits, locked placements and travel time for both instructors and student groups.
- **Optimization.** Simulated annealing moves or swaps lessons. The score considers both average and worst instructor preference loss, student walking time weighted by group size, and penalties for soft rules. The solver rechecks all hard constraints before returning a timetable.
- **Rules.** Ten [rule types](src/rules.rs) cover daily and consecutive teaching loads, travel margins, course spacing, study intensity, idle periods and weekly teaching days. Omit `rules` to use the defaults. Set `"rules": []` to disable optional rules while retaining the base checks.

The model supports Monday through Friday, up to 32 teaching weeks, 10 fixed periods per day, 200 lesson records and 128 optional rules. Each lesson keeps one weekday, period and room across its listed weeks. A course meeting twice a week needs two records. Search has time and node limits. A timeout leaves feasibility unresolved, and a feasible solution may still have room for improvement.

## Local data and backups

The desktop app keeps the latest 30 snapshots across semesters in an **unencrypted** SQLite database at `%LOCALAPPDATA%\local.zhixu.timetable\schedule.sqlite3`. It reopens the last saved schedule on startup. Close the app before copying the database for a full backup.

JSON exports preserve inputs, preferences, rules and locks. Importing them reschedules unlocked lessons. Export CSV to keep a readable copy of the exact timetable. Use synthetic or anonymized data in public issues and pull requests.
