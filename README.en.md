# Campus Scheduler · 知序排课

[中文](README.md) · [User guide](docs/guide.md) · [Server setup](docs/server.md) · [Excel workbook](docs/workbook.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [License](LICENSE)

Campus Scheduler builds weekly university timetables around instructor availability, room requirements and the time people need to walk between buildings. You can run the Rust solver from the command line, work offline in the Windows app or share department timetables through a Go server. The interface, diagnostic messages and linked guides are in Simplified Chinese.

**[Download v0.10.0](https://github.com/SevenJL/campus-scheduler/releases/tag/v0.10.0)**. On Windows x64, download `campus-scheduler-v0.10.0-windows-x64.zip`, verify its SHA-256 checksum and extract the archive. Open `campus-scheduler.exe` for offline use. WebView2 is required. The binaries are unsigned. See the [Windows package guide](docs/windows.md) for the included server and CLI.

**v0.10.0** adds [department reviews, term calendars, holiday makeups and teaching workload](docs/term.md) to the online workspace. Each participating department with a reviewer signs off before school staff approve a change. Holiday lessons move together to available weekends. Staff can verify substitute hours, record amounts and reverse entries. The ledger does not issue payments. For upgrades, [back up PostgreSQL and stop all older server instances](docs/server.md) before starting the new service.

![Weekly timetable with walking times, instructor preference scores and optimization controls](docs/images/overview.png)

## Try the solver

Install a current stable Rust toolchain with Cargo. Run these commands from the repository root to solve the [sample semester](examples/school.json), compare four sets of weights and run the core tests. These commands skip the desktop dependencies.

```sh
cargo run --locked -p scheduler-cli --bin plan -- examples/school.json
cargo run --locked -p scheduler-core --example compare
cargo test --locked -p scheduler-core
```

Replace `examples/school.json` with your own file. The first command prints a JSON report with assignments keyed by lesson ID, instructor preference scores, student walking times and rule violations. The [Rust data model](crates/scheduler-core/src/model.rs) defines the input and output fields.

## Run the Windows app

To build from source, install stable Rust with the MSVC toolchain, Visual Studio C++ Build Tools with the Windows SDK, the WebView2 runtime, Node.js 22.13 or later, and pnpm 11.10.0. Run these commands from the root of the repository.

```powershell
pnpm install --frozen-lockfile
pnpm build:desktop
.\target\release\campus-scheduler.exe
```

For development, run `pnpm dev` to launch Tauri with Vite hot reload. The `pnpm build` command only builds frontend assets. The desktop build embeds those assets and needs no running web server.

On first launch, the app schedules the sample semester. Open **约束中心** (Rules), edit a rule and choose **检查当前课表** (Check current timetable) to see which classes it affects. **应用并排课** (Apply and schedule) runs the solver. If the new rules conflict, the app keeps the previous timetable and your draft.

Open **基础数据** (School data) to search, add, edit or remove student groups, instructors, rooms and lesson records. You can stage several changes before running the solver. Renaming a group, instructor or room updates related lessons, rules and locks.

## Share department timetables

Follow the [server setup guide](docs/server.md) to configure Go 1.26, Gin, PostgreSQL 16 and the Rust solver. In a browser, open the deployed site so the UI and API share an origin. The Windows app starts offline. Its **联网** (Connect) button uses only the [local server](http://127.0.0.1:8790).

- Administrators create schools, departments and accounts. Editors manage timetables for all departments in their assigned school. School viewers can inspect all department rosters and export saved timetables as CSV. Department reviewers and department viewers are limited to their own department. Use [personal accounts](docs/portal.md) for instructors and students.
- An empty department opens a sample preview. To enter your own data, open **排课数据** (Scheduling data) and import JSON or an [Excel workbook](docs/workbook.md). Selecting an Excel file sends it to the server for validation. Check the preview before applying it.
- Each department keeps its own history. Once at least two departments have saved timetables for the same semester, open **全校联合排课** (Campus-wide scheduling). Review shared instructors and rooms by week, preview changes and save them in one transaction. All subsequent department edits and restores must pass campus-wide checks.

The [joint scheduling guide](docs/joint.md) includes three sample departments. Identical instructor, room and building names refer to the same resource across departments. Use distinct names for different people and rooms. Each department keeps its own student groups and lesson IDs. All participating departments must share the same teaching calendar.

To solve the same inputs from scratch without a server, run the following command.

```sh
cargo run --locked -p scheduler-cli --bin plan -- --joint examples/joint/computing.json examples/joint/math.json examples/joint/business.json
```

## Individual enrollment

Import a UTF-8 CSV in **基础数据 → 学生选课** (School data → Student enrollment) or use JSON or an online Excel workbook. A student attends their group's lessons and the additional local lesson IDs in their record. Use the same pseudonymous ID in every department. Keep leading zeros. A lesson with an empty group list needs at least one individual enrollment.

The solver checks overlapping teaching weeks, daily limits and travel between departments. Enable **优化师生体验** (Optimize for instructors and students) to improve an already feasible timetable. Review each instructor's preferences and the students' idle periods and transfer margins before saving. The [enrollment guide](docs/students.md) includes sample files and access considerations. School-wide viewers can see the full roster. Only use pseudonymous IDs.

```sh
cargo run --release --locked -p scheduler-cli --bin plan -- --joint examples/students/humanities.json examples/students/data.json
```

## Add or drop courses after scheduling

Open **全校联合排课 → 选课变更** and enter individual requests or import a [batch CSV](examples/changes/changes.csv). Check **只改选课，不调课** to test the updated roster against the exact saved times and rooms. If conflicts remain, clear the checkbox to let the solver move unlocked lessons across departments.

The default mode favors fewer moved lessons. When two plans move the same number of lessons, it favors fewer student sessions at a new time, then fewer sessions with only a room change. The [two-department example](docs/enrollment-changes.md) shows how to review enrollment counts, capacity, instructor preferences and travel time before saving. The server commits the approved rosters and timetables in one transaction.

## Cover an absence

In **全校联合排课 → 请假与调课**, select the weeks and periods of an absence. The editor checks every participating department. Move an unlocked class to a specific time and room, request a new time in the same week or select a substitute for the original time and room. The solver freezes unrelated classes and weeks during the repair.

Substitutes must be registered in the teaching department. The editor screens their campus-wide availability and ranks them by experience teaching a course of the same name, time preferences and workload. The scheduler must confirm teaching qualifications. Cancelling leave restores availability and keeps approved changes in place. See the [worked example](docs/temporary.md).

## Workspace

- Cargo builds [scheduler-core](crates/scheduler-core), [scheduler-cli](crates/scheduler-cli) and [scheduler-storage](crates/scheduler-storage) by default. Run `cargo test --locked` to test them without the desktop shell. The core solver has no Tauri or SQLite dependency.
- The pnpm workspace contains the [React 19 and TypeScript UI](apps/web), [Tauri 2 desktop app](apps/desktop) and [shared service contract](packages/contracts/src/index.ts). The [desktop adapter](apps/web/src/services/desktop.ts) calls local Rust commands.
- The [online adapter](apps/web/src/services/server.ts) submits a job and checks its status. The [Go service](apps/server) invokes `plan --request` and checks the department's current version before committing the result.
- To exercise the UI with the Rust test bridge, install Chromium once with `pnpm exec playwright-core install --only-shell chromium`, then run `pnpm test:ui`. See [Contributing](CONTRIBUTING.md) for the full test workflow.

## How scheduling works

- **Feasibility.** The solver filters time and room choices, then schedules the most constrained lessons first using forward checking and backtracking. It checks overlapping teaching weeks, room capacity and type, availability, daily limits, locked placements and travel time for both instructors and student groups.
- **Optimization.** Simulated annealing moves or swaps lessons. The score considers both average and worst instructor preference loss, student walking time weighted by group size, and penalties for soft rules. The solver rechecks all hard constraints before returning a timetable.
- **Rules.** Ten [rule types](crates/scheduler-core/src/rules.rs) cover daily and consecutive teaching loads, travel margins, course spacing, study intensity, idle periods and weekly teaching days. Omit `rules` to use the defaults. Set `"rules": []` to disable optional rules while retaining the base checks.

The model supports Monday through Friday, up to 32 teaching weeks and 10 fixed periods per day. Each department can supply up to 200 lessons and 128 optional rules. A joint run accepts up to 1,000 lessons and 1,024 enabled rules in total. Each lesson keeps one weekday, period and room across its listed weeks. A course meeting twice a week needs two records. Search has time and node limits. A timeout leaves feasibility unresolved, and a feasible solution may still have room for improvement.

## Data and backups

The desktop app keeps the latest 30 snapshots across semesters in an **unencrypted** SQLite database at `%LOCALAPPDATA%\local.zhixu.timetable\schedule.sqlite3`. It uses the same app identifier and database as v0.2 and can read existing snapshots and JSON files. Close the app and copy the database before testing an upgrade.

Signing in leaves your local timetable on your computer. The server stores the latest 30 versions per department in PostgreSQL. Back up the local and server databases separately.

JSON exports preserve inputs, preferences, rules and locks. Importing them reschedules unlocked lessons. Export CSV to keep a readable copy of the exact timetable. Use synthetic or anonymized data in public issues and pull requests.
