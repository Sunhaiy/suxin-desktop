import { app, BrowserWindow, ipcMain, shell } from 'electron'
import fs from 'fs'
import path from 'path'

export interface QuickMemo {
  id: string
  text: string
  createdAt: number
  updatedAt: number
  tags: string[]
  fields: Record<string, string>
}

interface MemoManifest {
  version: 2
  months: Record<string, { count: number; min: number; max: number }>
}

interface MemoMetadataIndex {
  id: string
  tags: string[]
  fields: Record<string, string>
}

export interface QuickApp {
  id: string
  name: string
  path: string
  kind: 'app' | 'folder' | 'terminal'
  source: 'start-menu' | 'desktop' | 'system'
}

let dataDir = ''

function getDataDir(): string {
  if (dataDir) return dataDir
  const appDir = app.isPackaged ? path.dirname(app.getPath('exe')) : app.getAppPath()
  const preferred = path.join(appDir, 'quick-memos')
  try {
    const probe = path.join(appDir, `.quick-write-test-${process.pid}`)
    fs.writeFileSync(probe, '')
    fs.unlinkSync(probe)
    dataDir = preferred
  } catch {
    dataDir = path.join(app.getPath('userData'), 'quick-memos')
  }
  fs.mkdirSync(dataDir, { recursive: true })
  migrateLegacyMemos(appDir)
  return dataDir
}

function atomicWrite(file: string, value: unknown): void {
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8')
  fs.renameSync(temp, file)
}

function manifestPath(): string { return path.join(dataDir || getDataDir(), 'manifest.json') }
function monthKey(time: number): string {
  const date = new Date(time)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}
function monthPath(month: string): string {
  const year = month.slice(0, 4)
  const dir = path.join(dataDir || getDataDir(), year)
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, `${month}.json`)
}
function monthIndexPath(month: string): string {
  return monthPath(month).replace(/\.json$/, '.index.json')
}
function loadManifest(): MemoManifest {
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath(), 'utf8')) as MemoManifest
    if (manifest.version === 2 && manifest.months && typeof manifest.months === 'object') return manifest
  } catch {}
  const recovered: MemoManifest = { version: 2, months: {} }
  try {
    for (const year of fs.readdirSync(dataDir, { withFileTypes: true }).filter(entry => entry.isDirectory() && /^\d{4}$/.test(entry.name))) {
      const yearDir = path.join(dataDir, year.name)
      for (const file of fs.readdirSync(yearDir).filter(name => /^\d{4}-\d{2}\.json$/.test(name))) {
        const month = file.slice(0, -5)
        const values = JSON.parse(fs.readFileSync(path.join(yearDir, file), 'utf8'))
        const memos = Array.isArray(values) ? values.map(normalizeMemo).sort((a, b) => a.createdAt - b.createdAt) : []
        if (memos.length) recovered.months[month] = { count: memos.length, min: memos[0].createdAt, max: memos[memos.length - 1].createdAt }
      }
    }
  } catch {}
  saveManifest(recovered)
  return recovered
}
function saveManifest(manifest: MemoManifest): void { atomicWrite(manifestPath(), manifest) }
function extractMemoMetadata(text: string): { tags: string[]; fields: Record<string, string> } {
  const tags = [...text.matchAll(/(?:^|\s)#([\p{L}\p{N}_-]+)/gu)].map(match => match[1])
  const fields: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([\p{L}\p{N}_-]{1,40})\s*[:：]\s*(.+?)\s*$/u)
    if (match) fields[match[1]] = match[2]
  }
  return { tags: [...new Set(tags)], fields }
}
function normalizeMemo(value: Partial<QuickMemo>): QuickMemo {
  const createdAt = Number(value.createdAt) || Date.now()
  const text = String(value.text ?? '')
  const extracted = extractMemoMetadata(text)
  const explicitFields = value.fields && typeof value.fields === 'object'
    ? Object.fromEntries(Object.entries(value.fields).map(([key, fieldValue]) => [key, String(fieldValue)]))
    : {}
  return {
    id: String(value.id || `${createdAt}-${Math.random().toString(36).slice(2, 8)}`),
    text, createdAt,
    updatedAt: Number(value.updatedAt) || createdAt,
    tags: [...new Set([...(Array.isArray(value.tags) ? value.tags.map(String) : []), ...extracted.tags])],
    fields: { ...extracted.fields, ...explicitFields },
  }
}
function loadMonth(month: string): QuickMemo[] {
  try {
    const value = JSON.parse(fs.readFileSync(monthPath(month), 'utf8'))
    return Array.isArray(value) ? value.map(normalizeMemo) : []
  } catch { return [] }
}
function loadMonthIndex(month: string): MemoMetadataIndex[] {
  try {
    const value = JSON.parse(fs.readFileSync(monthIndexPath(month), 'utf8'))
    if (Array.isArray(value)) return value as MemoMetadataIndex[]
  } catch {}
  return loadMonth(month).map(({ id, tags, fields }) => ({ id, tags, fields }))
}
function saveMonth(month: string, memos: QuickMemo[], manifest = loadManifest()): void {
  const sorted = memos.sort((a, b) => a.createdAt - b.createdAt)
  atomicWrite(monthPath(month), sorted)
  atomicWrite(monthIndexPath(month), sorted.map(({ id, tags, fields }) => ({ id, tags, fields })))
  if (sorted.length) manifest.months[month] = {
    count: sorted.length, min: sorted[0].createdAt, max: sorted[sorted.length - 1].createdAt,
  }
  else {
    delete manifest.months[month]
    try { fs.unlinkSync(monthPath(month)) } catch {}
    try { fs.unlinkSync(monthIndexPath(month)) } catch {}
  }
  saveManifest(manifest)
}

function migrateLegacyMemos(appDir: string): void {
  if (fs.existsSync(path.join(dataDir, 'manifest.json'))) return
  const candidates = [path.join(appDir, 'quick-memos.json'), path.join(app.getPath('userData'), 'quick-memos.json')]
  const legacy = candidates.find(file => fs.existsSync(file))
  if (!legacy) { saveManifest({ version: 2, months: {} }); return }
  try {
    const values = JSON.parse(fs.readFileSync(legacy, 'utf8')) as Partial<QuickMemo>[]
    const groups = new Map<string, QuickMemo[]>()
    for (const value of Array.isArray(values) ? values : []) {
      const memo = normalizeMemo(value)
      const key = monthKey(memo.createdAt)
      groups.set(key, [...(groups.get(key) ?? []), memo])
    }
    const manifest: MemoManifest = { version: 2, months: {} }
    for (const [month, memos] of groups) saveMonth(month, memos, manifest)
    if (!groups.size) saveManifest(manifest)
    try { fs.renameSync(legacy, `${legacy}.migrated.bak`) } catch {}
  } catch {
    if (!fs.existsSync(path.join(dataDir, 'manifest.json'))) saveManifest({ version: 2, months: {} })
  }
}

function listMemos(before = Number.MAX_SAFE_INTEGER, limit = 100) {
  const manifest = loadManifest()
  const result: QuickMemo[] = []
  const months = Object.keys(manifest.months).sort().reverse()
  for (const month of months) {
    if (manifest.months[month].min >= before) continue
    const matches = loadMonth(month).filter(memo => memo.createdAt < before).sort((a, b) => b.createdAt - a.createdAt)
    result.push(...matches)
    if (result.length > limit) break
  }
  const page = result.slice(0, limit)
  return {
    items: page.sort((a, b) => a.createdAt - b.createdAt),
    nextCursor: result.length > limit && page.length ? Math.min(...page.map(memo => memo.createdAt)) : null,
  }
}

function addMemo(text: string): QuickMemo {
  const memo = normalizeMemo({ text, createdAt: Date.now() })
  const month = monthKey(memo.createdAt)
  saveMonth(month, [...loadMonth(month), memo])
  return memo
}

function deleteMemo(id: string): boolean {
  const timestamp = Number(id.split('-')[0])
  const candidates = Number.isFinite(timestamp) ? [monthKey(timestamp)] : Object.keys(loadManifest().months)
  for (const month of candidates) {
    const memos = loadMonth(month)
    const next = memos.filter(memo => memo.id !== id)
    if (next.length !== memos.length) { saveMonth(month, next); return true }
  }
  return false
}

function searchMemos(query: string, field = 'all', limit = 100): QuickMemo[] {
  let activeField = field
  let searchText = query.trim()
  const fieldExpression = activeField === 'all' ? searchText.match(/^([\p{L}\p{N}_-]{1,40})\s*=\s*(.+)$/u) : null
  if (fieldExpression) {
    activeField = `fields.${fieldExpression[1]}`
    searchText = fieldExpression[2]
  }
  const needle = searchText.toLocaleLowerCase('zh-CN')
  if (!needle) return []
  const result: QuickMemo[] = []
  for (const month of Object.keys(loadManifest().months).sort().reverse()) {
    let memos: QuickMemo[]
    if (activeField === 'tags' || activeField === 'fields' || activeField.startsWith('fields.')) {
      const matchingIds = new Set(loadMonthIndex(month).filter(entry => {
        const haystack = activeField === 'tags' ? entry.tags.join(' ')
          : activeField === 'fields' ? Object.entries(entry.fields).flat().join(' ')
            : entry.fields[activeField.slice(7)] ?? ''
        return haystack.toLocaleLowerCase('zh-CN').includes(needle)
      }).map(entry => entry.id))
      if (!matchingIds.size) continue
      memos = loadMonth(month).filter(memo => matchingIds.has(memo.id))
    } else memos = loadMonth(month)
    for (const memo of memos.sort((a, b) => b.createdAt - a.createdAt)) {
      const haystack = activeField === 'text' ? memo.text
        : activeField === 'tags' ? memo.tags.join(' ')
          : activeField === 'fields' ? Object.entries(memo.fields).flat().join(' ')
          : activeField.startsWith('fields.') ? memo.fields[activeField.slice(7)] ?? ''
            : `${memo.text} ${memo.tags.join(' ')} ${Object.entries(memo.fields).flat().join(' ')}`
      if (haystack.toLocaleLowerCase('zh-CN').includes(needle)) result.push(memo)
      if (result.length >= limit) return result.sort((a, b) => a.createdAt - b.createdAt)
    }
  }
  return result.sort((a, b) => a.createdAt - b.createdAt)
}

function notifyMemoChanges(change: { type: 'added'; memo: QuickMemo } | { type: 'deleted'; id: string }): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send('quick:memosChanged', change)
}

const NOISE_PATTERN = /uninstall|卸载|readme|帮助|help|manual|说明|update|更新|website|网页|documentation|release notes|license|修复|repair/i
const NOISE_FOLDERS = /administrative tools|管理工具|startup|启动|accessories|附件/i

function walkShortcuts(dir: string, depth = 0): QuickApp[] {
  if (!dir || depth > 8 || !fs.existsSync(dir)) return []
  const result: QuickApp[] = []
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory() && !NOISE_FOLDERS.test(entry.name)) result.push(...walkShortcuts(fullPath, depth + 1))
      else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.lnk') {
        const name = path.basename(entry.name, '.lnk').trim()
        if (name && !NOISE_PATTERN.test(name)) result.push({ id: fullPath, name, path: fullPath, kind: 'app', source: 'start-menu' })
      }
    }
  } catch {}
  return result
}

function scanDesktop(root: string): QuickApp[] {
  if (!root || !fs.existsSync(root)) return []
  const result: QuickApp[] = []
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const fullPath = path.join(root, entry.name)
      if (entry.isDirectory()) result.push({ id: fullPath, name: entry.name, path: fullPath, kind: 'folder', source: 'desktop' })
      else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.lnk') {
        const name = path.basename(entry.name, '.lnk').trim()
        if (name && !NOISE_PATTERN.test(name)) result.push({ id: fullPath, name, path: fullPath, kind: 'app', source: 'desktop' })
      }
    }
  } catch {}
  return result
}

function getSystemEntries(): QuickApp[] {
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const entries: QuickApp[] = [
    { id: 'system:cmd', name: 'CMD 命令提示符', path: path.join(systemRoot, 'System32', 'cmd.exe'), kind: 'terminal', source: 'system' },
    { id: 'system:powershell', name: 'PowerShell', path: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), kind: 'terminal', source: 'system' },
    { id: 'system:terminal', name: 'Windows Terminal', path: path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps', 'wt.exe'), kind: 'terminal', source: 'system' },
  ]
  return entries.filter(entry => fs.existsSync(entry.path))
}

let appCache: QuickApp[] | null = null
function getInstalledApps(): QuickApp[] {
  if (appCache) return appCache
  const roots = [
    path.join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.PROGRAMDATA ?? 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ]
  const map = new Map<string, QuickApp>()
  const desktopRoots = [
    path.join(process.env.USERPROFILE ?? '', 'Desktop'),
    path.join(process.env.PUBLIC ?? 'C:\\Users\\Public', 'Desktop'),
  ]
  const allItems = [
    ...getSystemEntries(),
    ...desktopRoots.flatMap(root => scanDesktop(root)),
    ...roots.flatMap(root => walkShortcuts(root)),
  ]
  for (const item of allItems) {
    const key = item.name.toLocaleLowerCase('zh-CN')
    if (!map.has(key)) map.set(key, item)
  }
  appCache = [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  return appCache
}

export function setupQuickPanelIPC(hide: () => void): void {
  ipcMain.handle('quick:hide', () => hide())
  ipcMain.handle('quick:listMemos', (_e, payload: { before?: number; limit?: number } = {}) =>
    listMemos(payload.before, Math.max(1, Math.min(500, payload.limit ?? 100))))
  ipcMain.handle('quick:searchMemos', (_e, payload: { query?: string; field?: string; limit?: number } = {}) =>
    searchMemos(String(payload.query ?? ''), payload.field ?? 'all', Math.max(1, Math.min(500, payload.limit ?? 100))))
  ipcMain.handle('quick:getApps', () => getInstalledApps())
  ipcMain.handle('quick:refreshApps', () => { appCache = null; return getInstalledApps() })
  ipcMain.handle('quick:openApp', async (_e, shortcutPath: string) => {
    const appItem = getInstalledApps().find(item => item.path === shortcutPath)
    if (!appItem) throw new Error('应用快捷方式不存在')
    const error = await shell.openPath(appItem.path)
    if (error) throw new Error(error)
    hide()
  })
  const iconCache = new Map<string, string>()
  ipcMain.handle('quick:getAppIcon', async (_e, itemPath: string) => {
    const appItem = getInstalledApps().find(item => item.path === itemPath)
    if (!appItem) return ''
    const cached = iconCache.get(itemPath)
    if (cached) return cached
    try {
      let iconSource = itemPath
      if (path.extname(itemPath).toLowerCase() === '.lnk') {
        try {
          const details = shell.readShortcutLink(itemPath)
          if (details.icon && fs.existsSync(details.icon)) iconSource = details.icon
          else if (details.target && fs.existsSync(details.target)) iconSource = details.target
        } catch {}
      }
      const icon = await app.getFileIcon(iconSource, { size: 'normal' })
      const value = icon.isEmpty() ? '' : icon.toDataURL()
      if (value) iconCache.set(itemPath, value)
      return value
    } catch { return '' }
  })
  ipcMain.handle('quick:getDataFile', () => manifestPath())
  ipcMain.handle('quick:addMemo', (_e, text: string) => {
    const content = String(text ?? '').trim()
    if (!content) return null
    const memo = addMemo(content)
    notifyMemoChanges({ type: 'added', memo })
    return memo
  })
  ipcMain.handle('quick:deleteMemo', (_e, id: string) => {
    const deleted = deleteMemo(id)
    if (deleted) notifyMemoChanges({ type: 'deleted', id })
    return deleted
  })
  ipcMain.handle('quick:search', (_e, raw: string) => {
    const value = String(raw ?? '').trim()
    if (!value) return
    const isUrl = /^https?:\/\//i.test(value) || (/^[\w.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(value) && !value.includes(' '))
    const url = isUrl
      ? (/^https?:\/\//i.test(value) ? value : `https://${value}`)
      : `https://www.bing.com/search?q=${encodeURIComponent(value)}`
    return shell.openExternal(url)
  })
}
