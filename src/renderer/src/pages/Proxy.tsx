import { useEffect, useMemo, useState } from 'react'
import { Activity, AppWindow, Check, ChevronDown, Download, FolderOpen, Gauge, Globe2, Link2, Network, Plus, Power, RefreshCw, Search, Server, Shield, Trash2, X } from 'lucide-react'
import { useToastStore } from '../store/toast'

type Takeover = 'none' | 'system' | 'tun'
type RouteMode = 'rule' | 'whitelist' | 'blacklist' | 'global' | 'direct'
type RuleType = 'process_name' | 'process_path' | 'domain' | 'domain_suffix' | 'domain_keyword' | 'ip_cidr' | 'port' | 'protocol' | 'rule_set'
type RuleAction = 'proxy' | 'direct' | 'block'
interface Node { id: string; name: string; type: 'hysteria2' | 'vless'; server: string; serverPort: number; source: string; insecure?: boolean; flow?: 'xtls-rprx-vision' }
interface Subscription { id: string; name: string; urlMasked: string; enabled: boolean; updateHours: number; lastUpdated?: number; nextUpdate?: number; error?: string; nodeIds: string[]; userInfo?: { upload?: number; download?: number; total?: number; expire?: number } }
interface Rule { id: string; name: string; enabled: boolean; type: RuleType; values: string[]; action: RuleAction }
interface Settings { version: 1; enabled: boolean; takeover: Takeover; routeMode: RouteMode; selectedNodeId: string; mixedPort: number; apiPort: number; lanDirect: boolean; strictRoute: boolean; autoStart: boolean; builtinRuleSets: string[] }
interface RuntimeState { phase: string; running: boolean; message: string; coreInstalled: boolean; coreVersion?: string; activeNodeId?: string; takeover: Takeover; startedAt?: number; progress?: number }
interface Snapshot { settings: Settings; nodes: Node[]; subscriptions: Subscription[]; rules: Rule[]; state: RuntimeState; dataDir: string }
interface Connection { id?: string; upload?: number; download?: number; metadata?: { host?: string; destinationIP?: string; destinationPort?: string; process?: string; processPath?: string; network?: string; type?: string }; chains?: string[] }
interface RunningApplication { pid: number; name: string; displayName: string; path: string; title?: string; icon?: string }
type Tab = 'nodes' | 'rules' | 'connections' | 'logs' | 'settings'
type ImportKind = 'subscription' | 'uri'

const tabs: Array<{ id: Tab; label: string }> = [
  { id: 'nodes', label: '节点' }, { id: 'rules', label: '分流规则' },
  { id: 'connections', label: '实时连接' }, { id: 'logs', label: '日志' }, { id: 'settings', label: '设置' },
]

function bytes(value = 0): string {
  if (!value) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']; const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)))
  return `${(value / 1024 ** index).toFixed(index > 2 ? 2 : 1)} ${units[index]}`
}
function Toggle({ value, disabled, onChange }: { value: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <button disabled={disabled} onClick={() => onChange(!value)} className={`relative h-5 w-9 rounded-full ${value ? 'bg-accent' : 'bg-dividerDark'} disabled:opacity-40`}><span className={`absolute left-0 top-[3px] h-3.5 w-3.5 rounded-full bg-white transition-transform ${value ? 'translate-x-[18px]' : 'translate-x-[3px]'}`} /></button>
}
function Input({ className = '', ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`rounded-lg border border-dividerLight bg-primary px-3 py-2 text-[11px] outline-none focus:border-accent ${className}`} />
}

export default function ProxyPage() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [tab, setTab] = useState<Tab>('nodes')
  const [busy, setBusy] = useState('')
  const [subName, setSubName] = useState('')
  const [subUrl, setSubUrl] = useState('')
  const [manual, setManual] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const [importKind, setImportKind] = useState<ImportKind>('subscription')
  const [delays, setDelays] = useState<Record<string, number>>({})
  const [logs, setLogs] = useState<string[]>([])
  const [connections, setConnections] = useState<Connection[]>([])
  const [programs, setPrograms] = useState<RunningApplication[]>([])
  const [programQuery, setProgramQuery] = useState('')
  const [programsBusy, setProgramsBusy] = useState(false)
  const [selectedPrograms, setSelectedPrograms] = useState<Set<string>>(() => new Set())
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const toast = useToastStore()

  async function refresh() { setSnapshot(await window.electron.invoke<Snapshot>('proxy:getSnapshot')) }
  async function run<T>(key: string, action: () => Promise<T>, success?: string): Promise<T | undefined> {
    setBusy(key)
    try { const result = await action(); if (success) toast.show(success, 'success'); return result }
    catch (error) { toast.show(error instanceof Error ? error.message : String(error), 'error') }
    finally { setBusy('') }
  }
  async function loadRunningApplications() {
    setProgramsBusy(true)
    try { setPrograms(await window.electron.invoke<RunningApplication[]>('proxy:listRunningApplications')) }
    catch (error) { toast.show(error instanceof Error ? error.message : '无法读取运行中的程序', 'error') }
    finally { setProgramsBusy(false) }
  }
  useEffect(() => {
    void refresh(); void window.electron.invoke<string[]>('proxy:getLogs').then(setLogs)
    const onFocus = () => void refresh()
    window.addEventListener('focus', onFocus)
    const removeState = window.electron.on('proxy:state', value => setSnapshot(current => current ? { ...current, state: value as RuntimeState } : current))
    const removeLog = window.electron.on('proxy:log', value => setLogs(items => [...items, String(value)].slice(-500)))
    return () => { window.removeEventListener('focus', onFocus); removeState(); removeLog() }
  }, [])
  useEffect(() => {
    if (tab !== 'connections' || !snapshot?.state.running) return
    const load = () => void window.electron.invoke<{ connections?: Connection[] }>('proxy:getConnections').then(value => setConnections(value.connections ?? []))
    load(); const timer = setInterval(load, 1500); return () => clearInterval(timer)
  }, [tab, snapshot?.state.running])
  useEffect(() => {
    if (tab === 'rules') void loadRunningApplications()
  }, [tab])
  useEffect(() => {
    if (!importOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setImportOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [importOpen])

  const selected = snapshot?.nodes.find(node => node.id === snapshot.settings.selectedNodeId)
  const connectionTotals = useMemo(() => connections.reduce((sum, item) => ({ up: sum.up + (item.upload || 0), down: sum.down + (item.download || 0) }), { up: 0, down: 0 }), [connections])
  const filteredPrograms = useMemo(() => {
    const query = programQuery.trim().toLocaleLowerCase()
    if (!query) return programs
    return programs.filter(application => [application.displayName, application.name, application.title, application.path].some(value => value?.toLocaleLowerCase().includes(query)))
  }, [programQuery, programs])
  if (!snapshot) return <div className="flex h-full items-center justify-center text-secondary">加载代理模块…</div>
  const current = snapshot
  const configuredPrograms = new Map<string, { path: string; action: Exclude<RuleAction, 'block'> }>()
  for (const rule of current.rules) {
    if (!rule.enabled || rule.type !== 'process_path' || (rule.action !== 'proxy' && rule.action !== 'direct')) continue
    for (const path of rule.values) {
      const key = path.toLocaleLowerCase()
      if (!configuredPrograms.has(key)) configuredPrograms.set(key, { path, action: rule.action })
    }
  }
  const runningProgramKeys = new Set(programs.map(application => application.path.toLocaleLowerCase()))
  const offlineConfiguredPrograms = [...configuredPrograms.values()].filter(application => !runningProgramKeys.has(application.path.toLocaleLowerCase()))

  async function patchSettings(patch: Partial<Settings>) {
    const value = await run('settings', () => window.electron.invoke<Snapshot>('proxy:updateSettings', patch))
    if (value) setSnapshot(value)
  }
  async function power() {
    const value = await run('power', () => window.electron.invoke<Snapshot>(current.state.running ? 'proxy:stop' : 'proxy:start'))
    if (value) setSnapshot(value)
  }
  async function saveRules(rules: Rule[]): Promise<boolean> {
    const value = await run('rules', () => window.electron.invoke<Snapshot>('proxy:replaceRules', rules))
    if (value) { setSnapshot(value); return true }
    return false
  }
  function toggleProgram(path: string) {
    setSelectedPrograms(value => {
      const next = new Set(value)
      if (next.has(path)) next.delete(path); else next.add(path)
      return next
    })
  }
  async function updateProgramActions(paths: string[], action: 'proxy' | 'direct' | null) {
    const assignments = new Map(configuredPrograms)
    for (const path of paths) {
      const key = path.toLocaleLowerCase()
      if (action) assignments.set(key, { path, action }); else assignments.delete(key)
    }
    const rules: Rule[] = (['proxy', 'direct'] as const).flatMap(ruleAction => {
      const values = [...assignments.values()].filter(value => value.action === ruleAction).map(value => value.path)
      return values.length ? [{
        id: `applications-${ruleAction}`, name: ruleAction === 'proxy' ? `走代理的应用（${values.length}）` : `直连的应用（${values.length}）`,
        enabled: true, type: 'process_path' as const, values, action: ruleAction,
      }] : []
    })
    if (await saveRules(rules)) setSelectedPrograms(new Set())
  }
  async function submitImport() {
    if (importKind === 'subscription') {
      const value = await run('add-sub', () => window.electron.invoke<Snapshot>('proxy:addSubscription', { name: subName, url: subUrl }), '订阅导入成功')
      if (value) { setSnapshot(value); setSubUrl(''); setSubName(''); setImportOpen(false) }
      return
    }
    const value = await run('manual', () => window.electron.invoke<Snapshot>('proxy:addManual', manual), '节点导入成功')
    if (value) { setSnapshot(value); setManual(''); setImportOpen(false) }
  }

  function renderNodeCard(node: Node) {
    const active = node.id === snapshot!.settings.selectedNodeId
    return <div key={node.id} className={`rounded-xl p-4 ${active ? 'bg-accent/[0.07] ring-1 ring-accent/25' : 'bg-primary/60 hover:bg-primaryDark/70'}`}>
      <div className="flex items-start gap-3"><div className={`mt-0.5 flex h-8 w-8 items-center justify-center rounded-lg ${active ? 'bg-accent/15 text-accent' : 'bg-white/5 text-secondary'}`}><Globe2 size={15} /></div><div className="min-w-0 flex-1"><p className="truncate text-[12px] font-semibold text-secondaryDark">{node.name}</p><p className="mt-1 truncate font-mono text-[9px] text-secondary">{node.server}:{node.serverPort} · {node.type === 'vless' ? `VLESS · Reality${node.flow ? ' · Vision' : ''}` : 'Hysteria 2'}{node.insecure ? ' · TLS不验证' : ''}</p></div>{active && <span className="flex items-center gap-1 text-[9px] text-accent"><Check size={10} />当前</span>}</div>
      <div className="mt-4 flex items-center"><span className={`text-[10px] ${delays[node.id] > 0 ? delays[node.id] < 180 ? 'text-accent' : 'text-amber-400' : 'text-secondary'}`}>{delays[node.id] ? `${delays[node.id]} ms` : '未测速'}</span><div className="ml-auto flex gap-1"><button disabled={!snapshot!.state.running} onClick={async () => { const delay = await run(`test-${node.id}`, () => window.electron.invoke<number>('proxy:testNode', node.id)); if (delay !== undefined) setDelays(value => ({ ...value, [node.id]: delay })) }} className="rounded px-2 py-1 text-[9px] text-secondary hover:bg-white/5 disabled:opacity-30"><Gauge size={11} className="mr-1 inline" />测速</button><button disabled={active} onClick={async () => { const value = await run(`select-${node.id}`, () => window.electron.invoke<Snapshot>('proxy:selectNode', node.id), '节点已切换'); if (value) setSnapshot(value) }} className="rounded px-2 py-1 text-[9px] text-accent hover:bg-accent/10 disabled:opacity-30">选择</button>{node.source === 'manual' && <button onClick={async () => { const value = await window.electron.invoke<Snapshot>('proxy:removeNode', node.id); setSnapshot(value) }} className="rounded p-1 text-secondary hover:bg-red-500/10 hover:text-red-400"><Trash2 size={11} /></button>}</div></div>
    </div>
  }

  return <div className="flex h-full min-w-0 flex-col">
    <header className="border-b border-dividerLight bg-primary/40 px-5 py-4">
      <div className="flex items-center gap-4">
        <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${snapshot.state.running ? 'bg-accent/15 text-accent' : 'bg-white/5 text-secondary'}`}><Network size={20} /></div>
        <div className="min-w-0">
          <div className="flex items-center gap-2"><h1 className="text-[15px] font-semibold text-secondaryDark">网络代理</h1><span className={`rounded-full px-2 py-0.5 text-[9px] ${snapshot.state.running ? 'bg-accent/15 text-accent' : snapshot.state.phase === 'error' ? 'bg-red-500/15 text-red-400' : 'bg-white/5 text-secondary'}`}>{snapshot.state.message}</span></div>
          <p className="mt-1 truncate text-[10px] text-secondary">{selected ? `${selected.name} · ${selected.server}:${selected.serverPort}` : '尚未选择节点'}</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <select disabled={busy === 'settings'} value={snapshot.settings.routeMode} onChange={event => void patchSettings({ routeMode: event.target.value as RouteMode })} className="rounded-lg border border-transparent bg-primaryDark px-3 py-2 text-[10px] text-secondary outline-none hover:bg-primary disabled:opacity-50"><option value="whitelist">V4-绕过大陆 (Whitelist)</option><option value="blacklist">V4-黑名单 (Blacklist)</option><option value="global">V4-全局 (Global)</option><option value="rule">自定义规则</option><option value="direct">全部直连</option></select>
          <select disabled={busy === 'settings'} value={snapshot.settings.takeover} onChange={event => void patchSettings({ takeover: event.target.value as Takeover })} className="rounded-lg border border-transparent bg-primaryDark px-3 py-2 text-[10px] text-secondary outline-none hover:bg-primary disabled:opacity-50"><option value="none">仅本地代理</option><option value="system">系统代理</option><option value="tun">TUN 模式</option></select>
          <button onClick={() => void power()} disabled={busy === 'power' || !snapshot.state.coreInstalled} className={`flex items-center gap-2 rounded-lg px-4 py-2 text-[11px] font-semibold ${snapshot.state.running ? 'bg-red-500/15 text-red-400 hover:bg-red-500/25' : 'bg-accent text-white hover:bg-accentLight'} disabled:opacity-40`}><Power size={14} />{busy === 'power' ? '处理中…' : snapshot.state.running ? '关闭代理' : '开启代理'}</button>
        </div>
      </div>
      {!snapshot.state.coreInstalled && <div className="relative mt-3 overflow-hidden rounded-lg border border-amber-500/20 bg-amber-500/5 text-[10px] text-amber-300"><div className="flex items-center px-3 py-2"><Shield size={13} className="mr-2" /><span>{busy === 'core' ? snapshot.state.message : '首次使用需要安装经过 SHA-256 校验的 sing-box 核心。'}</span><button onClick={async () => { if (busy === 'core') { await window.electron.invoke('proxy:cancelCoreDownload'); return } const value = await run('core', () => window.electron.invoke<Snapshot>('proxy:downloadCore'), '代理核心安装完成'); if (value) setSnapshot(value) }} className="ml-auto flex items-center gap-1 rounded bg-amber-500/15 px-2 py-1"><Download size={11} />{busy === 'core' ? `${snapshot.state.progress ?? 0}% · 取消` : '安装核心'}</button></div>{busy === 'core' && <div className="h-0.5 bg-amber-950/40"><div className="h-full bg-amber-400 transition-[width] duration-200" style={{ width: `${snapshot.state.progress ?? 0}%` }} /></div>}</div>}
    </header>

    <nav className="flex h-11 flex-shrink-0 items-end gap-1 border-b border-dividerLight px-5">
      <button onClick={() => setTab('nodes')} className={`h-10 border-b-2 px-3 text-[10px] ${tab === 'nodes' ? 'border-accent text-accent' : 'border-transparent text-secondary hover:text-secondaryDark'}`}>节点</button>
      <button onClick={() => setImportOpen(true)} title="导入订阅或节点 URI" aria-label="导入订阅或节点 URI" className={`mb-2 ml-1 flex h-6 w-6 items-center justify-center rounded-md transition-colors ${importOpen ? 'bg-accent text-white' : 'bg-white/5 text-secondary hover:bg-accent/15 hover:text-accent'}`}><Plus size={13} /></button>
      {tabs.filter(item => item.id !== 'nodes').map(item => <button key={item.id} onClick={() => setTab(item.id)} className={`h-10 border-b-2 px-3 text-[10px] ${tab === item.id ? 'border-accent text-accent' : 'border-transparent text-secondary hover:text-secondaryDark'}`}>{item.label}{item.id === 'connections' && snapshot.state.running ? ` ${connections.length}` : ''}</button>)}
    </nav>

    <main className="min-h-0 flex-1 overflow-y-auto p-5">
      {tab === 'nodes' && <div className="space-y-4">
        {!snapshot.nodes.length && !snapshot.subscriptions.length && <div className="rounded-xl bg-primary/40 p-12 text-center text-secondary"><Server size={28} className="mx-auto mb-2 opacity-40" /><p className="text-[11px]">还没有可用节点</p><button onClick={() => setImportOpen(true)} className="mt-3 rounded-lg bg-accent/10 px-3 py-2 text-[10px] text-accent hover:bg-accent/15"><Plus size={12} className="mr-1 inline" />导入订阅或节点 URI</button></div>}
        {[
          ...snapshot.subscriptions.map(subscription => ({ id: subscription.id, name: subscription.name, enabled: subscription.enabled, nodes: snapshot.nodes.filter(node => node.source === subscription.id), subscription })),
          ...(() => { const nodes = snapshot.nodes.filter(node => !snapshot.subscriptions.some(subscription => subscription.id === node.source)); return nodes.length ? [{ id: 'manual', name: '手动导入', enabled: true, nodes, subscription: undefined }] : [] })(),
        ].map(group => {
          const collapsed = collapsedGroups.has(group.id)
          return <section key={group.id} className="rounded-xl bg-primary/30 p-3">
            <div className="flex items-center gap-2">
              <button onClick={() => setCollapsedGroups(value => { const next = new Set(value); if (next.has(group.id)) next.delete(group.id); else next.add(group.id); return next })} className="flex min-w-0 flex-1 items-center rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.03]">
                <ChevronDown size={14} className={`mr-2 flex-shrink-0 text-secondary transition-transform ${collapsed ? '-rotate-90' : ''}`} />
                <span className="truncate text-[11px] font-semibold text-secondaryDark">{group.name}</span>
                {!group.enabled && <span className="ml-2 rounded bg-white/5 px-1.5 py-0.5 text-[8px] text-secondary">已停用</span>}
                <span className="ml-auto pl-2 text-[9px] text-secondary">{group.nodes.length} 个节点</span>
              </button>
              {group.subscription && <>
                <Toggle value={group.subscription.enabled} onChange={async enabled => setSnapshot(await window.electron.invoke<Snapshot>('proxy:updateSubscription', { id: group.id, patch: { enabled } }))} />
                <select title="自动更新频率" value={group.subscription.updateHours} onChange={async event => setSnapshot(await window.electron.invoke<Snapshot>('proxy:updateSubscription', { id: group.id, patch: { updateHours: Number(event.target.value) } }))} className="rounded-md border-0 bg-primaryDark px-2 py-1.5 text-[8px] text-secondary outline-none"><option value={0}>手动更新</option><option value={6}>每6小时</option><option value={12}>每12小时</option><option value={24}>每天</option><option value={48}>每2天</option></select>
                <button disabled={busy === `refresh-${group.id}`} title="更新订阅" onClick={async () => { const value = await run(`refresh-${group.id}`, () => window.electron.invoke<Snapshot>('proxy:refreshSubscription', group.id), '订阅已更新'); if (value) setSnapshot(value) }} className="rounded p-1.5 text-secondary hover:bg-white/5 hover:text-accent disabled:opacity-40"><RefreshCw size={12} className={busy === `refresh-${group.id}` ? 'animate-spin' : ''} /></button>
                <button title="删除订阅" onClick={async () => { if (confirm(`删除订阅“${group.name}”及其节点？`)) setSnapshot(await window.electron.invoke<Snapshot>('proxy:removeSubscription', group.id)) }} className="rounded p-1.5 text-secondary hover:bg-red-500/10 hover:text-red-400"><Trash2 size={12} /></button>
              </>}
            </div>
            {group.subscription?.error && <p className="mx-2 mt-2 text-[9px] text-red-400">{group.subscription.error}</p>}
            {!collapsed && <>
              {group.subscription?.userInfo && <div className="mx-2 mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[8px] text-secondary"><span>已用 {bytes((group.subscription.userInfo.upload || 0) + (group.subscription.userInfo.download || 0))}</span><span>总量 {bytes(group.subscription.userInfo.total)}</span>{group.subscription.userInfo.expire ? <span>到期 {new Date(group.subscription.userInfo.expire * 1000).toLocaleDateString()}</span> : null}</div>}
              {group.nodes.length ? <div className="mt-2 grid grid-cols-1 gap-3 xl:grid-cols-2">{group.nodes.map(renderNodeCard)}</div> : <p className="px-2 py-5 text-center text-[9px] text-secondary">此订阅暂无节点，可尝试更新</p>}
            </>}
          </section>
        })}
      </div>}

      {tab === 'rules' && <div className="space-y-3">
        {snapshot.settings.takeover !== 'tun' && <div className="flex items-center rounded-xl border border-amber-500/20 bg-amber-500/[0.06] px-4 py-3"><Shield size={14} className="mr-3 text-amber-400" /><div><p className="text-[10px] font-semibold text-amber-300">应用分流需要 TUN 模式</p><p className="mt-0.5 text-[8px] text-secondary">“仅本地代理”和“系统代理”无法按程序识别流量。</p></div><button disabled={busy === 'settings'} onClick={() => void patchSettings({ takeover: 'tun' })} className="ml-auto rounded-lg bg-amber-500/15 px-3 py-2 text-[9px] text-amber-300 disabled:opacity-40">切换到 TUN</button></div>}
        {snapshot.state.running && <div className="rounded-xl border border-blue-500/20 bg-blue-500/[0.06] px-4 py-2.5 text-[9px] text-blue-300">请先关闭代理再修改应用分流，重新开启后规则生效。</div>}
        <section className="overflow-hidden rounded-xl border border-dividerLight bg-primary/40">
          <div className="flex items-center gap-3 border-b border-dividerLight p-4">
            <div><h2 className="text-[12px] font-semibold text-secondaryDark">运行中的软件</h2><p className="mt-1 text-[8px] text-secondary">多选软件后，直接设置为走代理或直连。</p></div>
            <span className="ml-auto text-[8px] text-secondary">{programs.length} 个运行中 · {configuredPrograms.size} 个已配置</span>
            <label className="flex w-56 items-center rounded-lg border border-dividerLight bg-primary px-3 focus-within:border-accent"><Search size={12} className="mr-2 text-secondary" /><input value={programQuery} onChange={event => setProgramQuery(event.target.value)} placeholder="搜索软件" className="min-w-0 flex-1 bg-transparent py-2 text-[9px] text-secondaryDark outline-none placeholder:text-secondary" /></label>
            <button disabled={programsBusy} title="刷新运行软件" onClick={() => void loadRunningApplications()} className="rounded-lg bg-white/5 p-2 text-secondary hover:text-accent disabled:opacity-40"><RefreshCw size={13} className={programsBusy ? 'animate-spin' : ''} /></button>
          </div>
          <div className="flex items-center gap-2 border-b border-dividerLight bg-primary/30 px-4 py-3">
            <span className="mr-2 text-[9px] text-secondary">已选 {selectedPrograms.size} 个</span>
            <button onClick={() => setSelectedPrograms(new Set(filteredPrograms.map(application => application.path)))} className="rounded-lg px-2.5 py-1.5 text-[8px] text-secondary hover:bg-white/5">全选当前列表</button>
            {selectedPrograms.size > 0 && <button onClick={() => setSelectedPrograms(new Set())} className="rounded-lg px-2.5 py-1.5 text-[8px] text-secondary hover:bg-white/5">取消选择</button>}
            <div className="ml-auto flex gap-2">
              <button disabled={!selectedPrograms.size || snapshot.state.running || busy === 'rules'} onClick={() => void updateProgramActions([...selectedPrograms], null)} className="rounded-lg bg-white/5 px-3 py-2 text-[9px] text-secondary hover:bg-white/10 disabled:opacity-30">跟随默认</button>
              <button disabled={!selectedPrograms.size || snapshot.state.running || busy === 'rules'} onClick={() => void updateProgramActions([...selectedPrograms], 'direct')} className="rounded-lg bg-blue-500/10 px-3 py-2 text-[9px] text-blue-300 hover:bg-blue-500/15 disabled:opacity-30">设为直连</button>
              <button disabled={!selectedPrograms.size || snapshot.state.running || busy === 'rules'} onClick={() => void updateProgramActions([...selectedPrograms], 'proxy')} className="rounded-lg bg-accent px-3 py-2 text-[9px] font-semibold text-white hover:bg-accentLight disabled:opacity-30">设为走代理</button>
            </div>
          </div>
          <div className="p-3">
            {programsBusy && !programs.length ? <div className="p-12 text-center text-[10px] text-secondary"><RefreshCw size={18} className="mx-auto mb-2 animate-spin opacity-60" />正在读取运行软件…</div> : <div className="grid grid-cols-2 gap-2 xl:grid-cols-3">{filteredPrograms.map(application => {
              const selected = selectedPrograms.has(application.path)
              const action = configuredPrograms.get(application.path.toLocaleLowerCase())?.action
              return <button key={application.path} onClick={() => toggleProgram(application.path)} className={`flex min-w-0 items-center rounded-xl border p-3 text-left transition-colors ${selected ? 'border-accent/50 bg-accent/[0.08]' : 'border-dividerLight bg-primary/50 hover:border-dividerDark hover:bg-primary'}`}>
                <span className="relative flex h-10 w-10 flex-shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white/5">{application.icon ? <img src={application.icon} alt="" className="h-8 w-8 object-contain" /> : <AppWindow size={17} className="text-secondary" />}{selected && <span className="absolute inset-0 flex items-center justify-center bg-accent/80 text-white"><Check size={15} /></span>}</span>
                <span className="ml-3 min-w-0 flex-1"><span className="block truncate text-[10px] font-semibold text-secondaryDark">{application.displayName}</span><span className="mt-0.5 block truncate font-mono text-[8px] text-secondary">{application.name}</span>{application.title && <span className="mt-0.5 block truncate text-[8px] text-secondary/70">{application.title}</span>}</span>
                <span className={`ml-2 flex-shrink-0 rounded px-2 py-1 text-[8px] ${action === 'proxy' ? 'bg-accent/15 text-accent' : action === 'direct' ? 'bg-blue-500/15 text-blue-300' : 'bg-white/5 text-secondary'}`}>{action === 'proxy' ? '代理' : action === 'direct' ? '直连' : '默认'}</span>
              </button>
            })}</div>}
            {!programsBusy && !filteredPrograms.length && <div className="p-12 text-center text-[10px] text-secondary"><AppWindow size={20} className="mx-auto mb-2 opacity-40" />没有匹配的运行软件</div>}
          </div>
        </section>
        {offlineConfiguredPrograms.length > 0 && <section className="rounded-xl border border-dividerLight bg-primary/30 p-3"><h3 className="px-2 pb-2 text-[9px] font-semibold text-secondaryDark">已配置但当前未运行</h3><div className="space-y-1">{offlineConfiguredPrograms.map(application => <div key={application.path} className="flex items-center rounded-lg px-3 py-2 hover:bg-white/[0.03]"><AppWindow size={13} className="mr-3 text-secondary" /><span className="min-w-0 flex-1 truncate font-mono text-[8px] text-secondary">{application.path}</span><span className={`mr-2 rounded px-2 py-0.5 text-[8px] ${application.action === 'proxy' ? 'bg-accent/10 text-accent' : 'bg-blue-500/10 text-blue-300'}`}>{application.action === 'proxy' ? '代理' : '直连'}</span><button disabled={snapshot.state.running || busy === 'rules'} onClick={() => void updateProgramActions([application.path], null)} className="rounded p-1.5 text-secondary hover:bg-red-500/10 hover:text-red-400 disabled:opacity-30"><Trash2 size={11} /></button></div>)}</div></section>}
      </div>}

      {tab === 'connections' && <div><div className="mb-3 flex gap-3 text-[10px] text-secondary"><span>{connections.length} 条连接</span><span>↑ {bytes(connectionTotals.up)}</span><span>↓ {bytes(connectionTotals.down)}</span></div><div className="overflow-hidden rounded-xl border border-dividerLight"><table className="w-full text-left text-[9px]"><thead className="bg-primary text-secondary"><tr><th className="px-3 py-2">应用</th><th>目标</th><th>网络</th><th>链路</th><th>流量</th></tr></thead><tbody>{connections.map((connection, index) => <tr key={connection.id || index} className="border-t border-dividerLight text-secondary"><td className="max-w-44 truncate px-3 py-2 text-secondaryDark">{connection.metadata?.process || connection.metadata?.processPath || '—'}</td><td className="max-w-64 truncate">{connection.metadata?.host || connection.metadata?.destinationIP}:{connection.metadata?.destinationPort}</td><td>{connection.metadata?.network || connection.metadata?.type}</td><td>{connection.chains?.join(' → ') || '—'}</td><td>↑{bytes(connection.upload)} ↓{bytes(connection.download)}</td></tr>)}</tbody></table>{!connections.length && <p className="p-10 text-center text-secondary">{snapshot.state.running ? '暂无活动连接' : '代理未运行'}</p>}</div></div>}

      {tab === 'logs' && <div className="rounded-xl border border-dividerLight bg-[#111] p-4"><div className="mb-3 flex items-center"><Activity size={13} className="mr-2 text-accent" /><span className="text-[10px] text-secondary">核心日志（敏感 URI 已脱敏）</span><button onClick={() => setLogs([])} className="ml-auto text-[9px] text-secondary">清空视图</button></div><pre className="max-h-[calc(100vh-260px)] overflow-auto whitespace-pre-wrap break-all font-mono text-[9px] leading-5 text-secondary">{logs.join('\n') || '暂无日志'}</pre></div>}

      {tab === 'settings' && <div className="mx-auto max-w-3xl space-y-3"><div className="rounded-xl border border-dividerLight bg-primary/40 p-4"><h2 className="mb-3 text-[11px] font-semibold text-secondaryDark">运行设置</h2>{[['混合代理端口', 'mixedPort'], ['控制 API 端口', 'apiPort']].map(([label, key]) => <div key={key} className="flex items-center justify-between border-b border-dividerLight py-3"><span className="text-[10px] text-secondary">{label}</span><Input disabled={snapshot.state.running} type="number" value={snapshot.settings[key as 'mixedPort' | 'apiPort']} onChange={event => setSnapshot(value => value ? { ...value, settings: { ...value.settings, [key]: Number(event.target.value) } } : value)} onBlur={() => void patchSettings({ [key]: snapshot.settings[key as 'mixedPort' | 'apiPort'] })} className="w-24 text-center" /></div>)}<div className="flex items-center justify-between border-b border-dividerLight py-3"><div><p className="text-[10px] text-secondaryDark">严格路由与 DNS 防泄漏</p><p className="text-[9px] text-secondary">可能与部分虚拟机软件冲突</p></div><Toggle disabled={snapshot.state.running} value={snapshot.settings.strictRoute} onChange={value => void patchSettings({ strictRoute: value })} /></div><div className="flex items-center justify-between py-3"><div><p className="text-[10px] text-secondaryDark">自动恢复上次运行状态</p><p className="text-[9px] text-secondary">开机后等待网络并启动代理</p></div><Toggle disabled={snapshot.state.running} value={snapshot.settings.autoStart} onChange={value => void patchSettings({ autoStart: value })} /></div></div><div className="rounded-xl border border-dividerLight bg-primary/40 p-4"><h2 className="text-[11px] font-semibold text-secondaryDark">数据与核心</h2><p className="mt-2 break-all font-mono text-[9px] text-secondary">{snapshot.dataDir}</p><div className="mt-3 flex gap-2"><button onClick={() => window.electron.invoke('proxy:openDir')} className="flex items-center gap-1 rounded-lg bg-white/5 px-3 py-2 text-[9px] text-secondary"><FolderOpen size={11} />打开目录</button><button disabled={snapshot.state.running} onClick={async () => { const value = await run('core', () => window.electron.invoke<Snapshot>('proxy:downloadCore'), '核心已更新'); if (value) setSnapshot(value) }} className="flex items-center gap-1 rounded-lg bg-white/5 px-3 py-2 text-[9px] text-secondary disabled:opacity-30"><RefreshCw size={11} />重新安装核心</button><span className="ml-auto self-center text-[9px] text-secondary">{snapshot.state.coreVersion || (snapshot.state.coreInstalled ? 'sing-box 已安装' : '未安装')}</span></div></div></div>}
    </main>

    {importOpen && <div onMouseDown={() => setImportOpen(false)} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm">
      <div onMouseDown={event => event.stopPropagation()} className="w-full max-w-lg overflow-hidden rounded-2xl border border-dividerDark bg-popover shadow-2xl">
        <div className="flex items-center border-b border-dividerLight px-5 py-4"><div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/10 text-accent"><Plus size={16} /></div><div className="ml-3"><h2 className="text-[12px] font-semibold text-secondaryDark">导入代理</h2><p className="mt-0.5 text-[9px] text-secondary">添加订阅链接或节点 URI</p></div><button onClick={() => setImportOpen(false)} className="ml-auto rounded-lg p-1.5 text-secondary hover:bg-white/5 hover:text-secondaryDark"><X size={14} /></button></div>
        <div className="p-5">
          <div className="mb-4 grid grid-cols-2 rounded-lg bg-primary p-1">
            <button onClick={() => setImportKind('subscription')} className={`flex items-center justify-center gap-2 rounded-md py-2 text-[10px] ${importKind === 'subscription' ? 'bg-accent/15 text-accent' : 'text-secondary hover:text-secondaryDark'}`}><Link2 size={12} />订阅链接</button>
            <button onClick={() => setImportKind('uri')} className={`flex items-center justify-center gap-2 rounded-md py-2 text-[10px] ${importKind === 'uri' ? 'bg-accent/15 text-accent' : 'text-secondary hover:text-secondaryDark'}`}><Server size={12} />节点 URI</button>
          </div>
          {importKind === 'subscription' ? <div className="space-y-3">
            <Input autoFocus value={subName} onChange={event => setSubName(event.target.value)} placeholder="订阅名称（可选）" className="w-full" />
            <Input value={subUrl} onChange={event => setSubUrl(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && subUrl.trim()) void submitImport() }} placeholder="https://…" className="w-full font-mono" />
            <p className="text-[8px] leading-4 text-secondary">支持 v2rayN Base64、Hysteria2 / VLESS Reality URI、Clash YAML 和 sing-box JSON，订阅凭据会加密存储。</p>
          </div> : <div>
            <textarea autoFocus value={manual} onChange={event => setManual(event.target.value)} placeholder="粘贴 hysteria2://… 或 vless://…，可一行一个" className="h-28 w-full resize-none rounded-lg border border-dividerLight bg-primary p-3 font-mono text-[10px] outline-none focus:border-accent" />
            <p className="mt-2 text-[8px] text-secondary">可以一次粘贴多个节点 URI，每行一个。</p>
          </div>}
          <div className="mt-5 flex justify-end gap-2"><button onClick={() => setImportOpen(false)} className="rounded-lg px-4 py-2 text-[10px] text-secondary hover:bg-white/5">取消</button><button disabled={(importKind === 'subscription' ? !subUrl.trim() : !manual.trim()) || busy === 'add-sub' || busy === 'manual'} onClick={() => void submitImport()} className="rounded-lg bg-accent px-4 py-2 text-[10px] font-semibold text-white hover:bg-accentLight disabled:opacity-30">{busy === 'add-sub' || busy === 'manual' ? '导入中…' : '导入'}</button></div>
        </div>
      </div>
    </div>}

  </div>
}
