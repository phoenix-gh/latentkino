param(
  [ValidateSet('Start', 'Restart', 'Stop', 'Status')]
  [string]$Action = 'Start'
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
New-Item -ItemType Directory -Force -Path '.cache' | Out-Null
# 从现有 Explorer 用户环境调用，避免 Codex MSIX 对用户数据目录的重定向。
# 重启和停止交给开发管理器；管理器等待应用内确认，不终止仍有草稿的进程。
[string[]]$npmArguments = switch ($Action) {
  'Restart' { @('run', 'dev:restart') }
  'Stop' { @('run', 'dev:stop') }
  'Status' { @('run', 'dev:status') }
  default { @('start') }
}
# 每次入口使用独立日志，避免长期 Start 占用文件后阻塞重启、查询或退出命令。
$logName = 'dev-desktop-{0}-{1}.log' -f $Action.ToLowerInvariant(), $PID
$logPath = Join-Path '.cache' $logName
& npm.cmd @npmArguments *>> $logPath
exit $LASTEXITCODE
