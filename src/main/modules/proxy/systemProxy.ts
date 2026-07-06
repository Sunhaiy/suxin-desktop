import { session } from 'electron'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getProxyDir } from './storage'

const execFileAsync = promisify(execFile)
const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
const BYPASS = '<local>;localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.2?.*;172.30.*;172.31.*;192.168.*'

type Backup = Record<'ProxyEnable' | 'ProxyServer' | 'ProxyOverride', { exists: boolean; type?: string; value?: string }>

function backupPath(): string { return join(getProxyDir(), 'system-proxy-backup.json') }

async function query(name: keyof Backup): Promise<Backup[keyof Backup]> {
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', KEY, '/v', name], { windowsHide: true })
    const match = stdout.match(new RegExp(`${name}\\s+(REG_\\w+)\\s+(.+)`, 'i'))
    return match ? { exists: true, type: match[1], value: match[2].trim() } : { exists: false }
  } catch { return { exists: false } }
}

async function notify(): Promise<void> {
  const script = 'Add-Type -TypeDefinition \'using System.Runtime.InteropServices; public static class P { [DllImport("wininet.dll")] public static extern bool InternetSetOption(System.IntPtr h,int o,System.IntPtr b,int l); }\'; [P]::InternetSetOption([IntPtr]::Zero,39,[IntPtr]::Zero,0)|Out-Null; [P]::InternetSetOption([IntPtr]::Zero,37,[IntPtr]::Zero,0)|Out-Null'
  try { await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true }) } catch {}
}

async function setValue(name: string, type: string, value: string): Promise<void> {
  await execFileAsync('reg.exe', ['add', KEY, '/v', name, '/t', type, '/d', value, '/f'], { windowsHide: true })
}

export async function enableSystemProxy(port: number): Promise<void> {
  if (process.platform !== 'win32') throw new Error('系统代理目前只支持 Windows')
  if (!existsSync(backupPath())) {
    const backup: Backup = {
      ProxyEnable: await query('ProxyEnable'), ProxyServer: await query('ProxyServer'), ProxyOverride: await query('ProxyOverride'),
    }
    writeFileSync(backupPath(), JSON.stringify(backup, null, 2), 'utf8')
  }
  const address = `127.0.0.1:${port}`
  await setValue('ProxyEnable', 'REG_DWORD', '1')
  await setValue('ProxyServer', 'REG_SZ', address)
  await setValue('ProxyOverride', 'REG_SZ', BYPASS)
  await notify()
  await session.defaultSession.setProxy({ proxyRules: `http=${address};https=${address}`, proxyBypassRules: BYPASS })
}

export async function restoreSystemProxy(): Promise<void> {
  if (!existsSync(backupPath())) return
  try {
    const backup = JSON.parse(readFileSync(backupPath(), 'utf8')) as Backup
    for (const name of Object.keys(backup) as Array<keyof Backup>) {
      const value = backup[name]
      if (value.exists && value.type && value.value !== undefined) await setValue(name, value.type, value.value)
      else {
        try { await execFileAsync('reg.exe', ['delete', KEY, '/v', name, '/f'], { windowsHide: true }) } catch {}
      }
    }
    await notify()
    await session.defaultSession.setProxy({ mode: 'system' })
    unlinkSync(backupPath())
  } catch {}
}

export function hasProxyBackup(): boolean { return existsSync(backupPath()) }
