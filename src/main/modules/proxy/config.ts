import type { ProxyNode, ProxyRule, ProxySettings } from './types'
import { join } from 'path'

const BUILTIN_RULE_SETS: Record<string, { tag: string; file: string; action: 'proxy' | 'block' }> = {
  ads: { tag: 'geosite-category-ads-all', file: 'geosite-category-ads-all.srs', action: 'block' },
  ai: { tag: 'geosite-category-ai-chat-not-cn', file: 'geosite-category-ai-chat-not-cn.srs', action: 'proxy' },
  github: { tag: 'geosite-github', file: 'geosite-github.srs', action: 'proxy' },
  steam: { tag: 'geosite-steam', file: 'geosite-steam.srs', action: 'proxy' },
  microsoft: { tag: 'geosite-microsoft', file: 'geosite-microsoft.srs', action: 'proxy' },
  apple: { tag: 'geosite-apple', file: 'geosite-apple.srs', action: 'proxy' },
  telegram: { tag: 'geosite-telegram', file: 'geosite-telegram.srs', action: 'proxy' },
  youtube: { tag: 'geosite-youtube', file: 'geosite-youtube.srs', action: 'proxy' },
  netflix: { tag: 'geosite-netflix', file: 'geosite-netflix.srs', action: 'proxy' },
}

function outboundTag(id: string): string { return `node-${id}` }

function nodeOutbound(node: ProxyNode) {
  if (node.type === 'vless') {
    if (!node.uuid || !node.publicKey) throw new Error(`VLESS Reality 节点配置不完整：${node.name}`)
    return {
      type: 'vless', tag: outboundTag(node.id), server: node.server, server_port: node.serverPort,
      uuid: node.uuid, ...(node.flow ? { flow: node.flow } : {}), network: 'tcp',
      tls: {
        enabled: true, server_name: node.sni || node.server, insecure: Boolean(node.insecure),
        utls: { enabled: true, fingerprint: node.fingerprint || 'chrome' },
        reality: { enabled: true, public_key: node.publicKey, short_id: node.shortId ?? '' },
      },
    }
  }
  return {
    type: 'hysteria2', tag: outboundTag(node.id), server: node.server, server_port: node.serverPort,
    password: node.password || '', up_mbps: node.upMbps, down_mbps: node.downMbps,
    ...(node.obfs ? { obfs: node.obfs } : {}),
    tls: { enabled: true, server_name: node.sni || node.server, insecure: Boolean(node.insecure) },
  }
}

function compileRule(rule: ProxyRule, ruleSetTags: string[] = []) {
  const key = rule.type
  if (key === 'rule_set') {
    if (!ruleSetTags.length) return null
    if (rule.action === 'block') return { rule_set: ruleSetTags, action: 'reject' }
    return { rule_set: ruleSetTags, action: 'route', outbound: rule.action }
  }
  const values = rule.type === 'port' ? rule.values.map(Number).filter(Number.isFinite) : rule.values
  if (!values.length) return null
  if (rule.action === 'block') return { [key]: values, action: 'reject' }
  return { [key]: values, action: 'route', outbound: rule.action }
}

export function buildConfig(settings: ProxySettings, nodes: ProxyNode[], rules: ProxyRule[], apiSecret: string, logPath: string, ruleDir: string) {
  const selected = nodes.some(node => node.id === settings.selectedNodeId) ? settings.selectedNodeId : nodes[0]?.id
  if (!selected) throw new Error('没有可用节点')
  const nodeTags = nodes.map(node => outboundTag(node.id))
  const inbounds: Record<string, unknown>[] = [{
    type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: settings.mixedPort,
  }]
  if (settings.takeover === 'tun') inbounds.push({
    type: 'tun', tag: 'tun-in', interface_name: 'SuXin-TUN', address: ['172.19.0.1/30'],
    auto_route: true, strict_route: settings.strictRoute, stack: 'mixed', mtu: 9000,
  })

  const routeRules: Record<string, unknown>[] = []
  const dnsRules: Record<string, unknown>[] = []
  const remoteRuleSets = new Map<string, Record<string, unknown>>()
  const addRemote = (tag: string, url: string, downloadDetour = 'proxy') => remoteRuleSets.set(tag, {
    tag, type: 'remote', format: 'binary', url, download_detour: downloadDetour, update_interval: '24h',
  })
  const addLocal = (tag: string, file: string) => remoteRuleSets.set(tag, {
    tag, type: 'local', format: 'binary', path: join(ruleDir, file),
  })
  if (settings.takeover === 'tun') {
    routeRules.push({ inbound: ['tun-in'], action: 'sniff' }, { protocol: 'dns', action: 'hijack-dns' })
  }
  routeRules.push({ ip_is_private: true, action: 'route', outbound: 'direct' })
  dnsRules.push(
    { clash_mode: 'Global', action: 'route', server: 'dns-proxy' },
    { clash_mode: 'Direct', action: 'route', server: 'dns-direct' },
  )
  for (const rule of rules.filter(value => value.enabled)) {
    const tags = rule.type === 'rule_set' ? rule.values.flatMap((url, index) => {
      if (!/^https?:\/\//i.test(url)) return []
      const tag = `remote-${rule.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(-16)}-${index}`
      remoteRuleSets.set(tag, { tag, type: 'remote', format: url.toLowerCase().endsWith('.srs') ? 'binary' : 'source', url, download_detour: 'proxy', update_interval: '24h' })
      return [tag]
    }) : []
    const compiled = compileRule(rule, tags)
    if (compiled) routeRules.push(compiled)
  }
  for (const id of settings.builtinRuleSets ?? []) {
    const preset = BUILTIN_RULE_SETS[id]
    if (!preset) continue
    addLocal(preset.tag, preset.file)
    routeRules.push(preset.action === 'block'
      ? { rule_set: [preset.tag], action: 'reject' }
      : { rule_set: [preset.tag], action: 'route', outbound: 'proxy' })
    if (preset.action === 'proxy') dnsRules.push({ rule_set: [preset.tag], action: 'route', server: 'dns-proxy' })
  }
  addLocal('geosite-geolocation-cn', 'geosite-geolocation-cn.srs')
  addLocal('geoip-cn', 'geoip-cn.srs')
  addLocal('geosite-gfw', 'geosite-gfw.srs')
  routeRules.push(
    { clash_mode: 'Global', action: 'route', outbound: 'proxy' },
    { clash_mode: 'Direct', action: 'route', outbound: 'direct' },
    { clash_mode: 'Whitelist', rule_set: ['geosite-geolocation-cn', 'geoip-cn'], action: 'route', outbound: 'direct' },
    { clash_mode: 'Blacklist', rule_set: ['geosite-gfw'], action: 'route', outbound: 'proxy' },
    { clash_mode: 'Whitelist', action: 'route', outbound: 'proxy' },
    { clash_mode: 'Blacklist', action: 'route', outbound: 'direct' },
    { clash_mode: 'Rule', action: 'route', outbound: 'proxy' },
  )
  dnsRules.push(
    { clash_mode: 'Whitelist', rule_set: ['geosite-geolocation-cn'], action: 'route', server: 'dns-direct' },
    { clash_mode: 'Blacklist', rule_set: ['geosite-gfw'], action: 'route', server: 'dns-proxy' },
    { clash_mode: 'Whitelist', action: 'route', server: 'dns-proxy' },
    { clash_mode: 'Blacklist', action: 'route', server: 'dns-direct' },
    { clash_mode: 'Rule', action: 'route', server: 'dns-proxy' },
  )
  const clashMode = { rule: 'Rule', whitelist: 'Whitelist', blacklist: 'Blacklist', global: 'Global', direct: 'Direct' }[settings.routeMode]
  return {
    log: { level: 'info', timestamp: true, output: logPath },
    dns: {
      servers: [
        { type: 'udp', tag: 'dns-direct', server: '223.5.5.5' },
        { type: 'https', tag: 'dns-proxy', server: '1.1.1.1', server_port: 443, detour: 'proxy' },
      ],
      rules: [{ domain_suffix: ['.cn'], action: 'route', server: 'dns-direct' }, ...dnsRules],
      final: 'dns-proxy', strategy: 'prefer_ipv4',
    },
    inbounds,
    outbounds: [
      ...nodes.map(nodeOutbound),
      { type: 'selector', tag: 'proxy', outbounds: nodeTags, default: outboundTag(selected), interrupt_exist_connections: true },
      { type: 'direct', tag: 'direct' },
    ],
    route: {
      rules: routeRules,
      rule_set: [...remoteRuleSets.values()],
      final: 'proxy',
      auto_detect_interface: true,
      default_domain_resolver: 'dns-direct',
    },
    experimental: {
      cache_file: { enabled: true, path: 'cache/cache.db', store_fakeip: true },
      clash_api: { external_controller: `127.0.0.1:${settings.apiPort}`, secret: apiSecret, default_mode: clashMode },
    },
  }
}
