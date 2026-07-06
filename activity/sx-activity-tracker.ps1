
$ErrorActionPreference = 'SilentlyContinue'

# P/Invoke: foreground window + idle detection
$sig = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public class SxActivity {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);

  private const int WH_KEYBOARD_LL = 13;
  private const int WH_MOUSE_LL = 14;
  private const int WM_KEYDOWN = 0x0100;
  private const int WM_SYSKEYDOWN = 0x0104;
  private const int WM_LBUTTONDOWN = 0x0201;
  private const int WM_RBUTTONDOWN = 0x0204;
  private const int WM_MBUTTONDOWN = 0x0207;
  private const int WM_XBUTTONDOWN = 0x020B;
  private const uint PM_REMOVE = 0x0001;
  private delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
  private static readonly HookProc KeyboardProc = KeyboardHook;
  private static readonly HookProc MouseProc = MouseHook;
  private static IntPtr keyboardHook = IntPtr.Zero;
  private static IntPtr mouseHook = IntPtr.Zero;
  private static long keyCount = 0;
  private static long clickCount = 0;

  [StructLayout(LayoutKind.Sequential)]
  private struct MSG {
    public IntPtr hwnd; public uint message; public UIntPtr wParam; public IntPtr lParam;
    public uint time; public POINT pt;
  }
  [DllImport("user32.dll", SetLastError=true)] private static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr module, uint threadId);
  [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
  [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool PeekMessage(out MSG msg, IntPtr hwnd, uint min, uint max, uint remove);
  [DllImport("user32.dll")] private static extern bool TranslateMessage(ref MSG msg);
  [DllImport("user32.dll")] private static extern IntPtr DispatchMessage(ref MSG msg);
  [DllImport("kernel32.dll", CharSet=CharSet.Auto)] private static extern IntPtr GetModuleHandle(string name);

  private static IntPtr KeyboardHook(int code, IntPtr wParam, IntPtr lParam) {
    if (code >= 0 && (wParam.ToInt32() == WM_KEYDOWN || wParam.ToInt32() == WM_SYSKEYDOWN)) Interlocked.Increment(ref keyCount);
    return CallNextHookEx(keyboardHook, code, wParam, lParam);
  }
  private static IntPtr MouseHook(int code, IntPtr wParam, IntPtr lParam) {
    int message = wParam.ToInt32();
    if (code >= 0 && (message == WM_LBUTTONDOWN || message == WM_RBUTTONDOWN || message == WM_MBUTTONDOWN || message == WM_XBUTTONDOWN)) Interlocked.Increment(ref clickCount);
    return CallNextHookEx(mouseHook, code, wParam, lParam);
  }
  public static bool StartInputHooks() {
    try {
      using (var process = Process.GetCurrentProcess()) using (var module = process.MainModule) {
        IntPtr handle = GetModuleHandle(module.ModuleName);
        keyboardHook = SetWindowsHookEx(WH_KEYBOARD_LL, KeyboardProc, handle, 0);
        mouseHook = SetWindowsHookEx(WH_MOUSE_LL, MouseProc, handle, 0);
      }
      return keyboardHook != IntPtr.Zero && mouseHook != IntPtr.Zero;
    } catch { return false; }
  }
  public static void PumpInputMessages() {
    MSG msg;
    while (PeekMessage(out msg, IntPtr.Zero, 0, 0, PM_REMOVE)) { TranslateMessage(ref msg); DispatchMessage(ref msg); }
  }
  public static long DrainKeyCount() { return Interlocked.Exchange(ref keyCount, 0); }
  public static long DrainClickCount() { return Interlocked.Exchange(ref clickCount, 0); }

  [StructLayout(LayoutKind.Sequential)]
  private struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LASTINPUTINFO lii);

  public static int GetIdleMs() {
    var lii = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
    if (!GetLastInputInfo(ref lii)) return 0;
    int idle = Environment.TickCount - (int)lii.dwTime;
    return idle < 0 ? 0 : idle;
  }
}
'@
Add-Type -TypeDefinition $sig -EA SilentlyContinue

# UI Automation for browser URL extraction
$uiaOk = $false
try {
    Add-Type -AssemblyName UIAutomationClient -EA Stop
    Add-Type -AssemblyName UIAutomationTypes  -EA Stop
    $uiaOk = $true
} catch {}

$browsers = [System.Collections.Generic.HashSet[string]]@(
    'chrome','msedge','firefox','brave','vivaldi','opera','whale','arc')

function Get-BrowserUrl([IntPtr]$hwnd) {
    if (-not $uiaOk) { return '' }
    try {
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
        $cond = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Edit)
        $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
        if (-not $el) { return '' }
        $vp  = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $val = $vp.Current.Value
        if ($val -match '^https?://') { return $val }
    } catch {}
    return ''
}

$hooksOk = [SxActivity]::StartInputHooks()
$keyCount=0; $clickCount=0; $mouseDistance=0.0
$lastPoint = New-Object SxActivity+POINT
[SxActivity]::GetCursorPos([ref]$lastPoint) | Out-Null

while ($true) {
    [SxActivity]::PumpInputMessages()
    if ($hooksOk) {
      $keyCount += [SxActivity]::DrainKeyCount()
      $clickCount += [SxActivity]::DrainClickCount()
    }
    $h    = [SxActivity]::GetForegroundWindow()
    $sb   = New-Object System.Text.StringBuilder(512)
    [SxActivity]::GetWindowText($h, $sb, 512) | Out-Null
    $title = $sb.ToString()

    $pid2 = [uint32]0
    [SxActivity]::GetWindowThreadProcessId($h, [ref]$pid2) | Out-Null
    $p    = Get-Process -Id $pid2 -EA SilentlyContinue
    $n    = $p.ProcessName

    $idle = [SxActivity]::GetIdleMs()

    $url = ''
    if ($n -and $browsers.Contains($n) -and $idle -lt 60000) {
        $url = Get-BrowserUrl $h
    }

    $row = [PSCustomObject]@{
      app=$n; title=$title; url=$url; idleMs=$idle; pid=[int]$pid2
      processPath=$p.Path; description=$p.Description
      keyCount=$keyCount; clickCount=$clickCount; mouseDistance=[math]::Round($mouseDistance)
    }
    [Console]::Out.Flush()
    [Console]::WriteLine(($row | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
    $keyCount=0; $clickCount=0; $mouseDistance=0.0
    for($sample=0; $sample -lt 100; $sample++) {
      [SxActivity]::PumpInputMessages()
      if (-not $hooksOk) {
        foreach($vk in 1,2,4) { if(([SxActivity]::GetAsyncKeyState($vk) -band 1) -ne 0) { $clickCount++ } }
        for($vk=8; $vk -le 254; $vk++) { if(([SxActivity]::GetAsyncKeyState($vk) -band 1) -ne 0) { $keyCount++ } }
      }
      $point = New-Object SxActivity+POINT
      if([SxActivity]::GetCursorPos([ref]$point)) {
        $dx=$point.X-$lastPoint.X; $dy=$point.Y-$lastPoint.Y
        $mouseDistance += [math]::Sqrt($dx*$dx+$dy*$dy); $lastPoint=$point
      }
      Start-Sleep -Milliseconds 50
    }
}
