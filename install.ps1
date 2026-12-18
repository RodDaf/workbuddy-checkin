<#
  WorkBuddy 签到助手 一键安装（Windows）

  本地运行：
    powershell -ExecutionPolicy Bypass -File .\install.ps1
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall -RemoveFiles
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -UpdateTriggers

  远程一行：
    irm https://raw.githubusercontent.com/RodDaf/workbuddy-checkin/main/install.ps1 | iex

  说明：
    - 把技能文件安装到 %USERPROFILE%\.workbuddy\skills\workbuddy-checkin
    - 注册两个计划任务（当前用户登录态下运行，经 wscript 隐藏窗口，无黑窗口）
    - 安装完自动跑一次 firstrun.js 做首次自检并展示时间/日志/推送状态
    - 不会删除用户自己的 config\notify.json、config\schedule.json、logs、reports
#>
param(
  [switch]$Uninstall,
  [switch]$RemoveFiles,
  [switch]$UpdateTriggers,
  [switch]$NoFirstRun,
  [switch]$SkipTasks,
  [string]$TaskPrefix = "WorkBuddy",
  [string]$SkillDir = "",
  [string]$ZipUrl = "https://github.com/RodDaf/workbuddy-checkin/archive/refs/heads/main.zip"
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
try {
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [Console]::OutputEncoding = $utf8
  $OutputEncoding = $utf8
} catch { }

$DefaultDir = Join-Path $env:USERPROFILE ".workbuddy\skills\workbuddy-checkin"
$Target = if ($SkillDir) { $SkillDir } else { $DefaultDir }
$DailyTask = $TaskPrefix + "DailyAuto"
$TravelTask = $TaskPrefix + "BuddyTravel"

function Find-Node {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { return $cmd.Source }
  $root = Join-Path $env:USERPROFILE ".workbuddy\binaries\node\versions"
  if (Test-Path $root) {
    $dir = Get-ChildItem -Directory $root | Sort-Object Name -Descending | Select-Object -First 1
    if ($dir) {
      $exe = Join-Path $dir.FullName "node.exe"
      if (Test-Path $exe) { return $exe }
    }
  }
  return $null
}

function Get-Schedule {
  $default = @{ checkinTimes = @("08:00", "17:30"); summaryAt = "17:30"; travelIntervalMinutes = 5 }
  $p = Join-Path $Target "config\schedule.json"
  if (-not (Test-Path -LiteralPath $p)) { return $default }
  try {
    $j = Get-Content -LiteralPath $p -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {
    Write-Host "警告：config\schedule.json 解析失败，使用默认时间"
    return $default
  }
  $times = @()
  if ($j.checkinTimes) {
    foreach ($t in @($j.checkinTimes)) {
      if (([string]$t) -match '^([01]\d|2[0-3]):[0-5]\d$') { $times += [string]$t }
    }
  }
  $times = @($times | Select-Object -Unique | Sort-Object)
  if ($times.Count -eq 0) { $times = $default.checkinTimes }

  $summary = "17:30"
  if ($j.summaryAt -and (([string]$j.summaryAt) -match '^([01]\d|2[0-3]):[0-5]\d$')) { $summary = [string]$j.summaryAt }

  $interval = 5
  if ($j.travelIntervalMinutes) {
    $n = [int]$j.travelIntervalMinutes
    if ($n -ge 1 -and $n -le 1440) { $interval = $n }
  }
  return @{ checkinTimes = $times; summaryAt = $summary; travelIntervalMinutes = $interval }
}

function New-NodeAction([string]$scriptPath) {
  $node = Find-Node
  $vbs = Join-Path $Target "scripts\run_hidden.vbs"
  $wscript = Join-Path $env:SystemRoot "System32\wscript.exe"
  if ((Test-Path -LiteralPath $vbs) -and (Test-Path -LiteralPath $wscript)) {
    return New-ScheduledTaskAction -Execute $wscript -Argument ('//B //Nologo "' + $vbs + '" "' + $node + '" "' + $scriptPath + '"')
  }
  return New-ScheduledTaskAction -Execute $node -Argument ('"' + $scriptPath + '"')
}

function Register-Tasks {
  $node = Find-Node
  if (-not $node) { throw "未找到 Node.js（WorkBuddy 自带运行时或系统安装均可）" }
  $s = Get-Schedule

  $all = @()
  foreach ($t in $s.checkinTimes) { $all += $t }
  $all += $s.summaryAt
  $all = @($all | Select-Object -Unique | Sort-Object)

  $triggers = @()
  foreach ($t in $all) {
    $dt = [DateTime]::ParseExact($t, "HH:mm", [Globalization.CultureInfo]::InvariantCulture)
    $triggers += New-ScheduledTaskTrigger -Daily -At $dt
  }
  # LogonType Interactive：无需管理员权限即可为当前用户注册；只在该用户已登录时运行
  # （WorkBuddy 桌面端本身也要求已登录运行）。窗口由 wscript 包装隐藏。
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -MultipleInstances IgnoreNew

  $daily = Join-Path $Target "scripts\wb_daily.js"
  $travel = Join-Path $Target "scripts\wb_travel.js"
  $a1 = New-NodeAction $daily
  Register-ScheduledTask -TaskName $DailyTask -Trigger $triggers -Action $a1 -Principal $principal -Settings $settings -Force | Out-Null

  $t3 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $s.travelIntervalMinutes) -RepetitionDuration (New-TimeSpan -Days 3650)
  $a2 = New-NodeAction $travel
  Register-ScheduledTask -TaskName $TravelTask -Trigger $t3 -Action $a2 -Principal $principal -Settings $settings -Force | Out-Null

  Write-Host ("  " + $DailyTask + " ：每天 " + ($all -join " / ") + " 巡检")
  Write-Host ("  " + $TravelTask + " ：每 " + $s.travelIntervalMinutes + " 分钟判断派喵")
}

function Copy-Tree([string]$From, [string]$To, [string[]]$SkipTop) {
  New-Item -ItemType Directory -Force -Path $To | Out-Null
  foreach ($item in Get-ChildItem -LiteralPath $From -Force) {
    if ($SkipTop -contains $item.Name) { continue }
    $dst = Join-Path $To $item.Name
    if ($item.PSIsContainer) {
      if ($item.Name -eq "config") {
        New-Item -ItemType Directory -Force -Path $dst | Out-Null
        foreach ($f in Get-ChildItem -LiteralPath $item.FullName -File -Force) {
          if (@("notify.json", "schedule.json") -contains $f.Name) { continue }
          $fdst = Join-Path $dst $f.Name
          Copy-Item -LiteralPath $f.FullName -Destination $fdst -Force
        }
      } else {
        Copy-Tree -From $item.FullName -To $dst -SkipTop @()
      }
    } else {
      Copy-Item -LiteralPath $item.FullName -Destination $dst -Force
    }
  }
}

# ─────────────── 卸载 ───────────────
if ($Uninstall) {
  foreach ($n in @($DailyTask, $TravelTask)) {
    $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
    if ($t) {
      Unregister-ScheduledTask -TaskName $n -Confirm:$false
      Write-Host "已移除计划任务：$n"
    } else {
      Write-Host "未找到计划任务：$n"
    }
  }
  if ($RemoveFiles) {
    if (Test-Path -LiteralPath $Target) {
      Remove-Item -LiteralPath $Target -Recurse -Force
      Write-Host "已删除技能目录：$Target"
    } else {
      Write-Host "技能目录不存在：$Target"
    }
  } else {
    Write-Host "技能目录与配置已保留：$Target"
    Write-Host "要连目录一起删：... -Uninstall -RemoveFiles"
  }
  exit 0
}

# ─────────────── 只按 schedule.json 重注册任务 ───────────────
if ($UpdateTriggers) {
  $daily = Join-Path $Target "scripts\wb_daily.js"
  if (-not (Test-Path -LiteralPath $daily)) {
    throw "未找到已安装的技能目录：$Target（请先安装）"
  }
  $cfgDir = Join-Path $Target "config"
  $sched = Join-Path $cfgDir "schedule.json"
  if (-not (Test-Path -LiteralPath $sched)) {
    $ex = Join-Path $cfgDir "schedule.example.json"
    if (Test-Path -LiteralPath $ex) { Copy-Item -LiteralPath $ex -Destination $sched -Force }
  }
  Write-Host "按 schedule.json 重新注册计划任务..."
  Register-Tasks
  exit 0
}

# ─────────────── 安装 ───────────────
if (-not (Test-Path -LiteralPath (Join-Path $env:USERPROFILE ".workbuddy"))) {
  throw "未检测到 WorkBuddy（$env:USERPROFILE\.workbuddy）。请先安装并登录 WorkBuddy 桌面端。"
}

$LocalSrc = $null
if ($PSScriptRoot) {
  $cand = Join-Path $PSScriptRoot "scripts\wb_checkin.js"
  if (Test-Path -LiteralPath $cand) { $LocalSrc = $PSScriptRoot }
}

$work = $null
try {
  if ($LocalSrc) {
    $src = $LocalSrc
    Write-Host "从本地目录安装：$src"
  } else {
    $work = Join-Path $env:TEMP ("wb-checkin-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    $zip = Join-Path $work "repo.zip"
    Write-Host "正在从 GitHub 下载签到助手..."
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }
    Invoke-WebRequest -Uri $ZipUrl -OutFile $zip -UseBasicParsing
    Expand-Archive -Path $zip -DestinationPath $work -Force
    $found = Get-ChildItem -Directory -Path $work | Where-Object { Test-Path (Join-Path $_.FullName "scripts\wb_checkin.js") } | Select-Object -First 1
    if (-not $found) { throw "下载的压缩包内容不完整（找不到 scripts\wb_checkin.js）" }
    $src = $found.FullName
  }

  if ($src.TrimEnd("\") -ne $Target.TrimEnd("\")) {
    New-Item -ItemType Directory -Force -Path $Target | Out-Null
    Copy-Tree -From $src -To $Target -SkipTop @(".git", "logs", "reports", "node_modules")
    Write-Host "已把技能文件安装到：$Target"
  } else {
    Write-Host "已在技能目录内运行，跳过拷贝：$Target"
  }

  $cfgDir = Join-Path $Target "config"
  if (-not (Test-Path -LiteralPath (Join-Path $cfgDir "schedule.json"))) {
    $ex = Join-Path $cfgDir "schedule.example.json"
    if (Test-Path -LiteralPath $ex) { Copy-Item -LiteralPath $ex -Destination (Join-Path $cfgDir "schedule.json") -Force }
  }
  if (-not (Test-Path -LiteralPath (Join-Path $cfgDir "notify.json"))) {
    $ex = Join-Path $cfgDir "notify.example.json"
    if (Test-Path -LiteralPath $ex) { Copy-Item -LiteralPath $ex -Destination (Join-Path $cfgDir "notify.json") -Force }
  }

  $taskFailed = $false
  if (-not $SkipTasks) {
    Write-Host ""
    Write-Host "注册计划任务..."
    try {
      Register-Tasks
    } catch {
      $taskFailed = $true
      Write-Host ("⚠️ 注册计划任务失败：" + $_.Exception.Message)
      Write-Host "   请以管理员身份打开 PowerShell 后运行："
      Write-Host ('   powershell -ExecutionPolicy Bypass -File "' + (Join-Path $Target "install.ps1") + '" -UpdateTriggers')
    }
  }

  if (-not $NoFirstRun) {
    $node = Find-Node
    if (-not $node) { throw "未找到 Node.js（WorkBuddy 自带运行时或系统安装均可）" }
    Write-Host ""
    & $node (Join-Path $Target "scripts\firstrun.js")
  }

  Write-Host ""
  if ($taskFailed) {
    Write-Host "安装完成，但计划任务未注册成功（自动签到暂不会生效，按上面的提示处理）。"
    exit 1
  }
  Write-Host "安装完成。"
  Write-Host "技能目录：$Target"
  Write-Host "改时间：在技能目录运行 node scripts\set_schedule.js，或直接对 WorkBuddy 说「把签到时间改成 09:30」"
  exit 0
} finally {
  if ($work -and (Test-Path -LiteralPath $work)) {
    try { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue } catch { }
  }
}
