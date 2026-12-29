# 参与知序排课

欢迎提交排课反例、改进建议、文档和代码。请使用虚构的教师、班级和教室信息。涉及数据泄露或其他安全风险时，请按[安全报告指南](SECURITY.md)私下反馈。

## 复现排课问题

先搜索已有 Issue。新建报告时，建议从[示例学校](examples/school.json)出发，仅保留触发问题所需的课次和规则，说明周次、时段、资源限制、实际结果和预期结果。

例如，某班每周需要 13 大节，若每天最多 2 大节且每周只排 5 天，容量只有 10 大节。此时请说明是错误地生成了课表、冲突提示不准确，还是希望改进提示。若搜索超时，请保留原始提示，方便与已确认的无解情况区分。

## 本地开发

在项目根目录使用 Rust 工具链。仅修改排课引擎时，可以关闭桌面功能运行示例和测试。

```sh
cargo run --locked --no-default-features --bin plan -- examples/school.json
cargo test --locked --no-default-features
cargo fmt --all -- --check
cargo clippy --locked --no-default-features --all-targets -- -D warnings
```

修改桌面端或 SQLite 存储时，请准备 Tauri 2 构建环境，再运行完整测试和应用。

```sh
cargo test --locked --release
cargo run --locked --release
```

桌面端会自动保存成功应用的课表。若本机已有正式课表，请先关闭应用并备份数据库，再使用虚构数据测试。

## 提交改动

1. 从默认分支创建工作分支，每个 Pull Request 聚焦一个问题。
2. 修改排课约束时，检查[规则定义](src/rules.rs)、[求解与试算](src/evaluate.rs)和[界面配置](ui/rules.js)是否一致。用[规则测试](tests/policy.rs)覆盖阈值边界及作用范围。硬约束还应覆盖固定课次冲突。
3. 修改搜索或评分时，优先验证硬约束和可复算的指标。可运行 `cargo run --locked --no-default-features --example compare` 比较不同权重的效果。
4. 在 Pull Request 中说明改动原因、验证结果和已知限制。若影响 JSON 格式或历史版本恢复，请说明旧数据如何处理。

提交前请检查文件列表，排除本机数据库、真实教务数据、凭据和构建产物。截图也请使用虚构数据。
