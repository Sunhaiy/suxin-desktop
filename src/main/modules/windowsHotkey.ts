import { spawn, type ChildProcess } from 'child_process'

const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class SxHotkeyState {
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  public static bool Down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }
}
'@
$wasDown = $false
while ($true) {
  $down = [SxHotkeyState]::Down(0x11) -and [SxHotkeyState]::Down(0x20)
  if ($down -and -not $wasDown) { [Console]::WriteLine('toggle'); [Console]::Out.Flush() }
  $wasDown = $down
  Start-Sleep -Milliseconds 25
}
`

let process: ChildProcess | null = null
let stopped = false
let restartTimer: NodeJS.Timeout | null = null

export function startWindowsHotkeyFallback(onToggle: () => void): void {
  if (globalThis.process.platform !== 'win32' || process) return
  stopped = false
  const launch = () => {
    if (stopped || process) return
    process = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      '$script=[Console]::In.ReadToEnd(); Invoke-Expression $script',
    ], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    let buffer = ''
    process.stdout?.on('data', chunk => {
      buffer += chunk.toString()
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) if (line.trim() === 'toggle') onToggle()
    })
    process.once('exit', () => {
      process = null
      if (!stopped) restartTimer = setTimeout(launch, 2000)
    })
    process.stdin?.end(SCRIPT)
  }
  launch()
}

export function stopWindowsHotkeyFallback(): void {
  stopped = true
  if (restartTimer) clearTimeout(restartTimer)
  restartTimer = null
  process?.kill()
  process = null
}
