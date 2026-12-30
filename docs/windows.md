# 知序排课 · Windows x64 使用说明

**v0.10.0**新增[多级审批、学院权限、学期校历、假日补课和代课结算](term.md)，包含[个人门户](portal.md)和[临时调课](temporary.md)。请先使用 `SHA256SUMS.txt` 校验压缩包，再完整解压。新功能需要启动下方的学校工作区。已有服务升级前请先[备份和检查数据库权限](server.md)。

## 获取 v0.10.0 正式版

从 [GitHub 发布页](https://github.com/SevenJL/campus-scheduler/releases/tag/v0.10.0)下载 `campus-scheduler-v0.10.0-windows-x64.zip` 和 `SHA256SUMS.txt`。压缩包包含未签名的 Windows x64 程序。可以在下载目录用 PowerShell 计算 SHA-256，与校验文件核对。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\campus-scheduler-v0.10.0-windows-x64.zip
Get-Content -LiteralPath .\SHA256SUMS.txt
```

## 在本机排课

完整解压后双击 `campus-scheduler.exe`。桌面程序依赖 Microsoft Edge WebView2 运行时。首次启动会加载虚构示例，可直接在「基础数据」编辑或在「排课数据」导入配置。使用离线模式无需数据库服务、账号或编译工具。

离线历史保存在 `%LOCALAPPDATA%\local.zhixu.timetable\schedule.sqlite3`，与 v0.2 共用。升级前请关闭应用并备份整个数据目录。请勿将真实课表、学生编号或数据库提交到公开仓库。

## 试用联合排课

在解压目录打开 PowerShell。下面的命令把两个学院的虚构数据交给 Rust 引擎求解，生成全校报告和分院课表。它不会修改本机已保存的课表。

```powershell
.\plan.exe --joint .\examples\students\humanities.json .\examples\students\data.json
```

## 启动学校工作区

使用预编译的 Go 服务需要单独准备 PostgreSQL 16 数据库。请设置有权创建表、索引和序列的数据库账号。首次启动管理员名为 `admin`，口令去除首尾空白后至少 10 个字符，UTF-8 编码不超过 72 字节。后续启动可省略管理员密码。

在解压目录打开 PowerShell 7，执行以下命令。请保留 `web` 文件夹及 `plan.exe`。

```powershell
$env:DATABASE_URL = Read-Host 'PostgreSQL 连接字符串' -MaskInput
$env:SCHEDULER_ADMIN_PASSWORD = Read-Host '首次启动的管理员密码' -MaskInput
$env:SCHEDULER_ENGINE = (Resolve-Path -LiteralPath .\plan.exe).Path
$env:SCHEDULER_WEB = (Resolve-Path -LiteralPath .\web).Path
.\campus-server.exe
```

服务启动后用浏览器打开 [本机学校工作区](http://127.0.0.1:8790)，或在桌面端点击「联网」。按 Ctrl+C 停止服务，关闭用于启动的 PowerShell 窗口。联网与离线数据分别保存。请先保存学院课表，再为师生创建教师或学生个人账号。学校只读账号可以查看全校学生名册，请只分配给有权限的教务人员。

[操作指南](guide.md) · [学院会签与代课结算](term.md) · [联合排课](joint.md) · [学生选课](students.md) · [跨院补退选](enrollment-changes.md) · [Excel 工作簿](workbook.md) · [服务端和部署](server.md)
