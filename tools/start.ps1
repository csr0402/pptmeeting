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
    Write-Host "伺服器已經在 $port 執行，直接沿用（如果是另一個啟動視窗開的，那個視窗關掉伺服器就會停）" -ForegroundColor Yellow
  } else {
    Write-Host '啟動伺服器…'
    $procs += Start-Process node -ArgumentList 'server.js' -NoNewWindow -PassThru `
      -RedirectStandardOutput "$logDir\server.log" -RedirectStandardError "$logDir\server-err.log"
    for ($i = 0; -not (Test-Port); $i++) {
      if ($procs[-1].HasExited -or $i -ge 60) { Exit-WithMessage "伺服器啟動失敗，請看 $logDir\server-err.log" }
      Start-Sleep -Milliseconds 250
    }
  }

  # 3. 對外通道：有 ngrok 用 ngrok 固定網址（幾秒就好）；沒有才用 cloudflared 免帳號通道
  $url = $null
  $env:GODEBUG = 'netdns=go' # ngrok、cloudflared 都是 Go 程式，Windows 名稱解析偶爾卡住，改用 Go 內建的
  $ngrok = (Get-Command ngrok -ErrorAction SilentlyContinue).Source
  if (-not $ngrok -and (Test-Path "$env:LOCALAPPDATA\Microsoft\WinGet\Links\ngrok.exe")) { $ngrok = "$env:LOCALAPPDATA\Microsoft\WinGet\Links\ngrok.exe" }
  if ($ngrok) {
    $domainFile = Join-Path $PSScriptRoot 'ngrok-domain.txt'
    if (-not (Test-Path $domainFile)) {
      $d = Read-Host '第一次使用 ngrok：貼上你在 ngrok 後台 Domains 領到的固定網址（例如 xxx.ngrok-free.app）'
      Set-Content $domainFile ($d.Trim() -replace '^https?://', '' -replace '/.*$', '') -Encoding ascii
    }
    $domain = (Get-Content $domainFile -Raw).Trim()
    Write-Host "建立 ngrok 通道（$domain）…"
    $tunnel = Start-Process $ngrok -ArgumentList 'http', "--domain=$domain", "127.0.0.1:$port", '--log', 'stdout' `
      -NoNewWindow -PassThru -RedirectStandardOutput "$logDir\ngrok.log" -RedirectStandardError "$logDir\ngrok-err.log"
    $procs += $tunnel
    for ($i = 0; $i -lt 60 -and -not $url -and -not $tunnel.HasExited; $i++) { # 最多 30 秒
      Start-Sleep -Milliseconds 500
      try { $url = ((Invoke-RestMethod http://127.0.0.1:4040/api/tunnels -TimeoutSec 2).tunnels | Where-Object public_url -like 'https://*' | Select-Object -First 1).public_url } catch {}
    }
    if ($url) { $url += '/' }
    else {
      Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue
      $why = (Get-Content "$logDir\ngrok-err.log", "$logDir\ngrok.log" -ErrorAction SilentlyContinue | Select-String 'ERROR:  \S|lvl=eror' | Select-Object -First 1).Line
      Write-Host "ngrok 沒有啟動成功，改試 Cloudflare。原因：$why" -ForegroundColor Yellow
      if ($why -match 'too old') { Write-Host '  → ngrok 版本太舊，請在 PowerShell 執行：ngrok update' -ForegroundColor Yellow }
      elseif ($why -match 'certificate') { Write-Host '  → 防毒軟體（例如 Avast）攔截了 ngrok 的連線，請把 ngrok.exe 加入例外' -ForegroundColor Yellow }
    }
  }
  $cf = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
  if (-not $cf -and (Test-Path "${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe")) { $cf = "${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe" }
  if ($url) { }
  elseif (-not $cf) {
    Write-Host '沒有安裝 cloudflared，只能在這台電腦使用。要讓別台電腦加入，請安裝：winget install --source winget Cloudflare.cloudflared' -ForegroundColor Yellow
    $url = "http://localhost:$port/"
  } else {
    $url = $null
    for ($try = 1; -not $url -and $try -le 1; $try++) { # 只試一次，整段控制在 30 秒內
      Write-Host "建立通道中…（第 $try 次）"
      $log = "$logDir\cloudflared-$try.log"
      $tunnel = Start-Process $cf -ArgumentList 'tunnel', '--url', "http://127.0.0.1:$port", '--metrics', '127.0.0.1:0' `
        -NoNewWindow -PassThru -RedirectStandardError $log -RedirectStandardOutput "$log.out"
      $procs += $tunnel
      for ($i = 0; $i -lt 30 -and -not $tunnel.HasExited; $i++) { # 最多等 15 秒
        Start-Sleep -Milliseconds 500
        $text = Get-Content $log -Raw -ErrorAction SilentlyContinue
        $found = [regex]::Match("$text", 'https://[a-z0-9-]+\.trycloudflare\.com')
        if ($found.Success -and "$text" -match 'Registered tunnel connection') { $url = $found.Value + '/'; break }
      }
      # 等 Cloudflare 把新網址的 DNS 發佈出去才開瀏覽器；太早開，瀏覽器會記住「找不到」一陣子。
      # 問 1.1.1.1 而不是本機 DNS，本機才不會先快取到「不存在」
      if ($url) {
        $host_ = ([uri]$url).Host
        $ok = $false; $start = Get-Date
        while (-not $ok -and ((Get-Date) - $start).TotalSeconds -lt 15) {
          try { $ok = [bool](Resolve-DnsName $host_ -Server 1.1.1.1 -DnsOnly -QuickTimeout -ErrorAction Stop | Where-Object IPAddress) }
          catch { Write-Host -NoNewline "`r等待網址生效…已等 $([int]((Get-Date) - $start).TotalSeconds) 秒（最多 15 秒）"; Start-Sleep -Seconds 1 }
        }
        Write-Host ''
        if (-not $ok) { Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue; break } # Cloudflare 免帳號通道有時要好幾分鐘才生效，不等了，改開本機
      }
      if (-not $url) { Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue }
    }
    if ($url -and -not $ok) { $url = $null }
    if (-not $url) {
      $lan = (Get-NetIPAddress -AddressFamily IPv4 -PrefixOrigin Dhcp -ErrorAction SilentlyContinue | Select-Object -First 1).IPAddress
      Write-Host "`nCloudflare 通道沒有在時間內生效（免帳號通道有時很慢），先開本機網址。要穩定對外連線請改用 ngrok（見 README）。記錄在 $logDir" -ForegroundColor Red
      Write-Host "先在同一個 Wi-Fi 測試：這台開 http://localhost:$port/ 建立會議，手機開 http://${lan}:$port/?room=會議代碼（手機只能看，不能開鏡頭）" -ForegroundColor Yellow
      $url = "http://localhost:$port/"
    }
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
