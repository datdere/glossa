# Starts each portable build, waits, then writes down its process tree, its top-level
# windows (visible? minimised? where?) and a screenshot. Output goes to ./diag.
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices; using System.Collections.Generic;
public static class Win {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  public static List<string> List(uint[] pids) {
    var o = new List<string>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (Array.IndexOf(pids, p) >= 0) {
        var t = new StringBuilder(256); GetWindowText(h, t, 256);
        var c = new StringBuilder(256); GetClassName(h, c, 256);
        RECT r; GetWindowRect(h, out r);
        o.Add(String.Format("pid={0} visible={1} minimised={2} class={3} title='{4}' rect=({5},{6})-({7},{8})",
          p, IsWindowVisible(h), IsIconic(h), c, t, r.L, r.T, r.R, r.B));
      }
      return true;
    }, IntPtr.Zero);
    return o;
  }
}
"@

function Tree([int]$root) {
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, WorkingSetSize, CommandLine
  $keep = @($root); $grew = $true
  while ($grew) { $grew = $false; foreach ($p in $all) { if ($keep -contains $p.ParentProcessId -and -not ($keep -contains $p.ProcessId)) { $keep += $p.ProcessId; $grew = $true } } }
  $all | Where-Object { $keep -contains $_.ProcessId }
}

function Shot($file) {
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
  $bmp.Save($file); $g.Dispose(); $bmp.Dispose()
}

$report = @()
$report += "OS: " + (Get-CimInstance Win32_OperatingSystem).Caption + " " + [Environment]::OSVersion.Version
$wv = Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue
$report += "WebView2 runtime: " + $wv.pv
$report += "Screen: " + [System.Windows.Forms.SystemInformation]::VirtualScreen

function Inspect($name, $p, $wait) {
  $script:report += ""; $script:report += "===== $name (after $wait s) ====="
  $tree = Tree $p.Id
  $script:report += "alive: " + (-not $p.HasExited)
  $script:report += ($tree | Format-Table ProcessId, ParentProcessId, Name, @{n='MB';e={[int]($_.WorkingSetSize/1MB)}} -AutoSize | Out-String -Width 200)
  $pids = [uint32[]]@($tree | ForEach-Object { [uint32]$_.ProcessId })
  $script:report += [Win]::List($pids) | Where-Object { $_ -match 'Tauri Window' }
  Shot "diag\shot-$name-$wait.png"
}
function Orphans() {
  $all = Get-CimInstance Win32_Process
  $ids = $all.ProcessId
  $o = $all | Where-Object { $_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine -match 'app.glossa.editor' }
  "webview2 processes using Glossa's profile: " + @($o).Count + " (parents: " + (($o | ForEach-Object { $_.ParentProcessId }) -join ',') + ")"
}
$exe = (Resolve-Path 'bin\Glossa_0.6.0_portable.exe').Path
$cfg = Join-Path $env:APPDATA 'app.glossa.editor'
New-Item -ItemType Directory -Force $cfg | Out-Null

# A: last session points at a file on an unreachable network share
'{"files":["\\\\10.255.255.1\\share\\memo.md","C:\\Windows\\win.ini"],"active":"C:\\Windows\\win.ini"}' | Set-Content -Encoding utf8 (Join-Path $cfg 'session.json')
$p = Start-Process -FilePath $exe -PassThru
Start-Sleep -Seconds 6;  Inspect 'A-unreachable-share' $p 6
Start-Sleep -Seconds 20; Inspect 'A-unreachable-share' $p 26
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; Start-Sleep 3
$report += Orphans
Get-Process msedgewebview2 -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2
Remove-Item (Join-Path $cfg 'session.json') -ErrorAction SilentlyContinue

# B: the app is killed but its WebView2 processes stay behind; then the user starts it again
$p = Start-Process -FilePath $exe -PassThru
Start-Sleep -Seconds 8
Stop-Process -Id $p.Id -Force
Start-Sleep -Seconds 2
$report += ""; $report += "after killing only the app: " + (Orphans)
$p2 = Start-Process -FilePath $exe -PassThru
Start-Sleep -Seconds 12; Inspect 'B-after-orphans' $p2 12
$report += Orphans

# C: normal close via the window: does everything go away?
$p2.CloseMainWindow() | Out-Null; Start-Sleep 4
$report += ""; $report += "===== C normal close ====="
$report += "app exited: " + $p2.HasExited
$report += Orphans
$cfg = Join-Path $env:APPDATA 'app.glossa.editor'
$report += ""; $report += "config folder: $cfg"
$report += (Get-ChildItem $cfg -Recurse -ErrorAction SilentlyContinue | Select-Object FullName, Length | Out-String -Width 200)
$report += (Get-Content (Join-Path $cfg 'session.json') -ErrorAction SilentlyContinue)
$report | Set-Content -Encoding utf8 diag\report.txt
Get-Content diag\report.txt
