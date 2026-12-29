# 学校联网排课服务

v0.6.0 提供两种使用方式。Windows 桌面端默认离线，使用 SQLite。联网时，浏览器或桌面端通过 Go 服务访问 PostgreSQL。两边分别保存，不会自动同步。以下命令均从源码根目录执行。若使用预编译程序，请参照 [Windows 随包说明](windows.md)。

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

## 账号及数据范围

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
| `GET /schools`、`POST /schools`、`POST /schools/:school/departments` | 列出可访问的学校和学院，或新建机构 |
| `GET /schools/:school/joint` | 读取全校版本、教师和教室，原样复核当前安排。已有冲突时仍返回 200 和 `conflict`，可继续试排 |
| `POST /schools/:school/joint/preview` | 提交 `{"versions":[{"id":1,"version":9},{"id":2,"version":10},{"id":3,"version":null}],"optimize":true}`，包括所有空学院。省略 `optimize` 默认优先少调课，设为 true 优先改善师生体验。成功时返回方案及 `preview_id` |
| `POST /schools/:school/joint/apply` | 提交 `{"preview_id":"…"}`，复核试排中的原始安排，统一保存并返回全校快照 |
| `GET /users`、`POST /users`、`POST /users/role` | 管理员查看账号、新建账号及调整角色 |
| `GET /sample` | 返回仅供预览的示例方案 |
| `GET /departments/:id/history`、`GET /departments/:id/plans/:version` | 查看版本列表，按编号或 latest 加载并复核原课表 |
| `POST /departments/:id/jobs`、`GET /departments/:id/jobs/:job` | 提交 school、previous、base_version，返回任务编号，按编号查询状态与结果 |
| `POST /departments/:id/inspect` | 按 school、assignments 试算规则，不调整课程 |
| `POST /departments/:id/restore` | 提交 school、assignments、base_version，复核通过后原样恢复 |
| `POST /departments/:id/workbook/export`、`POST /departments/:id/workbook/import` | 发送包含 school 的 JSON 下载模板，或发送原始 XLSX 文件内容获取预览 |

全校接口同步返回结果。试排仅限发起账号在原学校使用，有效期 15 分钟，每人每校最多保留 5 份。提交时会在同一事务中锁定账号和学校，校验预览、学校的学院名单与各院版本，保存有变动的课表并清除本校其他预览。若某院写入失败，所有写入一起回滚。只读账号尝试写入返回 403，预览失效或版本变化返回 409，联合试排或提交复核失败返回 422。

单院排课任务经 PostgreSQL 队列领取，状态依次为 `queued`、`running` 和 `succeeded` 或 `failed`。Go 通过标准输入向 `plan --request` 发送一个 JSON 对象，Rust 执行求解、试算或复核。单次引擎调用最长 20 秒。每个学院最多同时积压 8 份任务，保留最近 30 个已结束的任务结果。进程异常退出后，领取超过一分钟的任务可重新领取，最多尝试三次。

提交时使用当前版本作为 `base_version`，新学院使用 `null`。写入前再次核对版本与权限，任务结果和新课表在同一事务中提交。若其他人已保存新版，旧任务会报告冲突。请先备份草稿，再重新打开学院核对新课表。客户端断网或退出登录不会自动取消已提交的任务。

## 回归验证

Windows 安装好上述依赖后执行以下命令。测试会启动独立的临时 PostgreSQL 容器，在随机命名的测试数据库架构内运行 API 和浏览器测试，结束后自动关闭。

```powershell
pnpm exec playwright-core install --only-shell chromium
pnpm test:server
```

已有测试数据库时，先构建 React 和 Rust 命令行并安装测试浏览器，再将 `TEST_DATABASE_URL` 指向专用测试库，设置 `SCHEDULER_TEST_UI=1`，运行 `go -C apps/server test -count=1 -v ./...`。未设置测试库时会跳过数据库集成测试。单独验证 Excel 转换可运行 `go -C apps/server test ./internal/workbook`。
