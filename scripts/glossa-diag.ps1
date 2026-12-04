# Glossa diagnostics for Windows. Run it while Glossa is "running but has no window".
# It only reads: Glossa's own processes and windows, the WebView2 runtime version,
# Glossa's settings folder, and your screen layout. The report is saved to your Desktop.
#   powershell -ExecutionPolicy Bypass -File glossa-diag.ps1
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices; using System.Collections.Generic;
public static class GlossaWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
  public static List<string> List(uint[] pids) {
    var o = new List<string>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (Array.IndexOf(pids, p) >= 0) {
        var t = new StringBuilder(256); GetWindowText(h, t, 256);
        var c = new StringBuilder(256); GetClassName(h, c, 256);
        RECT r; GetWindowRect(h, out r);
        int cloaked = 0; DwmGetWindowAttribute(h, 14, out cloaked, 4);
        o.Add(String.Format("pid={0} visible={1} minimised={2} cloaked={3} class={4} title-length={5} rect=({6},{7})-({8},{9})",
          p, IsWindowVisible(h), IsIconic(h), cloaked, c, t.Length, r.L, r.T, r.R, r.B));
      }
      return true;
    }, IntPtr.Zero);
    return o;
  }
}
"@

$out = @()
$out += "Glossa diagnostics  " + (Get-Date -Format s)
$os = Get-CimInstance Win32_OperatingSystem
$out += "Windows: " + $os.Caption + " " + $os.Version + "  language: " + (Get-Culture).Name
foreach ($key in 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
                 'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}') {
  $v = (Get-ItemProperty $key -ErrorAction SilentlyContinue).pv
  if ($v) { $out += "WebView2 runtime: $v  ($key)" }
}
$out += ""
$out += "Screens:"
foreach ($s in [System.Windows.Forms.Screen]::AllScreens) { $out += "  " + $s.DeviceName + " primary=" + $s.Primary + " bounds=" + $s.Bounds }

# Glossa processes and everything they started
$all = Get-CimInstance Win32_Process
$roots = $all | Where-Object { $_.Name -like 'Glossa*' }
$keep = @($roots | ForEach-Object { $_.ProcessId }); $grew = $true
while ($grew) { $grew = $false; foreach ($p in $all) { if ($keep -contains $p.ParentProcessId -and -not ($keep -contains $p.ProcessId)) { $keep += $p.ProcessId; $grew = $true } } }
# WebView2 processes using Glossa's profile, even if their parent is gone
$wv = $all | Where-Object { $_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine -match 'app\.glossa\.editor' }
foreach ($p in $wv) { if (-not ($keep -contains $p.ProcessId)) { $keep += $p.ProcessId } }
$out += ""
$out += "Processes:"
$out += ($all | Where-Object { $keep -contains $_.ProcessId } |
  Format-Table ProcessId, ParentProcessId, Name, @{n='MB';e={[int]($_.WorkingSetSize/1MB)}},
    @{n='Started';e={$_.CreationDate.ToString('HH:mm:ss')}}, @{n='Path';e={$_.ExecutablePath}} -AutoSize | Out-String -Width 250)
$out += "Suspended threads per Glossa process:"
foreach ($r in $roots) {
  $proc = Get-Process -Id $r.ProcessId -ErrorAction SilentlyContinue
  if ($proc) { $out += "  pid " + $r.ProcessId + ": " + @($proc.Threads | Where-Object { $_.WaitReason -eq 'Suspended' }).Count + " of " + $proc.Threads.Count + " threads suspended, responding=" + $proc.Responding }
}
$out += ""
$out += "Windows owned by those processes:"
$out += [GlossaWin]::List([uint32[]]@($keep | ForEach-Object { [uint32]$_ }))

$out += ""
foreach ($dir in (Join-Path $env:APPDATA 'app.glossa.editor'), (Join-Path $env:LOCALAPPDATA 'app.glossa.editor')) {
  $out += "Folder $dir exists=" + (Test-Path $dir)
  if (Test-Path $dir) {
    $out += (Get-ChildItem $dir -Force -ErrorAction SilentlyContinue | Select-Object Name, Length, LastWriteTime | Format-Table -AutoSize | Out-String -Width 200)
  }
}
$sess = Join-Path $env:APPDATA 'app.glossa.editor\session.json'
if (Test-Path $sess) {
  # only where the files live (drive or network share), not their names
  $j = Get-Content $sess -Raw | ConvertFrom-Json
  $out += "Last session: " + @($j.files).Count + " files"
  foreach ($f in $j.files) {
    $kind = if ($f -like '\\*') { 'network/WSL path' } elseif ($f -match '^[A-Za-z]:') { 'drive ' + $f.Substring(0, 2) } else { 'other' }
    $out += "  - $kind, reachable=" + (Test-Path -LiteralPath $f)
  }
}

$file = Join-Path ([Environment]::GetFolderPath('Desktop')) 'glossa-diag.txt'
$out | Set-Content -Encoding utf8 $file
$out
""
"Saved to $file"
