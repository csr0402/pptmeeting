# 一鍵啟動：開伺服器 → 開 cloudflared 通道 → 用通道網址打開瀏覽器。
# 由專案根目錄的「啟動會議.cmd」呼叫。關掉這個視窗或按 Enter，伺服器和通道會一起關掉。
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$Host.UI.RawUI.WindowTitle = '手勢簡報會議'
Set-Location (Split-Path $PSScriptRoot)
$port = 3000
$procs = @()

function Stop-All { foreach ($p in $script:procs) { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } } }
function Exit-WithMessage($msg) { Write-Host "`n$msg" -ForegroundColor Red; Stop-All; Read-Host '按 Enter 關閉'; exit 1 }
function Test-Port { $c = New-Object Net.Sockets.TcpClient; try { $c.Connect('127.0.0.1', $port); $true } catch { $false } finally { $c.Close() } }

try {
  # 1. Node.js 與套件
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Exit-WithMessage '找不到 Node.js，請先安裝：https://nodejs.org/' }
  if (-not (Test-Path node_modules)) {
    Write-Host '第一次執行，安裝套件中…'
    npm install
    if ($LASTEXITCODE) { Exit-WithMessage 'npm install 失敗' }
  }

  # 2. 伺服器（已經開著就沿用）
  $logDir = Join-Path $env:TEMP 'pptmeeting'
  New-Item -ItemType Directory -Force $logDir | Out-Null
  if (Test-Port) {
    Write-Host "伺服器已經在 $port 執行，直接沿用"
  } else {
    Write-Host '啟動伺服器…'
    $procs += Start-Process node -ArgumentList 'server.js' -NoNewWindow -PassThru `
      -RedirectStandardOutput "$logDir\server.log" -RedirectStandardError "$logDir\server-err.log"
    for ($i = 0; -not (Test-Port); $i++) {
      if ($procs[-1].HasExited -or $i -ge 60) { Exit-WithMessage "伺服器啟動失敗，請看 $logDir\server-err.log" }
      Start-Sleep -Milliseconds 250
    }
  }

  # 3. cloudflared 通道（沒裝就只開本機網址）
  $cf = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
  if (-not $cf -and (Test-Path "${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe")) { $cf = "${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe" }
  if (-not $cf) {
    Write-Host '沒有安裝 cloudflared，只能在這台電腦使用。要讓別台電腦加入，請安裝：winget install --source winget Cloudflare.cloudflared' -ForegroundColor Yellow
    $url = "http://localhost:$port/"
  } else {
    $env:GODEBUG = 'netdns=go' # Windows 名稱解析偶爾卡住，改用 Go 內建的
    $url = $null
    for ($try = 1; -not $url -and $try -le 3; $try++) {
      Write-Host "建立通道中…（第 $try 次）"
      $log = "$logDir\cloudflared-$try.log"
      $tunnel = Start-Process $cf -ArgumentList 'tunnel', '--url', "http://127.0.0.1:$port", '--metrics', '127.0.0.1:0' `
        -NoNewWindow -PassThru -RedirectStandardError $log -RedirectStandardOutput "$log.out"
      $procs += $tunnel
      for ($i = 0; $i -lt 90 -and -not $tunnel.HasExited; $i++) { # 最多等 45 秒
        Start-Sleep -Milliseconds 500
        $text = Get-Content $log -Raw -ErrorAction SilentlyContinue
        $found = [regex]::Match("$text", 'https://[a-z0-9-]+\.trycloudflare\.com')
        if ($found.Success -and "$text" -match 'Registered tunnel connection') { $url = $found.Value + '/'; break }
      }
      if (-not $url) { Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue }
    }
    if (-not $url) { Exit-WithMessage "通道建立失敗（可能是網路擋住），可以換手機熱點再試。記錄在 $logDir" }
    Start-Sleep -Seconds 2 # 新網址剛建立時要一下子才連得到
  }

  # 4. 開瀏覽器
  Start-Process $url
  Write-Host ''
  Write-Host '  ✅ 準備好了！瀏覽器已打開（這是你自己用的網址，不要傳給別人）：' -ForegroundColor Green
  Write-Host "     $url" -ForegroundColor Cyan
  Write-Host ''
  Write-Host '  接下來：上傳簡報 → 按「建立會議」→ 用畫面上的 QR code 或「複製連結」邀請別人' -ForegroundColor Yellow
  Write-Host '  （別人要用會議連結 …/?room=xxxx 才進得來，只開上面的網址會變成新的空房間）'
  Write-Host ''
  Read-Host '會議結束後按 Enter（或直接關掉這個視窗），伺服器和通道會一起關閉'
} finally {
  Stop-All
}
