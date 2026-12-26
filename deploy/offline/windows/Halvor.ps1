# Opens Halvor in a window of its own, and stops it when that window is closed.
# The Desktop shortcut runs this without a console, so what goes wrong is shown
# in a message box.
$ErrorActionPreference = 'Stop'
$url = 'http://localhost:8080/login'
$profileDir = Join-Path $PSScriptRoot 'window'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
Add-Type -Namespace Win -Name Show -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int how);'

function Say([string]$Text) { [void][Windows.Forms.MessageBox]::Show($Text, 'Halvor', 'OK', 'Warning') }

$edge = @("${env:ProgramFiles(x86)}", $env:ProgramFiles, $env:LOCALAPPDATA) | Where-Object { $_ } |
  ForEach-Object { "$_\Microsoft\Edge\Application\msedge.exe", "$_\Google\Chrome\Application\chrome.exe" } |
  Sort-Object { $_ -notlike '*msedge*' } | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { Say 'Halvor needs Microsoft Edge or Google Chrome to show its window.'; exit 1 }
$edgeArgs = "--app=$url --user-data-dir=`"$profileDir`" --no-first-run --no-default-browser-check --disable-sync --disable-background-mode --window-size=1360,880"

# The browser that holds Halvor's own window, not the person's other windows.
function Get-Window {
  $exe = Split-Path $edge -Leaf
  Get-CimInstance Win32_Process -Filter "Name='$exe'" |
    Where-Object { $_.CommandLine -like "*$profileDir*" -and $_.CommandLine -notlike '*--type=*' } |
    ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } |
    Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
}
function Test-Ready { try { (Invoke-WebRequest -UseBasicParsing $url -TimeoutSec 4).StatusCode -eq 200 } catch { $false } }

# One launcher at a time. A second click brings up the window; a click while
# Halvor is still closing waits for that to end and then starts it again.
$lock = New-Object Threading.Mutex($false, 'Local\Halvor')
$mine = $false
for ($i = 0; $i -lt 90 -and -not $mine; $i++) {
  try { $mine = $lock.WaitOne(1000) } catch [Threading.AbandonedMutexException] { $mine = $true }
  if (-not $mine -and ($w = Get-Window)) {
    if ([Win.Show]::IsIconic($w.MainWindowHandle)) { [void][Win.Show]::ShowWindowAsync($w.MainWindowHandle, 9) } # 9 = restore
    [void](New-Object -ComObject WScript.Shell).AppActivate($w.Id)
    exit 0
  }
}
if (-not $mine) { exit 0 }

try {
  $form = New-Object Windows.Forms.Form -Property @{
    Text = 'Halvor'; ClientSize = '380,150'; FormBorderStyle = 'None'; StartPosition = 'CenterScreen'; BackColor = '#0F0E0D'
  }
  $icon = Join-Path $PSScriptRoot 'Halvor.ico'
  if (Test-Path $icon) { $form.Icon = New-Object Drawing.Icon $icon }
  $name = New-Object Windows.Forms.Label -Property @{ Text = 'Halvor'; ForeColor = 'White'; Font = 'Georgia, 24pt'; Dock = 'Top'; Height = 92; TextAlign = 'BottomCenter' }
  $note = New-Object Windows.Forms.Label -Property @{ Text = 'Starting'; ForeColor = '#A8A49D'; Font = 'Segoe UI, 10pt'; Dock = 'Fill'; TextAlign = 'TopCenter' }
  $form.Controls.Add($note); $form.Controls.Add($name)
  $form.Show()

  $halvor = Start-Process wsl.exe '-d Halvor -u root --cd / -- /usr/local/bin/halvor-up' -WindowStyle Hidden -PassThru
  $until = (Get-Date).AddMinutes(5); $asked = (Get-Date).AddYears(-1); $ready = $false
  while (-not $ready -and -not $halvor.HasExited -and (Get-Date) -lt $until) {
    [Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 100
    if (((Get-Date) - $asked).TotalSeconds -gt 1) { $ready = Test-Ready; $asked = Get-Date }
  }
  $form.Close()
  if (-not $ready) { Say 'Halvor could not start. Restart the computer and try again. Your data is safe.'; return }

  Start-Process $edge $edgeArgs
  for ($i = 0; $i -lt 60 -and -not (Get-Window); $i++) { Start-Sleep -Milliseconds 500 }
  $gone = 0
  while ($gone -lt 2) {
    Start-Sleep -Seconds 2
    if ($halvor.HasExited) { Say 'Halvor stopped by itself. Open it again from the Desktop. Your data is safe.'; break }
    if (Get-Window) { $gone = 0 } else { $gone++ }
  }
} catch {
  Say "Halvor could not open: $($_.Exception.Message)"
} finally {
  if ($halvor -and -not $halvor.HasExited) {
    # The database is closed properly before the machine goes to sleep.
    Start-Process wsl.exe '-d Halvor -u root --cd / -- /usr/local/bin/halvor-up stop' -WindowStyle Hidden -Wait
    [void]$halvor.WaitForExit(75000)
  }
  $lock.ReleaseMutex()
}
