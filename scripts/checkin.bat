@echo off
rem ============================================================
rem WorkBuddy 每日积分签到 - 一键启动器（Windows）
rem 双击本文件即可签到；也可被计划任务/自动化调用。
rem 退出码：0=成功或今日已签，1=失败
rem ============================================================
chcp 65001 >nul 2>&1
setlocal enabledelayedexpansion

set "SCRIPT=%~dp0wb_checkin.js"
set "NODE="

rem 1) 优先用 PATH 里的 node
for /f "delims=" %%N in ('where node 2^>nul') do if not defined NODE set "NODE=%%N"

rem 2) 回退到 WorkBuddy 托管运行时（取版本目录中排序最后的那个）
if not defined NODE (
  set "NODE_ROOT=%USERPROFILE%\.workbuddy\binaries\node\versions"
  for /f "delims=" %%D in ('dir /b /ad /o-n "!NODE_ROOT!" 2^>nul') do (
    if not defined NODE if exist "!NODE_ROOT!\%%D\node.exe" set "NODE=!NODE_ROOT!\%%D\node.exe"
  )
)

if not defined NODE (
  echo 失败：未找到可用的 node.exe，请安装 Node.js 或检查 WorkBuddy 运行时目录
  if not defined AUTOMATION pause
  exit /b 1
)

set "WB_CHECKIN_LOG_DIR=%~dp0..\logs"
"!NODE!" "!SCRIPT!" %*
set "RC=%errorlevel%"

echo.
if "%RC%"=="0" (echo 结果：签到完成或今日已签到) else (echo 结果：签到失败，请查看上方原因)
echo 退出码 %RC%（0=已签到或成功，1=失败）
if not defined AUTOMATION pause
endlocal & exit /b %RC%
