export type ProxyTakeover = 'none' | 'system' | 'tun'
export type ProxyRouteMode = 'rule' | 'whitelist' | 'blacklist' | 'global' | 'direct'
export type ProxyRuleAction = 'proxy' | 'direct' | 'block'
export type ProxyRuleType = 'process_name' | 'process_path' | 'domain' | 'domain_suffix' | 'domain_keyword' | 'ip_cidr' | 'port' | 'protocol' | 'rule_set'

export interface ProxyNode {
  id: string
  name: string
  type: 'hysteria2' | 'vless'
  server: string
  serverPort: number
  password?: string
  sni?: string
  insecure?: boolean
  obfs?: { type: 'salamander'; password: string }
  upMbps?: number
  downMbps?: number
  uuid?: string
  flow?: 'xtls-rprx-vision'
  publicKey?: string
  shortId?: string
  fingerprint?: string
  source: 'manual' | string
}

export interface ProxySubscription {
  id: string
  name: string
  url: string
  enabled: boolean
  updateHours: number
  lastUpdated?: number
  nextUpdate?: number
  error?: string
  nodeIds: string[]
  userInfo?: { upload?: number; download?: number; total?: number; expire?: number }
}

export interface ProxyRule {
  id: string
  name: string
  enabled: boolean
  type: ProxyRuleType
  values: string[]
  action: ProxyRuleAction
}

export interface RunningApplication {
  pid: number
  name: string
  displayName: string
  path: string
  title?: string
  icon?: string
}

export interface ProxySettings {
  version: 1
  enabled: boolean
  takeover: ProxyTakeover
  routeMode: ProxyRouteMode
  selectedNodeId: string
  mixedPort: number
  apiPort: number
  lanDirect: boolean
  strictRoute: boolean
  autoStart: boolean
  builtinRuleSets: string[]
}

export interface ProxyVault {
  version: 1
  nodes: ProxyNode[]
  subscriptions: ProxySubscription[]
}

export interface ProxyRuntimeState {
  phase: 'stopped' | 'starting' | 'running' | 'stopping' | 'error'
  running: boolean
  message: string
  startedAt?: number
  coreInstalled: boolean
  coreVersion?: string
  activeNodeId?: string
  takeover: ProxyTakeover
  progress?: number
}

export interface ProxySnapshot {
  settings: ProxySettings
  nodes: ProxyNode[]
  subscriptions: Array<Omit<ProxySubscription, 'url'> & { urlMasked: string }>
  rules: ProxyRule[]
  state: ProxyRuntimeState
  dataDir: string
}
