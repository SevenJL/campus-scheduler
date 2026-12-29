# 知序排课 · Campus Scheduler

[![CI](https://github.com/SevenJL/campus-scheduler/actions/workflows/ci.yml/badge.svg)](https://github.com/SevenJL/campus-scheduler/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-287454)](LICENSE)

[English](README.en.md) · [使用指南](docs/guide.md) · [示例数据](examples/school.json) · [更新记录](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md)

知序排课是一款本地运行的高校排课工具。你可以给教师标出偏好和禁排时段，输入教学楼间的步行分钟数，检查一条新规则会影响哪些班级，再决定是否重排。项目提供 Windows 桌面端和可独立运行的 Rust 命令行求解器。

![班级周课表、跨楼步行时间、教师偏好满足度和排课权重](docs/images/overview.png)

## 快速开始

从源码构建需要稳定版 Rust 和 Cargo。桌面端还需要 Windows MSVC 工具链、Visual Studio C++ 生成工具、Windows SDK 和 WebView2。前端静态文件随程序打包，无需单独启动网页服务。

```sh
git clone https://github.com/SevenJL/campus-scheduler.git
cd campus-scheduler
cargo run --release --locked
```

首次启动会载入虚构的计算机学院示例，涵盖 16 个教学周、10 位教师和 24 个教学任务。打开「约束中心」，尝试把计科一班的每日课量设为最多 2 大节并选为硬约束。点击「检查当前课表」可查看受影响的周次和课程。这个班每周需要 13 大节，而新规则只允许排 10 大节。应用时系统会说明原因并保留原方案。

![按班级试算每日课量限制](docs/images/rules.png)

### 只运行排课引擎

以下命令不依赖桌面环境，适合 Linux、自动化测试或接入自己的教务数据。

```sh
cargo run --locked --no-default-features --bin plan -- examples/school.json
cargo run --locked --no-default-features --example compare
cargo test --locked --no-default-features
```

第一条命令向标准输出写入 JSON，包含课次安排、教师偏好得分、学生转场和规则违反记录。第二条命令对比初始可行解、教师优先、少走路优先和均衡方案。

## 排课引擎

| 环节 | 方法 | 代码 |
| --- | --- | --- |
| 预处理 | 根据容量、类型、可用时间和锁定状态生成候选，计算楼间最短路 | [compile.rs](src/compile.rs) |
| 生成可行解 | 先排剩余选择最少的课次，配合前向检查和回溯，按实际教学周核对资源占用 | [calendar.rs](src/calendar.rs) · [search.rs](src/search.rs) |
| 多目标优化 | 用模拟退火移动或交换课次，同时考虑教师平均与最低偏好得分、学生步行和课程节奏 | [score.rs](src/score.rs) |
| 试算与复核 | 10 类规则可设置适用范围和软硬等级，按周统计影响人次，输出前重新检查硬约束 | [rules.rs](src/rules.rs) · [evaluate.rs](src/evaluate.rs) |

当前使用周一到周五的固定大节，最多支持 32 个教学周、每天 10 大节、200 个教学任务和 128 条附加规则。一个任务在所列周次共用时间和教室。搜索存在时间和节点上限，超时不能证明无解，生成的可行课表也不保证全局最优。

## 数据与隐私

桌面端在本机 SQLite 数据库保存最近 30 个版本。数据库未加密。配置 JSON 保留规则、偏好和已锁定的安排，导入时会重新求解其他课次。完整备份方法见[使用指南](docs/guide.md)。

示例及截图中的人名、班级和教学安排均为演示数据。请勿在公开 Issue 或提交中包含真实教务数据。发现安全问题时请阅读[安全报告指南](SECURITY.md)。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。第三方依赖保留各自的许可证，具体版本见 [Cargo.lock](Cargo.lock)。
