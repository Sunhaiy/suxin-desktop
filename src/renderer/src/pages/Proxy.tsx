import { useEffect, useMemo, useState } from 'react'
import { Activity, AppWindow, ArrowDown, ArrowUp, Check, ChevronDown, Download, FolderOpen, Gauge, Globe2, Link2, Network, Plus, Power, RefreshCw, Search, Server, Shield, Trash2, X } from 'lucide-react'
import { useToastStore } from '../store/toast'

type Takeover = 'none' | 'system' | 'tun'
type RouteMode = 'rule' | 'whitelist' | 'blacklist' | 'global' | 'direct'
type RuleType = 'process_name' | 'process_path' | 'domain' | 'domain_suffix' | 'domain_keyword' | 'ip_cidr' | 'port' | 'protocol' | 'rule_set'
type RuleAction = 'proxy' | 'direct' | 'block'
interface Node { id: string; name: string; server: string; serverPort: number; source: string; insecure?: boolean }
interface Subscription { id: string; name: string; urlMasked: string; enabled: boolean; updateHours: number; lastUpdated?: number; nextUpdate?: number; error?: string; nodeIds: string[]; userInfo?: { upload?: number; download?: number; total?: number; expire?: number } }
interface Rule { id: string; name: string; enabled: boolean; type: RuleType; values: string[]; action: RuleAction }
interface Settings { version: 1; enabled: boolean; takeover: Takeover; routeMode: RouteMode; selectedNodeId: string; mixedPort: number; apiPort: number; lanDirect: boolean; strictRoute: boolean; autoStart: boolean; builtinRuleSets: string[] }
interface RuntimeState { phase: string; running: boolean; message: string; coreInstalled: boolean; coreVersion?: string; activeNodeId?: string; takeover: Takeover; startedAt?: number; progress?: number }
interface Snapshot { settings: Settings; nodes: Node[]; subscriptions: Subscription[]; rules: Rule[]; state: RuntimeState; dataDir: string }
interface Connection { id?: string; upload?: number; download?: number; metadata?: { host?: string; destinationIP?: string; destinationPort?: string; process?: string; processPath?: string; network?: string; type?: string }; chains?: string[] }
interface RunningApplication { pid: number; name: string; displayName: string; path: string; title?: string }
type Tab = 'nodes' | 'rules' | 'connections' | 'logs' | 'settings'
type ImportKind = 'subscription' | 'uri'

const tabs: Array<{ id: Tab; label: string }> = [
  { id: 'nodes', label: '节点' }, { id: 'rules', label: '分流规则' },
  { id: 'connections', label: '实时连接' }, { id: 'logs', label: '日志' }, { id: 'settings', label: '设置' },
]
const ruleLabels: Record<RuleType, string> = { process_name: '应用进程名', process_path: '应用路径', domain: '完整域名', domain_suffix: '域名后缀', domain_keyword: '域名关键词', ip_cidr: 'IP / CIDR', port: '目标端口', protocol: '协议', rule_set: '远程规则集' }
const actionLabels: Record<RuleAction, string> = { proxy: '代理', direct: '直连', block: '拒绝' }
const builtinRuleSets = [
  { id: 'ads', name: '广告拦截', description: '常见广告与追踪域名', action: '拒绝' },
  { id: 'ai', name: 'AI 服务', description: 'OpenAI、Claude、Gemini 等', action: '代理' },
  { id: 'github', name: 'GitHub', description: '代码、Release与Copilot', action: '代理' },
  { id: 'steam', name: 'Steam', description: '商店与社区服务', action: '代理' },
  { id: 'microsoft', name: 'Microsoft', description: '微软海外服务', action: '代理' },
  { id: 'apple', name: 'Apple', description: 'Apple 海外服务', action: '代理' },
  { id: 'telegram', name: 'Telegram', description: 'Telegram域名与服务', action: '代理' },
  { id: 'youtube', name: 'YouTube', description: 'YouTube视频服务', action: '代理' },
  { id: 'netflix', name: 'Netflix', description: 'Netflix流媒体', action: '代理' },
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
  const [ruleType, setRuleType] = useState<RuleType>('process_path')
  const [ruleValue, setRuleValue] = useState('')
  const [ruleAction, setRuleAction] = useState<RuleAction>('proxy')
  const [programOpen, setProgramOpen] = useState(false)
  const [programs, setPrograms] = useState<RunningApplication[]>([])
  const [programQuery, setProgramQuery] = useState('')
  const [programsBusy, setProgramsBusy] = useState(false)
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
  function showProgramPicker() {
    setProgramOpen(true)
    setProgramQuery('')
    void loadRunningApplications()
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
    if (!importOpen && !programOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setImportOpen(false)
      setProgramOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [importOpen, programOpen])

  const selected = snapshot?.nodes.find(node => node.id === snapshot.settings.selectedNodeId)
  const connectionTotals = useMemo(() => connections.reduce((sum, item) => ({ up: sum.up + (item.upload || 0), down: sum.down + (item.download || 0) }), { up: 0, down: 0 }), [connections])
  const filteredPrograms = useMemo(() => {
    const query = programQuery.trim().toLocaleLowerCase()
    if (!query) return programs
    return programs.filter(application => [application.displayName, application.name, application.title, application.path].some(value => value?.toLocaleLowerCase().includes(query)))
  }, [programQuery, programs])
  const selectedApplication = programs.find(application => ruleType === 'process_path'
    ? application.path.toLocaleLowerCase() === ruleValue.toLocaleLowerCase()
    : application.name.toLocaleLowerCase() === ruleValue.toLocaleLowerCase())
  if (!snapshot) return <div className="flex h-full items-center justify-center text-secondary">加载代理模块…</div>
  const current = snapshot

  async function patchSettings(patch: Partial<Settings>) {
    const value = await run('settings', () => window.electron.invoke<Snapshot>('proxy:updateSettings', patch))
    if (value) setSnapshot(value)
  }
  async function power() {
    const value = await run('power', () => window.electron.invoke<Snapshot>(current.state.running ? 'proxy:stop' : 'proxy:start'))
    if (value) setSnapshot(value)
  }
  async function saveRules(rules: Rule[]) {
    const value = await run('rules', () => window.electron.invoke<Snapshot>('proxy:replaceRules', rules))
    if (value) setSnapshot(value)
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
  function moveRule(index: number, direction: -1 | 1) {
    const target = index + direction
    if (target < 0 || target >= current.rules.length) return
    const next = [...current.rules]; [next[index], next[target]] = [next[target], next[index]]; void saveRules(next)
  }

  function renderNodeCard(node: Node) {
    const active = node.id === snapshot!.settings.selectedNodeId
    return <div key={node.id} className={`rounded-xl p-4 ${active ? 'bg-accent/[0.07] ring-1 ring-accent/25' : 'bg-primary/60 hover:bg-primaryDark/70'}`}>
      <div className="flex items-start gap-3"><div className={`mt-0.5 flex h-8 w-8 items-center justify-center rounded-lg ${active ? 'bg-accent/15 text-accent' : 'bg-white/5 text-secondary'}`}><Globe2 size={15} /></div><div className="min-w-0 flex-1"><p className="truncate text-[12px] font-semibold text-secondaryDark">{node.name}</p><p className="mt-1 truncate font-mono text-[9px] text-secondary">{node.server}:{node.serverPort} · Hysteria 2{node.insecure ? ' · TLS不验证' : ''}</p></div>{active && <span className="flex items-center gap-1 text-[9px] text-accent"><Check size={10} />当前</span>}</div>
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

      {tab === 'rules' && <div className="space-y-4">
        <section className="rounded-xl border border-dividerLight bg-primary/40 p-4">
          <div className="flex items-center"><div><h2 className="text-[12px] font-semibold text-secondaryDark">内置常用规则集</h2><p className="mt-1 text-[9px] text-secondary">随核心自动下载并每24小时更新，可与顶部路由模式组合使用。</p></div><span className="ml-auto text-[9px] text-secondary">已启用 {snapshot.settings.builtinRuleSets.length} 项</span></div>
          <div className="mt-3 grid grid-cols-2 gap-2 xl:grid-cols-3">{builtinRuleSets.map(item => { const enabled = snapshot.settings.builtinRuleSets.includes(item.id); return <button key={item.id} disabled={snapshot.state.running} onClick={() => void patchSettings({ builtinRuleSets: enabled ? snapshot.settings.builtinRuleSets.filter(id => id !== item.id) : [...snapshot.settings.builtinRuleSets, item.id] })} className={`flex items-center rounded-lg border px-3 py-2.5 text-left ${enabled ? 'border-accent/40 bg-accent/[0.06]' : 'border-dividerLight bg-primary hover:border-dividerDark'} disabled:opacity-50`}><span className={`mr-3 flex h-5 w-5 items-center justify-center rounded ${enabled ? 'bg-accent text-white' : 'bg-white/5 text-transparent'}`}><Check size={11} /></span><span className="min-w-0 flex-1"><span className="block text-[10px] font-semibold text-secondaryDark">{item.name}</span><span className="block truncate text-[8px] text-secondary">{item.description}</span></span><span className={`ml-2 text-[8px] ${item.action === '拒绝' ? 'text-red-400' : 'text-accent'}`}>{item.action}</span></button> })}</div>
        </section>
        <div className="rounded-xl border border-dividerLight bg-primary/40 p-4">
          <div className="flex gap-2">
            <select value={ruleType} onChange={event => { setRuleType(event.target.value as RuleType); setRuleValue('') }} className="rounded-lg border border-dividerLight bg-primary px-3 text-[10px] text-secondary outline-none">{Object.entries(ruleLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            {ruleType === 'process_path' || ruleType === 'process_name'
              ? <button onClick={showProgramPicker} className="flex min-w-0 flex-1 items-center rounded-lg border border-dividerLight bg-primary px-3 py-2 text-left hover:border-accent/50">
                <AppWindow size={14} className="mr-2 flex-shrink-0 text-accent" />
                <span className="min-w-0 flex-1"><span className={`block truncate text-[10px] ${ruleValue ? 'text-secondaryDark' : 'text-secondary'}`}>{selectedApplication?.displayName || (ruleValue ? ruleValue.split(/[\\/]/).pop() : '选择正在运行的程序')}</span>{ruleValue && <span className="mt-0.5 block truncate font-mono text-[8px] text-secondary">{ruleValue}</span>}</span>
                <ChevronDown size={12} className="ml-2 flex-shrink-0 text-secondary" />
              </button>
              : <Input value={ruleValue} onChange={event => setRuleValue(event.target.value)} placeholder={ruleType === 'rule_set' ? 'https://…/rules.srs 或 source JSON' : '多个值用逗号分隔'} className="flex-1" />}
            <select value={ruleAction} onChange={event => setRuleAction(event.target.value as RuleAction)} className="rounded-lg border border-dividerLight bg-primary px-3 text-[10px] text-secondary outline-none"><option value="proxy">走代理</option><option value="direct">直连</option><option value="block">拒绝</option></select>
            <button disabled={!ruleValue.trim()} onClick={() => { const values = ruleValue.split(/[,\n]/).map(value => value.trim()).filter(Boolean); if (!values.length) return; const rule: Rule = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name: `${ruleLabels[ruleType]}：${selectedApplication?.displayName || values[0]}`, enabled: true, type: ruleType, values, action: ruleAction }; void saveRules([...snapshot.rules, rule]); setRuleValue('') }} className="rounded-lg bg-accent px-3 text-[10px] text-white disabled:opacity-30"><Plus size={12} /></button>
          </div>
          <p className="mt-2 text-[9px] text-secondary">规则从上到下匹配；应用规则可直接从当前运行程序中选择，在 TUN 模式下最可靠。</p>
        </div>
        <div className="space-y-2">{snapshot.rules.map((rule, index) => <div key={rule.id} className="flex items-center rounded-xl border border-dividerLight bg-primary/40 px-4 py-3"><Toggle disabled={snapshot.state.running} value={rule.enabled} onChange={enabled => void saveRules(snapshot.rules.map(value => value.id === rule.id ? { ...value, enabled } : value))} /><div className="ml-3 min-w-0 flex-1"><p className="truncate text-[11px] text-secondaryDark">{rule.name}</p><p className="mt-1 truncate font-mono text-[9px] text-secondary">{rule.values.join(', ')}</p></div><span className={`mr-3 rounded px-2 py-0.5 text-[9px] ${rule.action === 'proxy' ? 'bg-accent/10 text-accent' : rule.action === 'block' ? 'bg-red-500/10 text-red-400' : 'bg-blue-500/10 text-blue-400'}`}>{actionLabels[rule.action]}</span><button disabled={index === 0 || snapshot.state.running} onClick={() => moveRule(index, -1)} className="p-1 text-secondary disabled:opacity-20"><ArrowUp size={12} /></button><button disabled={index === snapshot.rules.length - 1 || snapshot.state.running} onClick={() => moveRule(index, 1)} className="p-1 text-secondary disabled:opacity-20"><ArrowDown size={12} /></button><button disabled={snapshot.state.running} onClick={() => void saveRules(snapshot.rules.filter(value => value.id !== rule.id))} className="ml-1 p-1 text-secondary hover:text-red-400 disabled:opacity-20"><Trash2 size={12} /></button></div>)}</div>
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
            <p className="text-[8px] leading-4 text-secondary">支持 v2rayN Base64、Hysteria2 URI 列表、Clash YAML 和 sing-box JSON，订阅凭据会加密存储。</p>
          </div> : <div>
            <textarea autoFocus value={manual} onChange={event => setManual(event.target.value)} placeholder="粘贴 hysteria2://…，可一行一个" className="h-28 w-full resize-none rounded-lg border border-dividerLight bg-primary p-3 font-mono text-[10px] outline-none focus:border-accent" />
            <p className="mt-2 text-[8px] text-secondary">可以一次粘贴多个节点 URI，每行一个。</p>
          </div>}
          <div className="mt-5 flex justify-end gap-2"><button onClick={() => setImportOpen(false)} className="rounded-lg px-4 py-2 text-[10px] text-secondary hover:bg-white/5">取消</button><button disabled={(importKind === 'subscription' ? !subUrl.trim() : !manual.trim()) || busy === 'add-sub' || busy === 'manual'} onClick={() => void submitImport()} className="rounded-lg bg-accent px-4 py-2 text-[10px] font-semibold text-white hover:bg-accentLight disabled:opacity-30">{busy === 'add-sub' || busy === 'manual' ? '导入中…' : '导入'}</button></div>
        </div>
      </div>
    </div>}

    {programOpen && <div onMouseDown={() => setProgramOpen(false)} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm">
      <div onMouseDown={event => event.stopPropagation()} className="flex max-h-[75vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-dividerDark bg-popover shadow-2xl">
        <div className="flex items-center border-b border-dividerLight px-5 py-4"><div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/10 text-accent"><AppWindow size={16} /></div><div className="ml-3"><h2 className="text-[12px] font-semibold text-secondaryDark">选择运行中的程序</h2><p className="mt-0.5 text-[9px] text-secondary">选中后自动读取进程名称和程序路径</p></div><button onClick={() => setProgramOpen(false)} className="ml-auto rounded-lg p-1.5 text-secondary hover:bg-white/5 hover:text-secondaryDark"><X size={14} /></button></div>
        <div className="flex gap-2 border-b border-dividerLight p-3"><label className="flex min-w-0 flex-1 items-center rounded-lg border border-dividerLight bg-primary px-3 focus-within:border-accent"><Search size={13} className="mr-2 flex-shrink-0 text-secondary" /><input autoFocus value={programQuery} onChange={event => setProgramQuery(event.target.value)} placeholder="搜索程序名称、窗口或路径" className="min-w-0 flex-1 bg-transparent py-2 text-[10px] text-secondaryDark outline-none placeholder:text-secondary" /></label><button disabled={programsBusy} title="刷新程序列表" onClick={() => void loadRunningApplications()} className="rounded-lg bg-white/5 px-3 text-secondary hover:text-accent disabled:opacity-40"><RefreshCw size={13} className={programsBusy ? 'animate-spin' : ''} /></button></div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {programsBusy && !programs.length ? <div className="p-12 text-center text-[10px] text-secondary"><RefreshCw size={18} className="mx-auto mb-2 animate-spin opacity-60" />正在读取运行程序…</div> : filteredPrograms.map(application => {
            const selected = ruleType === 'process_path' ? application.path.toLocaleLowerCase() === ruleValue.toLocaleLowerCase() : application.name.toLocaleLowerCase() === ruleValue.toLocaleLowerCase()
            return <button key={application.path} onClick={() => { setRuleValue(ruleType === 'process_path' ? application.path : application.name); setProgramOpen(false) }} className={`flex w-full items-center rounded-xl px-3 py-2.5 text-left ${selected ? 'bg-accent/10' : 'hover:bg-white/[0.04]'}`}>
              <span className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg ${selected ? 'bg-accent/15 text-accent' : 'bg-white/5 text-secondary'}`}><AppWindow size={16} /></span>
              <span className="ml-3 min-w-0 flex-1"><span className="flex items-center gap-2"><span className="truncate text-[10px] font-semibold text-secondaryDark">{application.displayName}</span><span className="flex-shrink-0 font-mono text-[8px] text-secondary">{application.name}</span></span>{application.title && <span className="mt-0.5 block truncate text-[8px] text-secondary">{application.title}</span>}<span className="mt-0.5 block truncate font-mono text-[8px] text-secondary/70">{application.path}</span></span>
              {selected && <Check size={14} className="ml-3 flex-shrink-0 text-accent" />}
            </button>
          })}
          {!programsBusy && !filteredPrograms.length && <div className="p-12 text-center text-[10px] text-secondary"><AppWindow size={20} className="mx-auto mb-2 opacity-40" />{programQuery ? '没有匹配的运行程序' : '没有读取到可选择的程序'}</div>}
        </div>
        <div className="border-t border-dividerLight px-4 py-2 text-[8px] text-secondary">共 {filteredPrograms.length} 个程序 · 如果目标程序刚启动，请点击刷新</div>
      </div>
    </div>}
  </div>
}
