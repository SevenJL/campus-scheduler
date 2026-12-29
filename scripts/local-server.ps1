#Requires -Version 7.3
# Windows developer launcher. PostgreSQL is bound to an ephemeral loopback port.
param([switch]$Check)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (-not $IsWindows) { throw 'Use the manual startup steps in docs/server.md on Linux or macOS.' }
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
if ($env:PROCESSOR_ARCHITECTURE -eq 'AMD64') { $env:GOARCH = 'amd64' }
pnpm build:server

# Test runs never reuse the saved password, database or persistent volume.
$suffix = [guid]::NewGuid().ToString('N').Substring(0,12)
$pass = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
if (-not $Check) {
    $state = Join-Path $env:LOCALAPPDATA 'local.zhixu.server'
    New-Item -ItemType Directory -Force -Path $state | Out-Null
    $settings = Join-Path $state 'postgres.json'
    if (Test-Path -LiteralPath $settings) {
        $saved = Get-Content -Raw -LiteralPath $settings | ConvertFrom-Json
        $suffix = $saved.suffix
        $pass = ConvertTo-SecureString $saved.secret | ConvertFrom-SecureString -AsPlainText
        if ($suffix -notmatch '^[0-9a-f]{12}$' -or $pass -notmatch '^[A-F0-9]{64}$') {
            throw 'Invalid database configuration. Check the local server settings.'
        }
    } else {
        $secret = ConvertTo-SecureString $pass -AsPlainText -Force | ConvertFrom-SecureString
        @{suffix=$suffix; secret=$secret} | ConvertTo-Json | Set-Content -LiteralPath $settings
    }
}
$name = "zhixu-pg-$suffix"
$volume = "zhixu-data-$suffix"
$container = $null
try {
    $flags = @('run','--rm','--detach','--name',$name,'--publish','127.0.0.1::5432',
        '--env','POSTGRES_PASSWORD','--env','POSTGRES_DB=campus')
    if (-not $Check) { $flags += @('--mount',"type=volume,source=$volume,target=/var/lib/postgresql/data") }
    $env:POSTGRES_PASSWORD = $pass
    $container = docker @flags postgres:16-alpine
    if ($container -notmatch '^[a-f0-9]{64}$') { throw "Could not start PostgreSQL $name" }
    Remove-Item Env:POSTGRES_PASSWORD
    $ready = $false
    for ($i=0; $i -lt 60; $i++) {
        if ((docker inspect --format '{{.State.Running}}' $container) -ne 'true') { break }
        if (docker exec $container sh -c 'pg_isready -h 127.0.0.1 -U postgres -d campus -q && echo ready || true') {
            $ready = $true
            break
        }
        Start-Sleep -Milliseconds 500
    }
    if (-not $ready) { throw 'PostgreSQL startup timed out' }
    $address = docker port $container 5432/tcp
    if ($address -notmatch '^127\.0\.0\.1:\d+$') { throw 'Unexpected PostgreSQL binding' }
    $connection = "postgresql://postgres:$pass@$address/campus?sslmode=disable"
    if ($Check) {
        $env:TEST_DATABASE_URL = $connection
        $env:SCHEDULER_TEST_UI = '1'
        go -C apps/server test -count=1 -v ./...
    } else {
        $env:DATABASE_URL = $connection
        $exists = docker exec $container psql -U postgres -d campus -Atc "select to_regclass('public.accounts') is not null"
        if ($exists -ne 't' -and -not $env:SCHEDULER_ADMIN_PASSWORD) {
            $env:SCHEDULER_ADMIN_PASSWORD = Read-Host '设置 admin 初始密码（至少 10 个字符，至多 72 字节）' -AsSecureString |
                ConvertFrom-SecureString -AsPlainText
        }
        Write-Host "本机 PostgreSQL 容器 $name，数据卷 $volume。按 Ctrl+C 停止服务。"
        & .\target\release\campus-server.exe
    }
} finally {
    if ($container -match '^[a-f0-9]{64}$') { docker stop $container | Out-Null }
}
