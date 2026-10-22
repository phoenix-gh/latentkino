$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
New-Item -ItemType Directory -Force -Path '.cache' | Out-Null
# Run this script through the existing Windows Explorer desktop shell.
# Children launched directly from the Codex MSIX environment can see a redirected AppData copy.
& npm.cmd start *> '.cache/dev-desktop.log'
