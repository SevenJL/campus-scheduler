# 参与知序排课

欢迎提交排课反例、改进建议、文档和代码。请使用虚构的教师、班级和教室信息。涉及数据泄露或其他安全风险时，请按[安全报告指南](SECURITY.md)私下反馈。

## 复现排课问题

先搜索已有 Issue。新建报告时，建议从[示例学校](examples/school.json)出发，仅保留触发问题所需的课次和规则，说明周次、时段、资源限制、实际结果和预期结果。

例如，某班每周需要 13 大节，若每天最多 2 大节且每周只排 5 天，容量只有 10 大节。此时请说明是错误地生成了课表、冲突提示不准确，还是希望改进提示。若搜索超时，请保留原始提示，方便与已确认的无解情况区分。

## 本地开发

本项目包含 Cargo 和 pnpm 工作区以及独立的 [Go 服务模块](apps/server)。下列命令都在项目根目录执行。仅开发离线桌面端或 Rust 排课引擎时，无需配置 Go 或 PostgreSQL。

### 排课引擎和本地存储

使用稳定版 Rust 工具链。默认成员是 `scheduler-core`、`scheduler-cli` 和 `scheduler-storage`，下列命令不依赖前端资源或 Tauri。只测算法时可运行 `cargo test --locked -p scheduler-core`。

安装 Node.js 与 pnpm 后，另可运行 `pnpm test:enrollment`。该测试生成两个学院、28 个任务、10,000 种不同的选课组合，调用正式版 Rust 求解程序并逐个学生独立检查时段。

```sh
cargo run --locked -p scheduler-cli --bin plan -- examples/school.json
cargo test --locked
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
```

### React 前端和 Tauri 桌面端

准备 [Windows 桌面构建环境](README.md#快速开始)、Node.js 22.13 及以上版本和 pnpm 11.10.0。使用 `pnpm dev` 启动带 Vite 热更新的 Tauri 应用。新版与 v0.2 共用本机数据目录，测试前请关闭应用并[备份数据库](docs/guide.md#保存与备份)。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build:desktop
cargo test --workspace --locked --release
cargo clippy --workspace --locked --release --all-targets -- -D warnings
```

`pnpm build` 只构建前端，输出到 `apps/web/dist`。`pnpm build:desktop` 会先构建前端，再编译桌面程序。直接用 Cargo 测试整个工作区前，请确保前端产物已生成。

### 离线界面回归测试

首次运行先安装 Playwright 所用的 Chromium。[界面测试](tests/desktop.test.mjs)会构建前端，通过 [ipc_test](apps/desktop/src-tauri/examples/ipc_test.rs) 调用 Rust 排课与存储逻辑，并使用临时 SQLite 数据库。覆盖基础数据更名与引用保护、规则试算、偏好与锁定、旧版导入、CSV 导出和历史恢复。原生窗口和操作系统文件对话框仍需单独验证。

```sh
pnpm exec playwright-core install --only-shell chromium
pnpm test:ui
```

### 联网模式与服务端测试

修改联合排课时，请用[跨院补退选示例](docs/enrollment-changes.md)核对原时段冲突、调课影响与统一保存。测试用的 CSV 只应包含虚构编号。

按[服务端指南](docs/server.md)准备 Go 1.26、Gin、PostgreSQL 16、React 构建产物和 Rust `plan` 程序。使用独立测试数据库，在项目根目录启动服务。浏览器从服务端地址打开页面，桌面端「联网」只访问 [本机默认地址](http://127.0.0.1:8790)。

涉及联网流程时，请用虚构学校和账号验证以下场景。

- 管理员创建两所学校，排课员仅能编辑本校课表，只读账号可以查看和导出课表，服务端拒绝其写入请求。
- 新学院先显示示例预览。提交排课后检查任务状态、已保存版本和失败提示。用两个会话编辑同一学院，验证旧版本无法覆盖先保存的新课表。
- 按[工作簿说明](docs/workbook.md)下载模板、导入后核对预览，验证取消、无效数据、实际排课和再次导出。
- 桌面端从离线进入联网，退出登录并返回离线，核对本机历史与学院历史各自独立。

## 提交改动

1. 从默认分支创建工作分支，每个 Pull Request 聚焦一个问题。
2. 修改排课约束时，检查[规则定义](crates/scheduler-core/src/rules.rs)、[求解与试算](crates/scheduler-core/src/evaluate.rs)和[界面配置](apps/web/src/features/rules/ruleOptions.ts)是否一致。用[规则测试](crates/scheduler-core/tests/policy.rs)覆盖阈值边界及作用范围。硬约束还应覆盖固定课次冲突。
3. 修改搜索或评分时，优先验证硬约束和可复算的指标。可运行 `cargo run --locked -p scheduler-core --example compare` 比较不同权重的效果。
4. 修改数据格式或命令时，同步检查 [Rust 数据模型](crates/scheduler-core/src/model.rs)、[共享类型](packages/contracts/src/index.ts)、[桌面适配器](apps/web/src/services/desktop.ts)、[联网适配器](apps/web/src/services/server.ts)和 [Go 调用入口](apps/server/engine.go)。验证旧版 JSON 与 SQLite 快照能够正常读取。
5. 在 Pull Request 中说明改动原因、验证结果和已知限制。若影响 JSON 格式或历史版本恢复，请说明旧数据如何处理。

提交前请检查文件列表，排除本机数据库、真实教务数据、凭据和构建产物。截图也请使用虚构数据。
