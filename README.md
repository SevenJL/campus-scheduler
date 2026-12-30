# 知序排课 · Campus Scheduler

[![CI](https://github.com/SevenJL/campus-scheduler/actions/workflows/ci.yml/badge.svg)](https://github.com/SevenJL/campus-scheduler/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-287454)](LICENSE)

[English](README.en.md) · [使用指南](docs/guide.md) · [服务端部署](docs/server.md) · [Excel 模板](docs/workbook.md) · [示例数据](examples/school.json) · [更新记录](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md)

知序排课是一款高校排课工具。你可以标出教师偏好和禁排时段，输入教学楼间的步行分钟数，检查一条新规则会影响哪些班级，再决定是否重排。

**[下载 v0.10.0](https://github.com/SevenJL/campus-scheduler/releases/tag/v0.10.0)** · [全校联合排课](docs/joint.md) · [学生个人选课](docs/students.md)

**v0.10.0** 支持[学院会签、学期校历、节假日补课、教师工作量和代课结算](docs/term.md)。从 v0.6.0 升级还可使用[跨院补退选](docs/enrollment-changes.md)、[临时调课](docs/temporary.md)和[师生个人门户](docs/portal.md)。联网升级前请[备份数据库并停止旧服务](docs/server.md)。

| 使用场景 | 入口 | 数据保存位置 |
| --- | --- | --- |
| 在本机独立排课 | Windows 桌面端默认离线运行，无需登录 | 本机 SQLite |
| 多人协作与全校联合排课 | 浏览器打开学校部署的页面，或从桌面端连接本机 Go 服务 | PostgreSQL，分院保留版本，支持统一保存 |
| 批量求解与算法实验 | Rust 命令行工具 `plan` | 输出 JSON 报告，由调用方保存 |

![班级周课表、跨楼步行时间、教师偏好满足度和排课权重](docs/images/overview.png)

## 快速开始

Windows x64 用户可在[发布页](https://github.com/SevenJL/campus-scheduler/releases/tag/v0.10.0)下载 `campus-scheduler-v0.10.0-windows-x64.zip`。完整解压后打开 `campus-scheduler.exe`，需要 WebView2 运行时。压缩包中的程序未做代码签名，发布页附有 SHA-256 校验文件。升级前请[备份本机课表](docs/guide.md#保存与备份)。

使用预编译程序启动学校工作区请参阅[随包说明](docs/windows.md)。需要自行构建的开发者可按以下步骤操作。

从源码构建桌面端需要稳定版 Rust（MSVC）、Visual Studio C++ 生成工具、Windows SDK、WebView2、Node.js 22.13 及以上版本和 pnpm 11.10.0。请在项目根目录运行以下命令。

```powershell
pnpm install --frozen-lockfile
pnpm build:desktop
.\target\release\campus-scheduler.exe
```

开发时运行 `pnpm dev` 启动 Tauri 和 Vite 热更新。单独执行 `pnpm build` 只生成前端资源，正式桌面程序内嵌这些文件，可离线使用。

首次启动会载入虚构的计算机学院示例，涵盖 16 个教学周、10 位教师和 24 个教学任务。打开「约束中心」，尝试把计科一班的每日课量设为最多 2 大节并选为硬约束。点击「检查当前课表」可查看受影响的周次和课程。这个班每周需要 13 大节，而新规则只允许排 10 大节。应用时系统会说明原因并保留原方案。

![按班级试算每日课量限制](docs/images/rules.png)

### 录入数据与协作排课

在「基础数据」中搜索、新增或修改班级、教师、教室和教学任务。可以把多条修改先保存到草稿，再统一应用。更名时会同步更新关联的课次、锁定和规则。批量录入可使用 JSON，联网模式还支持 [Excel 工作簿](docs/workbook.md)。

需要多人协作时，按[服务端指南](docs/server.md)配置 Go 1.26、Gin、PostgreSQL 16 和 Rust 排课程序。浏览器打开部署地址，页面和接口使用同一来源。桌面端的「联网」仅连接 [本机服务](http://127.0.0.1:8790)。

管理员创建学校、学院和账号。排课员可以编辑本校各学院的课表，只读账号可以查看历史指标和导出已保存的课表。操作步骤见[使用指南](docs/guide.md#学校工作区)。

### 全校联合排课

至少两个学院分别保存同一学期的课表后，在「学校工作区」打开「全校联合排课」。按周查看共享教师、教室的占用情况，点击「全校试排」核对调课清单。确认「统一保存」后，全校冲突保护会继续检查各学院后续的排课和版本恢复。

同名教师、教室和教学楼在全校共享，班级和任务编号按学院区分。使用前请核对重名资源与校历。详见[三学院示例、合并规则与限制](docs/joint.md)。

![三学院共享教室的周课表与全校转场统计](docs/images/joint.png)

### 个人选课与师生体验

在「基础数据 → 学生选课」录入或批量导入 CSV。学生按全校一致的匿名编号关联，本班课程自动计入个人课表，额外选课填开课学院的教学任务编号。支持仅按个人名单开设的选修课。也可使用 JSON 或联网 Excel 工作簿录入。

联合排课会按实际周次检查个人撞课、跨楼时间和每日课量。默认尽量少调课，勾选「优化师生体验」可继续改善已排好的课表。展开教师偏好明细能看到每位教师有多少节课排在优先时段。学生视图提供个人周课表、转场余量与全学期 CSV。详见[两学院示例与数据说明](docs/students.md)。

![学生跨学院周课表与步行提示](docs/images/student-week.png)

### 开学后处理补退选

在「全校联合排课 → 选课变更」中逐条录入，或批量导入[补退选 CSV](examples/changes/changes.csv)。勾选「只改选课，不调课」可按原时间与教室检查。发现冲突后，取消勾选即可让各学院一起试排。预览列出每门课的补退人数、教室容量与受影响的上课人节。确认后各院名册和课表一起保存。

例如，学生补选了时间锁定的《创意写作》，与本院《数据可视化》撞课。系统把后者调到下一大节，学生跨楼步行 8 分钟，扣除缓冲后还剩 9 分钟。查看[两院示例和操作步骤](docs/enrollment-changes.md)。

![从选课人数和教室容量对比到跨院个人周课表](docs/images/student-changes-impact.png)

### 临时调课与代课

在「全校联合排课 → 请假与调课」登记整周、整天或指定大节的假期。系统会列出各院受影响的课。可按周指定时间与教室、在原地安排代课，或只对选中的课次自动重排。未涉及的课保持原位。

例如，周言在第 3 周有两个时段请假。教务人员从推荐名单中选林青接手锁定的《创意写作》，让系统把《数字人文》排到同周的另一大节。查看[两院示例、推荐依据与销假操作](docs/temporary.md)。

![按同名课、时间偏好和实际课量推荐代课教师](docs/images/weekly-editor-substitute.png)

### 个人课表与教务审批

教师用学校分配的个人账号申请请假、销假或调课。教务人员从「全校联合排课 → 教师申请」核对申请、安排代课并试排，确认通过时一起保存课表。受影响的师生收到站内信，学生可查看本人的跨学院周课表并导出学期 CSV。

管理员须先保存学院课表，再为个人账号绑定教师姓名或匿名学号。「只读」账号能查看本校完整名册。详见[分配账号和三种角色的操作示例](docs/portal.md)。

![学生登录后查看第 3 周两所学院的课程](docs/images/portal-student.png)

### 学院会签、校历和课时结算

管理员可分配学院教务和学院只读账号。跨院申请由相关学院分别初审，校教务统一试排并终审。学校发布校历后，节假日课程会按整天映射到空闲周末。个人课表按实际日期展示，工作量按原教学周计一次。

教务可核对教师的原授、代入、代出和实排课时，确认代课金额并保留冲销记录。查看[从申请到对账的完整示例](docs/term.md)。

![按教学周核算教师工作量和代课课时](docs/images/teacher-workload.png)

### 只运行排课引擎

只求解和比较课表时，准备稳定版 Rust 和 Cargo 即可，无需安装 Node.js 和桌面依赖。

```sh
cargo run --locked -p scheduler-cli --bin plan -- examples/school.json
cargo run --locked -p scheduler-cli --bin plan -- --joint examples/joint/computing.json examples/joint/math.json examples/joint/business.json
cargo run --locked -p scheduler-core --example compare
cargo test --locked -p scheduler-core
```

前两条命令分别输出单院与全校 JSON 报告，包含课次安排、教师偏好得分、学生转场和规则违反记录。第三条命令对比初始可行解、教师优先、少走路优先和均衡方案。

## 项目结构

| 模块 | 职责 |
| --- | --- |
| [apps/web](apps/web) | React 19、TypeScript 和 Vite 构建的课表、规则与历史版本界面 |
| [apps/desktop/src-tauri](apps/desktop/src-tauri) | Tauri 2 窗口、本机数据目录和命令入口 |
| [apps/server](apps/server) | Go 与 Gin 管理学校与学院权限、审批、校历、工作量、课表版本、排课任务和工作簿转换 |
| [packages/contracts](packages/contracts/src/index.ts) | 共享数据类型和 `SchedulerService` 接口 |
| [crates/scheduler-core](crates/scheduler-core) | 独立 Rust 排课引擎，不依赖 Tauri 或 SQLite |
| [crates/scheduler-cli](crates/scheduler-cli) | `plan` 从 JSON 文件求解，`plan --request` 接收 Go 服务发来的请求 |
| [crates/scheduler-storage](crates/scheduler-storage) | 本地排课服务、SQLite 快照与恢复复核 |

Cargo workspace 的默认成员是三个 Rust crate，`cargo test --locked` 可在不构建桌面应用的情况下测试引擎和存储。pnpm workspace 管理前端、桌面开发工具和共享类型。完整构建与界面测试见[贡献指南](CONTRIBUTING.md)。

## 排课引擎

| 环节 | 方法 | 代码 |
| --- | --- | --- |
| 预处理 | 根据容量、类型、可用时间和锁定状态生成候选，计算楼间最短路 | [compile.rs](crates/scheduler-core/src/compile.rs) |
| 联合排课 | 合并共享资源及通行路线，优先保留已有安排，重排后按原配置分院复核 | [joint.rs](crates/scheduler-core/src/joint.rs) |
| 个人选课 | 归并班课与选课，相同课表及约束的学生共用一份日程，按实际人数计分 | [students.rs](crates/scheduler-core/src/students.rs) |
| 生成可行解 | 先排剩余选择最少的课次，配合前向检查和回溯，按实际教学周核对资源占用 | [calendar.rs](crates/scheduler-core/src/calendar.rs) · [search.rs](crates/scheduler-core/src/search.rs) |
| 多目标优化 | 用模拟退火移动或交换课次，同时考虑教师平均与最低偏好得分、学生步行和课程节奏 | [score.rs](crates/scheduler-core/src/score.rs) |
| 试算与复核 | 10 类规则可设置适用范围和软硬等级，按周统计影响人次，输出前重新检查硬约束 | [rules.rs](crates/scheduler-core/src/rules.rs) · [evaluate.rs](crates/scheduler-core/src/evaluate.rs) |

当前使用周一到周五的固定大节，最多支持 32 个教学周、每天 10 大节。单院最多 200 个教学任务和 128 条附加规则，联合排课合计最多 1,000 个任务和 1,024 条启用的规则。一个任务在所列周次共用时间和教室。搜索存在时间和节点上限，超时不能证明无解，生成的可行课表也不保证全局最优。

## 数据与隐私

桌面端沿用 v0.2 的应用标识和 SQLite 路径，可读取旧版课表快照和 JSON。离线模式在本机保留最近 30 个版本，数据库未加密。联网模式按学院各保留最近 30 个版本。登录不会自动上传本机课表，两处历史独立保存。

配置 JSON 保留规则、偏好和已锁定的安排，导入时会重新求解其他课次。升级前请先按[使用指南](docs/guide.md#保存与备份)备份。

示例及截图中的人名、班级和教学安排均为演示数据。请勿在公开 Issue 或提交中包含真实教务数据。发现安全问题时请阅读[安全报告指南](SECURITY.md)。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。第三方依赖保留各自的许可证，具体版本见 [Cargo.lock](Cargo.lock)、[pnpm-lock.yaml](pnpm-lock.yaml) 和 [go.mod](apps/server/go.mod)。
