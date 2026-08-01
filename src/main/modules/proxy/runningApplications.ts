import { execFile } from 'child_process'
import { basename, join } from 'path'
import type { RunningApplication } from './types'

const WINDOWS_PROCESS_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$items = foreach ($process in Get-Process) {
  try {
    $path = $process.Path
    if ([string]::IsNullOrWhiteSpace($path)) { continue }
    $description = ''
    try { $description = $process.MainModule.FileVersionInfo.FileDescription } catch {}
    [PSCustomObject]@{
      pid = [int]$process.Id
      path = [string]$path
      title = [string]$process.MainWindowTitle
      displayName = [string]$description
    }
  } catch {}
}
@($items) | ConvertTo-Json -Compress -Depth 2
`

function runWindowsProcessQuery(): Promise<string> {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const encoded = Buffer.from(WINDOWS_PROCESS_SCRIPT, 'utf16le').toString('base64')
  return new Promise((resolve, reject) => {
    execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 12_000, windowsHide: true,
    }, (error, stdout) => error ? reject(error) : resolve(stdout))
  })
}

export async function listRunningApplications(): Promise<RunningApplication[]> {
  if (process.platform !== 'win32') return []
  const output = (await runWindowsProcessQuery()).replace(/^\uFEFF/, '').trim()
  if (!output) return []
  const parsed = JSON.parse(output) as Record<string, unknown> | Array<Record<string, unknown>>
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  const applications = new Map<string, RunningApplication>()

  for (const row of rows) {
    const path = String(row.path ?? '').trim()
    if (!path || !/\.exe$/i.test(path)) continue
    const key = path.toLocaleLowerCase()
    const title = String(row.title ?? '').trim()
    const displayName = String(row.displayName ?? '').trim() || basename(path, '.exe')
    const application: RunningApplication = {
      pid: Number(row.pid) || 0,
      name: basename(path),
      displayName,
      path,
      ...(title ? { title } : {}),
    }
    const current = applications.get(key)
    if (!current || (!current.title && application.title)) applications.set(key, application)
  }

  return [...applications.values()].sort((left, right) => {
    if (Boolean(left.title) !== Boolean(right.title)) return left.title ? -1 : 1
    return left.displayName.localeCompare(right.displayName, 'zh-CN')
  })
}
