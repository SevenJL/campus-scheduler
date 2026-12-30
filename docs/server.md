# 学校联网排课服务

v0.10.0 提供两种使用方式。Windows 桌面端默认离线，使用 SQLite。联网时，浏览器或桌面端通过 Go 服务访问 PostgreSQL。两边分别保存，不会自动同步。以下命令均从源码根目录执行。若使用预编译程序，请参照 [Windows 随包说明](windows.md)。

## Windows 本机体验

准备 PowerShell 7.3 以上、Docker Desktop（Linux 容器）、Go 1.26、稳定版 Rust、Node.js 22.13 以上和 pnpm 11.10.0。只运行联网版时不需要编译 Tauri。

```powershell
pnpm install --frozen-lockfile
pnpm server:local
```

1. 脚本构建 React、Rust 命令行和 Go 服务，使用本机 Docker 创建独立的 PostgreSQL 16 容器。首次运行需要下载构建依赖和数据库镜像。
2. 按提示给 `admin` 设置初始密码。去除首尾空白后至少 10 个字符，整个密码以 UTF-8 编码计算最多 72 字节。请妥善保存密码。后续启动不会重置它。
3. 用浏览器打开 [学校工作区](http://127.0.0.1:8790)，或在桌面端点击「联网」。从管理员账号新建学校和学院，然后为该校分配排课员和只读账号。
4. 进入学院后，首次显示的是示例预览。打开「基础数据」手工修改，或从「排课数据」下载 [Excel 工作簿](workbook.md)，修改后重新导入。核对预览后点击「应用并排课」。要直接保存示例，可点击「用示例排课并保存」。
5. 按 Ctrl+C 停止服务。脚本停止本次启动的数据库容器，保留数据卷。再次运行同一命令可继续使用。若终端意外退出，先用 `docker ps` 核对终端曾显示的专用容器名，确认无其他进程使用后再用 `docker stop` 加该容器名停止残留实例。

![管理员分配学校、学院和账号](images/workspace.png)

脚本在当前 Windows 用户的 `%LOCALAPPDATA%\local.zhixu.server\postgres.json` 保存卷标识和经 Windows 用户凭据保护的数据库口令。实际数据库保存在名为 `zhixu-data-*` 的 Docker 卷中。请保留卷及对应配置，勿将配置、真实课表或数据库备份放入 Git。测试命令使用单独的临时容器。

## 已有 PostgreSQL 或其他系统

准备专用空数据库和有权创建表、索引及序列的数据库账号。Go 启动时在事务中执行 [建表脚本](../apps/server/schema.sql)。首次启动前通过进程环境注入以下配置，不要把密码写入仓库。

| 变量 | 用途 |
| --- | --- |
| `DATABASE_URL` | 必填，PostgreSQL 连接字符串 |
| `SCHEDULER_ADMIN_PASSWORD` | 仅首次初始化管理员时需要，已有管理员不会被覆盖 |
| `SCHEDULER_ADDR` | 监听地址，默认 `127.0.0.1:8790` |
| `SCHEDULER_ENGINE` | Rust 命令行路径，默认 `target/release/plan`，Windows 自动加 `.exe` |
| `SCHEDULER_WEB` | 静态资源目录，默认 `apps/web/dist` |

Windows 可以在 PowerShell 7 中使用隐藏输入启动已有数据库的服务。

```powershell
pnpm install --frozen-lockfile
pnpm build:server
$env:DATABASE_URL = Read-Host 'PostgreSQL 连接字符串' -MaskInput
$env:SCHEDULER_ADMIN_PASSWORD = Read-Host '首次启动的管理员密码' -MaskInput
.\target\release\campus-server.exe
```

Linux 或 macOS 可在注入环境变量后执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm build
cargo build --release --locked -p scheduler-cli
go -C apps/server build -o ../../target/release/campus-server .
./target/release/campus-server
```

用 `GET /healthz` 查看服务与数据库是否可用。启动前会调用一次 Rust 示例求解，检查引擎能否运行。部署给多台设备时建议使用 HTTPS 反向代理，在同一域名根路径代理网页、`/assets` 与 `/api/v1`。Go 自带的 HTTP 监听默认只在本机开放。桌面的联网按钮固定访问本机地址。其他设备请使用浏览器访问部署后的页面。

### 从 v0.6 至 v0.9 升级到 v0.10

先备份 PostgreSQL，停止连接该库的旧版服务，再一起更新 Go 服务、Rust 引擎和网页资源。含补退选和临时调整的预览分别使用独立的凭证格式。旧版引擎无法读取包含教师请假或临时任务来源的新配置，请确保所有实例都完成升级再恢复流量。

沿用原数据库和配置启动。数据库账号需有权修改 `accounts`、`schedule_requests`、`departments` 和 `joint_previews` 表，并能创建表、索引和序列。服务自动扩展角色约束，添加账号绑定、申请和消息表，以及补退选、临时调整和审批预览字段。旧账号保持原权限，已有有效预览不会转为教师申请。新版本自动添加学院授权、会签、校历、代课与结算表。旧申请保留原流程，既有代课不会自动入账。检查 `GET /healthz` 返回的 `version` 为 `0.10.0`，再创建个人账号。

**禁止旧服务与新服务共用已升级的数据库。** 旧服务无法识别新增的学院角色或个人角色，可能超范围返回数据。如需回退，请恢复升级前的备份，并配套恢复对应程序和网页。

## 账号及数据范围

- [教师和学生账号](portal.md)仅能访问本人门户及站内信。教师可提交和撤回本人的申请，查看本人工作量和代课结算。学院教务可初审，管理员和本校排课员可终审。
- 管理员可管理所有学校、学院、账号和课表。新建账号必须归属一所学校。管理员可在账号列表中切换「只读」或「排课员」，确认后旧会话失效。
- 排课员可维护本校各学院的数据、导入 Excel、试算规则、提交排课和恢复版本。只读账号可查看本校课表、历史指标及导出 CSV。只读账号仍会收到完整的学校配置，包含[学生选课](students.md)和个人课表。请仅分配给有权查看全校数据的人员，勿用作学生个人登录账号。
- 每个学院一份当前课表，保留最近 30 个不同的版本。配置、安排及提交人一起保存。首次[全校联合排课](joint.md)并统一保存后，该校开启全校冲突保护。此后单院排课只能调整本院的课，历史恢复必须原样通过全校复核。
- 浏览器将令牌保存在页面内存。退出时服务端撤销会话，刷新页面需重新登录。会话有效期 12 小时。每个直接来源 IP 每分钟可尝试登录 30 次，代理后的用户可能共享这一额度。
- 联网工作簿上传后由服务端解析，检查通过后返回预览，只有正式排课成功才产生课表版本。单次请求上限 4 MiB。请定期备份 PostgreSQL。示例、截图均为虚构数据，部署前请按所在单位规定确认数据访问及备份范围。

## 接口与任务处理

除健康检查和登录外，API 需要请求头 `Authorization: Bearer <token>`。以下路径以 `/api/v1` 为前缀。JSON 属性见[前端类型](../packages/contracts/src/index.ts)和[联网适配器](../apps/web/src/services/server.ts)。

| 请求 | 作用 |
| --- | --- |
| `POST /login`、`POST /logout` | 使用 username、password 登录，或退出当前会话 |
| `GET /me/portal` | 读取本人的跨院课程、校历和教师本人假期。身份取自登录账号 |
| `GET /me/notifications`、`POST /me/notifications/:notice/read` | 读取全部未读和最近 100 条已读站内信，或标为已读 |
| `GET /me/requests`、`POST /me/requests` | 教师查看本人申请，或提交 `temporary` 和选填的 `note` |
| `POST /me/requests/:request/withdraw` | 教师撤回本人待审申请，提交空对象 |
| `GET /schools/:school/requests`、`GET /schools/:school/requests/count` | 教务查看本校申请记录或待审数量 |
| `POST /schools/:school/requests/:request/reject` | 教务驳回待审申请，提交 1 至 300 字的 `decision_note` |
| `GET /schools`、`POST /schools`、`POST /schools/:school/departments` | 列出可访问的学校和学院，或新建机构 |
| `GET /schools/:school/joint` | 读取全校各院版本、名册、课表及共享资源，原样复核。已有冲突时仍返回 200 和 `conflict`，可继续试排 |
| `POST /schools/:school/joint/preview` | 提交全部学院版本、可选的补退选清单和试排模式，返回试排后的全校快照及 `preview_id` |
| `POST /schools/:school/joint/apply` | 提交 `preview_id`，审批时可附 `decision_note`，原样复核预览方案，统一保存名册和课表并返回最新全校快照 |
| `GET /users`、`POST /users`、`POST /users/role` | 管理员查看账号、新建账号及调整角色 |
| `GET /sample` | 返回仅供预览的示例方案 |
| `GET /departments/:id/history`、`GET /departments/:id/plans/:version` | 查看版本列表，按编号或 latest 加载并复核原课表 |
| `POST /departments/:id/jobs`、`GET /departments/:id/jobs/:job` | 提交 school、previous、base_version，返回任务编号，按编号查询状态与结果 |
| `POST /departments/:id/inspect` | 按 school、assignments 试算规则，不调整课程 |
| `POST /departments/:id/restore` | 提交 school、assignments、base_version，复核通过后原样恢复 |
| `POST /departments/:id/workbook/export`、`POST /departments/:id/workbook/import` | 发送包含 school 的 JSON 下载模板，或发送原始 XLSX 文件内容获取预览 |

### 联合试排与跨院补退选

全校接口同步返回结果。管理员可操作所有学校，排课员可操作本校。只读账号可读取本校所有学院的课表和个人选课记录，不能试排或确认。至少两个学院各自保存过课表后才能联合试排。

**1. 读取版本。** 完成[两学院示例](students.md)的首次联合保存后，请求 `GET /api/v1/schools/1/joint`，从 `departments` 逐项取出 `id` 和 `version` 组成 `versions`。假设文学院和数据科学学院的编号分别为 1 和 2，另有尚未保存课表的学院 3。请按实际名单和版本填写下例，只有两个学院时删去第三项。空学院也要列入 `versions`，版本填 `null`。

**2. 试排换课。** 向 `POST /api/v1/schools/1/joint/preview` 发送以下 JSON。学生 `000078` 退选数据科学学院的《数字人文》，补选文学院的《古代文学》。两个学院都使用任务编号 `L02`，由开课学院 `department_id` 区分。

```json
{
  "versions": [
    { "id": 1, "version": 9 },
    { "id": 2, "version": 10 },
    { "id": 3, "version": null }
  ],
  "keep_schedule": true,
  "enrollment_changes": [
    { "department_id": 2, "student_id": "000078", "lesson_id": "L02", "action": "drop" },
    { "department_id": 1, "student_id": "000078", "lesson_id": "L02", "action": "add" }
  ]
}
```

| 试排选项 | 行为 |
| --- | --- |
| 省略两项或都为 `false` | 允许调整未锁定任务，优先减少调课 |
| `"keep_schedule": true` | 保持所有时段和教室，按新名册检查原课表。若有冲突，返回 422 |
| `"optimize": true` | 允许调整未锁定任务，优先改善教师偏好与学生安排 |

两个选项不能同时为 `true`。省略 `enrollment_changes` 或传 `[]` 时直接使用原名册。提交清单时遵守以下规则。

- 一批最多 5,000 条，JSON 请求上限 4 MiB。所有变更都对照同一份已保存名册校验，先后顺序不影响结果。单条校验失败会指出第几条，整批拒绝。
- `student_id` 使用全校一致的匿名字符串，保留前导零，区分大小写，长度 1–64 个字符，不能含空白或控制字符。允许新编号。补选时若该生尚未在开课学院登记，系统会为其创建一条无所属班级的记录。
- `lesson_id` 必须指向该院已保存的教学任务。每个学院、学生、任务组合最多出现一次。`add` 只能补选未选任务，`drop` 只能退选已选任务。随班课不能单独补退。
- 全部变更完成后，退完本院个人选修且无所属班级的学生只从本院名册移除。有班级的学生保留原班级。纯选修任务至少要有一名学生，名册人数、教室容量、学生撞课与转场时间仍须通过[全校复核](students.md)。

**3. 核对并确认。** 成功后检查返回的 `departments[].school.students`、`departments[].assignments` 和全校 `report`。上例中 `000078` 在数据科学学院仍选有 `L01`，在文学院新增 `L02`，课表时间与教室不变。试排不会产生正式版本。数据库中的预览只保存版本清单、各院安排和补退选动作，以及所属学校、发起账号和有效期等信息。

向 `POST /api/v1/schools/1/joint/apply` 仅发送以下 JSON，将示例值替换为上一步返回的 `preview_id`。修改选课或调整试排选项后请重新试排。

```json
{ "preview_id": "上一步返回的预览编号" }
```

预览仅限发起账号在原学校使用，有效期 15 分钟，每人每校最多保留 5 份。确认时，服务端核对学院名单和版本，重放预览保存的补退选动作，按原预览时段与教室复核。写入事务会锁定账号和学校，再次核对权限、版本和预览有效性。名册或课表有变化的学院产生新版本。成功后开启全校冲突保护，本校所有预览失效。任何学院写入失败都会整批回滚。

失败响应的 `error` 字段给出原因。只读账号试排或确认返回 403。学院名单、版本变化或预览失效返回 409，请重新读取全校快照并试排。补退选校验、试排或确认复核失败返回 422。若保持原课表时冲突，可核对选课后去掉 `keep_schedule` 再试排。

### 教师请假与临时调课

沿用全校试排与统一保存接口。按照[两院示例](temporary.md)创建课表后，向 `POST /api/v1/schools/1/joint/preview` 提交以下请求。将学院 ID 和版本替换为当前快照中的值，并在 `versions` 中列出该校全部学院。

```json
{
  "versions": [{"id":1,"version":19},{"id":2,"version":20}],
  "temporary": {
    "leave": {"teacher":"周言","weeks":[3],"slots":["1-1","2-1"]},
    "adjustments": [
      {"department_id":1,"lesson_id":"L01","weeks":[3],"mode":"substitute","substitute":"林青"}
    ]
  }
}
```

- `temporary` 需包含一位教师的 `leave` 或非空 `adjustments`，也可同时包含两者。不能与 `keep_schedule: true`、`optimize: true` 或非空 `enrollment_changes` 混用。请假时段为星期与大节，`slots: []` 代表整周。销假在 `leave` 内增加 `"cancel": true`。假期写入同名教师的 `leave` 列表，无需填写请假原因。
- `adjustments` 最多 1,000 项。每项的 `weeks` 必须是该任务授课周次的非空子集。同一学院、任务和周次不能指定两次。请假冲突课未指定时默认同周自动改时。
- `auto` 必须换到同一教学周的另一时段。`move` 要求提供 `"placement":{"day":2,"period":2,"room":"格致301"}`，允许只更换教室。`substitute` 要求提供 `substitute` 教师姓名，限开课学院已登记的其他教师，保持原时间和教室。锁定任务仅接受代课。
- 局部试排暂时固定其他课，保留原锁和允许时段后再次全校复核。按周拆出的任务会带有 `series_id`，其值为本院原任务编号。后续补退选仅接受原编号，系统会同步更新所有关联周次。
- 核对预览中的教师、周次、名册和教室后，向 `/joint/apply` 只提交 `preview_id`。服务端会在相同的学院版本下重放预览中保存的临时调整，逐一核对预览课次和指定范围，用 Rust 精确复核后在同一事务中保存。试排冲突返回 422，预览过期或版本变化返回 409。

### 单院排课任务

单院排课任务经 PostgreSQL 队列领取，状态依次为 `queued`、`running` 和 `succeeded` 或 `failed`。Go 通过标准输入向 `plan --request` 发送一个 JSON 对象，Rust 执行求解、试算或复核。单次引擎调用最长 20 秒。每个学院最多同时积压 8 份任务，保留最近 30 个已结束的任务结果。进程异常退出后，领取超过一分钟的任务可重新领取，最多尝试三次。

提交时使用当前版本作为 `base_version`，新学院使用 `null`。写入前再次核对版本与权限，任务结果和新课表在同一事务中提交。若其他人已保存新版，旧任务会报告冲突。请先备份草稿，再重新打开学院核对新课表。客户端断网或退出登录不会自动取消已提交的任务。

## 回归验证

Windows 安装好上述依赖后执行以下命令。测试会启动独立的临时 PostgreSQL 容器，在随机命名的测试数据库架构内运行 API 和浏览器测试，结束后自动关闭。

```powershell
pnpm exec playwright-core install --only-shell chromium
pnpm test:server
```

已有测试数据库时，先构建 React 和 Rust 命令行并安装测试浏览器，再将 `TEST_DATABASE_URL` 指向专用测试库，设置 `SCHEDULER_TEST_UI=1`，运行 `go -C apps/server test -count=1 -v ./...`。未设置测试库时会跳过数据库集成测试。单独验证 Excel 转换可运行 `go -C apps/server test ./internal/workbook`。

## 个人账号与审批接口

管理员创建账号时传入 `school_id`、`username`、`password`、`role`。个人角色 `teacher` 和 `student` 必须另传字符串 `binding`，分别匹配本校最新课表的教师姓名或学生编号。每个标识只能绑定本校同类角色的一个账号。排课员和只读角色不得绑定，角色切换接口仅允许这两个角色互换。

例如，周言通过 `POST /me/requests` 提交第 3 周两次请假。时段是「星期-大节」，空数组表示整周。

```json
{
  "temporary": { "leave": { "teacher": "周言", "weeks": [3], "slots": ["1-1", "2-1"] } },
  "note": "请协助安排代课。"
}
```

教务读取本校申请和课表，提交 `POST /schools/:school/joint/preview`。除 `versions`、`temporary` 外，必须附本次审批的数字 `request_id`。请假审批可在 `temporary.adjustments` 内对受影响的课次安排代课或改时。无关课次、变更请假范围、部分执行或改动教师指定的目标会被拒绝。单个学院已保存课表时也可试排临时调整，此时不启用联合保护。

确认通过时调用 `POST /schools/:school/joint/apply`，提交 `preview_id` 和可选的 `decision_note`。服务从预览凭证读取申请编号，复核教师申请状态及学院版本。若申请撤回、已处理或原课次失效，返回 409。一般试排不带 `request_id`，直接保存不会替教师处理申请。只有正式提交才会写入课表调整站内信，申请说明和审批意见不会进入学生通知。

申请、审批意见和站内信存储在 PostgreSQL，当前版本不自动删除这些记录。请在学校上线前确定数据保留规则、账号管理和备份范围。

## 学院权限、校历与工作量接口

以下路径同样以 `/api/v1` 为前缀。完整示例见[学期业务指南](term.md)。校级写操作仅限管理员或本校排课员。

| 请求 | 作用 |
| --- | --- |
| `POST /users` | 学院教务传 `role: "department"`，学院只读传 `role: "department_viewer"`。两者都需要同校的 `school_id`、`department_id`，不传个人绑定值 |
| `POST /users/access` | 管理员提交 `username`、`school_id`、`department_id` 和布尔值 `enabled`，启停学院账号并撤销会话 |
| `GET /departments/:id/requests` | 学院教务查看本人所在学院的申请摘要及本院初审信息 |
| `POST /departments/:id/requests/:request/review` | 提交 `decision`，取值为 `approve` 或 `reject`。后者必须附 `decision_note` |
| `GET /schools/:school/calendar` | 教务及只读账号读取本校校历，未设置时为 null |
| `POST /schools/:school/calendar/preview` | 传完整校历草稿，返回自动补课日期和冲突 |
| `POST /schools/:school/calendar` | 传回预览，核对版本、周数与补课日期后发布 |
| `GET /schools/:school/workload` | 学校教务查看全校工作量与账目，学院教务限本院。只读账号无权访问 |
| `GET /me/workload` | 教师查看本人的授课、代入、代出和本人代课的结算记录 |
| `POST /schools/:school/workload/settle` | 校教务提交 `revision`、`cover_ids`、`minutes_per_hour`、`rate_cents`，单价单位为分 |
| `POST /schools/:school/workload/reverse` | 校教务提交 `revision`、`settlement_id` 和必填的 `reason` 冲销一笔记录 |

提交教师申请时，网页附带 `calendar_version`，未设置校历时为 0。新申请的 `stages` 数组列出各院处理状态，只有已通过或跳过的节点允许进入终审。日期、课表或审批状态变化时返回 409。校历草稿的 `start_date` 为首周周一，日期使用 `YYYY-MM-DD`，首版示例如下。

```json
{
  "name": "2027 春季学期",
  "start_date": "2027-03-01",
  "weeks": 8,
  "version": 0,
  "holidays": [{ "name": "校庆假期", "start_date": "2027-03-15", "end_date": "2027-03-15" }],
  "makeups": [],
  "conflicts": []
}
```

手动补课在 `makeups` 中传入 `date`、`target` 和 `manual: true`，重新预览再保存。服务端重算匹配，不能通过修改预览清除冲突。工作量及结算字段见[工作量类型](../apps/web/src/features/workload/types.ts)。提交结算或冲销后重新读取报表，过期版本和重复结算返回 409。数据库会保留原结算快照与冲销经办记录。
