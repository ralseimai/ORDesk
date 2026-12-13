@echo off
rem Start ORDesk. Needs Bun (https://bun.sh).
setlocal
set "HERE=%~dp0"
if defined FREEBUFF_BUN (
  "%FREEBUFF_BUN%" run "%HERE%src\main.ts"
  exit /b
)
where bun >nul 2>nul
if errorlevel 1 (
  echo ORDesk needs Bun. Install it from https://bun.sh
  pause
  exit /b 1
)
bun run "%HERE%src\main.ts"
