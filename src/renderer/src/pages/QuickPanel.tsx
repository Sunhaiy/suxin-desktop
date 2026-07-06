import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Clock3, Folder, MessageSquareText, Search, Send, Terminal, Trash2, X } from 'lucide-react'
import MemoTimeline from '../components/Memos/MemoTimeline'

interface Memo { id: string; text: string; createdAt: number; updatedAt: number; tags: string[]; fields: Record<string, string> }
interface MemoPage { items: Memo[]; nextCursor: number | null }
type MemoChange = { type: 'added'; memo: Memo } | { type: 'deleted'; id: string }
interface QuickApp {
  id: string; name: string; path: string
  kind: 'app' | 'folder' | 'terminal'
  source: 'start-menu' | 'desktop' | 'system'
}
type Suggestion =
  | { kind: 'app'; label: string; value: string; app: QuickApp }
  | { kind: 'recent' | 'search'; label: string; value: string }
type PanelTab = 'search' | 'memo'

function formatTime(time: number): string {
  return new Date(time).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

function AppIcon({ app }: { app: QuickApp }) {
  const [icon, setIcon] = useState('')
  useEffect(() => { void window.electron.invoke<string>('quick:getAppIcon', app.path).then(setIcon) }, [app.path])
  if (icon) return <img src={icon} alt="" className="h-6 w-6 object-contain" />
  if (app.kind === 'folder') return <Folder size={15} />
  if (app.kind === 'terminal') return <Terminal size={15} />
  return <span>{app.name.slice(0, 1).toUpperCase()}</span>
}

export default function QuickPanel() {
  const [tab, setTab] = useState<PanelTab>('search')
  const [query, setQuery] = useState('')
  const [memoText, setMemoText] = useState('')
  const [memos, setMemos] = useState<Memo[]>([])
  const [dataFile, setDataFile] = useState('')
  const [memoCursor, setMemoCursor] = useState<number | null>(null)
  const [memoQuery, setMemoQuery] = useState('')
  const [apps, setApps] = useState<QuickApp[]>([])
  const [recent, setRecent] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('quick:recent-searches') ?? '[]') } catch { return [] }
  })
  const [selectedIndex, setSelectedIndex] = useState(0)
  const searchRef = useRef<HTMLInputElement>(null)
  const memoRef = useRef<HTMLTextAreaElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const suggestions = useMemo<Suggestion[]>(() => {
    const value = query.trim().toLocaleLowerCase('zh-CN')
    if (!value) return recent.slice(0, 6).map(item => ({ kind: 'recent', label: item, value: item }))
    const appMatches: Suggestion[] = apps
      .filter(app => app.name.toLocaleLowerCase('zh-CN').includes(value))
      .sort((a, b) => {
        const score = (app: QuickApp) => {
          const name = app.name.toLocaleLowerCase('zh-CN')
          const match = name === value ? 0 : name.startsWith(value) ? 1 : name.split(/\s+/).some(word => word.startsWith(value)) ? 2 : 3
          const source = app.source === 'system' ? -0.3 : app.source === 'desktop' ? -0.15 : 0
          return match + source
        }
        return score(a) - score(b) || a.name.length - b.name.length
      })
      .slice(0, 7)
      .map(app => ({ kind: 'app', label: app.name, value: app.path, app }))
    const recentMatches: Suggestion[] = recent
      .filter(item => item.toLocaleLowerCase('zh-CN').includes(value) && item.toLocaleLowerCase('zh-CN') !== value)
      .slice(0, 3)
      .map(item => ({ kind: 'recent', label: item, value: item }))
    return [...appMatches, ...recentMatches, { kind: 'search', label: query.trim(), value: query.trim() }]
  }, [apps, query, recent])

  useEffect(() => {
    void Promise.all([
      window.electron.invoke<MemoPage>('quick:listMemos', { limit: 50 }).then(page => { setMemos(page.items); setMemoCursor(page.nextCursor) }),
      window.electron.invoke<string>('quick:getDataFile').then(setDataFile),
      window.electron.invoke<QuickApp[]>('quick:getApps').then(setApps),
    ])
    const removeFocus = window.electron.on('quick:focus', () => {
      setTab('search')
      void window.electron.invoke<QuickApp[]>('quick:refreshApps').then(setApps)
      setTimeout(() => searchRef.current?.focus(), 30)
    })
    const removeMemoSync = window.electron.on('quick:memosChanged', value => {
      const change = value as MemoChange
      setMemos(items => change.type === 'added' ? [...items, change.memo] : items.filter(memo => memo.id !== change.id))
    })
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); void window.electron.invoke('quick:hide') }
      if (event.key === 'Tab') { event.preventDefault(); setTab(value => value === 'search' ? 'memo' : 'search') }
    }
    window.addEventListener('keydown', onKey, true)
    setTimeout(() => searchRef.current?.focus(), 60)
    return () => { removeFocus(); removeMemoSync(); window.removeEventListener('keydown', onKey, true) }
  }, [])

  useEffect(() => {
    setTimeout(() => {
      if (tab === 'search') searchRef.current?.focus()
      else { memoRef.current?.focus(); listRef.current?.scrollTo({ top: listRef.current.scrollHeight }) }
    }, 20)
  }, [tab, memos.length])

  useEffect(() => {
    const query = memoQuery.trim()
    if (!query) {
      void window.electron.invoke<MemoPage>('quick:listMemos', { limit: 50 }).then(page => { setMemos(page.items); setMemoCursor(page.nextCursor) })
      return
    }
    const timer = setTimeout(() => {
      void window.electron.invoke<Memo[]>('quick:searchMemos', { query, field: 'all', limit: 100 }).then(items => {
        setMemos(items); setMemoCursor(null)
      })
    }, 180)
    return () => clearTimeout(timer)
  }, [memoQuery])

  useEffect(() => { setSelectedIndex(0) }, [query])

  function submitSearch(value = query) {
    const text = value.trim()
    if (!text) return
    const next = [text, ...recent.filter(item => item !== text)].slice(0, 8)
    setRecent(next)
    localStorage.setItem('quick:recent-searches', JSON.stringify(next))
    void window.electron.invoke('quick:search', text)
    setQuery('')
  }

  function executeSuggestion(suggestion = suggestions[selectedIndex]) {
    if (!suggestion) { submitSearch(); return }
    if (suggestion.kind === 'app') void window.electron.invoke('quick:openApp', suggestion.app.path)
    else submitSearch(suggestion.value)
  }

  async function sendMemo() {
    const text = memoText.trim()
    if (!text) return
    const memo = await window.electron.invoke<Memo | null>('quick:addMemo', text)
    if (memo) setMemos(items => items.some(item => item.id === memo.id) ? items : [...items, memo])
    setMemoText('')
  }

  async function deleteMemo(memo: Memo) {
    if (!window.confirm(`删除这条备忘？\n\n${memo.text.slice(0, 80)}`)) return
    const deleted = await window.electron.invoke<boolean>('quick:deleteMemo', memo.id)
    if (deleted) setMemos(items => items.filter(item => item.id !== memo.id))
  }

  function jumpToMemo(id: string) {
    const item = listRef.current?.querySelector<HTMLElement>(`[data-memo-id="${id}"]`)
    item?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden rounded-xl border border-white/10 bg-[#191919] text-secondaryDark shadow-2xl">
      <header className="flex h-12 flex-shrink-0 items-center border-b border-white/5 px-3" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
        <div className="flex gap-1" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <button onClick={() => setTab('search')} className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] ${tab === 'search' ? 'bg-accent/15 text-accent' : 'text-secondary hover:bg-white/5'}`}><Search size={13} />搜索</button>
          <button onClick={() => setTab('memo')} className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] ${tab === 'memo' ? 'bg-accent/15 text-accent' : 'text-secondary hover:bg-white/5'}`}><MessageSquareText size={13} />备忘 <span className="opacity-50">{memos.length}</span></button>
        </div>
        <span className="ml-auto mr-3 text-[10px] text-secondary opacity-40">Tab 切换 · Esc 收起</span>
        <button onClick={() => window.electron.invoke('quick:hide')} className="rounded p-1.5 text-secondary hover:bg-white/5 hover:text-white" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}><X size={14} /></button>
      </header>

      {tab === 'search' ? (
        <main className="flex flex-1 flex-col p-5">
          <div className="flex items-center gap-3 rounded-xl bg-white/[0.055] px-4 py-3 ring-1 ring-white/5 focus-within:ring-accent/50">
            <Search size={18} className="text-accent" />
            <input ref={searchRef} value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedIndex(index => Math.min(suggestions.length - 1, index + 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex(index => Math.max(0, index - 1)) }
              else if (e.key === 'Enter') { e.preventDefault(); executeSuggestion() }
            }}
              placeholder="搜索内容或输入网址…" className="min-w-0 flex-1 bg-transparent text-[17px] text-white outline-none placeholder:text-secondary" />
            <kbd className="rounded bg-black/30 px-2 py-1 text-[10px] text-secondary">Enter</kbd>
          </div>
          <p className="mt-3 text-[10px] text-secondary opacity-50">应用会直接启动；网址直接打开；其他内容使用 Bing 搜索</p>
          <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
            <p className="mb-2 flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-secondary"><Clock3 size={11} />{query.trim() ? '即时建议' : '最近搜索'}</p>
            <div className="space-y-1">
              {suggestions.map((suggestion, index) => (
                <button key={`${suggestion.kind}-${suggestion.value}`} onMouseEnter={() => setSelectedIndex(index)} onClick={() => executeSuggestion(suggestion)}
                  className={`flex w-full items-center rounded-lg px-3 py-2 text-left transition-colors ${selectedIndex === index ? 'bg-white/[0.065] text-white' : 'text-secondary hover:bg-white/[0.04]'}`}>
                  <span className={`mr-2 flex h-7 w-7 items-center justify-center rounded-md text-[11px] ${suggestion.kind === 'app' ? 'bg-blue-500/15 text-blue-400' : 'bg-accent/10 text-accent'}`}>
                    {suggestion.kind === 'app' ? <AppIcon app={suggestion.app} /> : <Search size={12} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12px]">{suggestion.kind === 'search' ? `搜索“${suggestion.label}”` : suggestion.label}</span>
                  <span className="text-[9px] uppercase tracking-wide opacity-35">{suggestion.kind === 'app' ? (suggestion.app.kind === 'folder' ? '文件夹' : suggestion.app.kind === 'terminal' ? '终端' : suggestion.app.source === 'desktop' ? '桌面' : '应用') : suggestion.kind === 'recent' ? '历史' : '网络搜索'}</span>
                </button>
              ))}
              {!suggestions.length && <p className="px-3 py-8 text-center text-[11px] text-secondary opacity-35">输入应用名称或搜索内容</p>}
            </div>
          </div>
        </main>
      ) : (
        <main className="flex min-h-0 flex-1 flex-col">
          <div className="border-b border-white/5 px-3 py-2">
            <label className="flex items-center gap-2 rounded-lg bg-white/[0.035] px-3 py-1.5"><Search size={11} className="text-secondary" /><input value={memoQuery} onChange={event => setMemoQuery(event.target.value)} placeholder="搜索内容；精确字段可输入 项目=关键词" className="min-w-0 flex-1 bg-transparent text-[11px] text-secondaryDark outline-none" /></label>
          </div>
          <div className="flex min-h-0 flex-1">
            <MemoTimeline memos={memos} onJump={jumpToMemo} compact />
          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
            {memoCursor && !memoQuery && <button onClick={async () => {
              const page = await window.electron.invoke<MemoPage>('quick:listMemos', { before: memoCursor, limit: 50 })
              setMemos(items => [...page.items, ...items]); setMemoCursor(page.nextCursor)
            }} className="mx-auto block rounded-full bg-white/5 px-3 py-1 text-[10px] text-secondary hover:text-accent">加载更早记录</button>}
            {!memos.length && <div className="flex h-full flex-col items-center justify-center text-secondary opacity-35"><MessageSquareText size={30} /><p className="mt-2 text-[12px]">像给自己发消息一样记点东西</p></div>}
            {memos.map(memo => (
              <div key={memo.id} data-memo-id={memo.id} className="group ml-auto max-w-[82%]">
                <div onContextMenu={e => { e.preventDefault(); void deleteMemo(memo) }} className="whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-accent/80 px-4 py-2.5 text-[13px] leading-relaxed text-white shadow">{memo.text}</div>
                <div className="mt-1 flex items-center justify-end gap-1 text-[9px] text-secondary opacity-45"><Check size={9} />{formatTime(memo.createdAt)}<button onClick={() => deleteMemo(memo)} className="ml-1 opacity-0 transition-opacity group-hover:opacity-100"><Trash2 size={10} /></button></div>
              </div>
            ))}
          </div>
          </div>
          <div className="border-t border-white/5 p-3">
            <div className="flex items-end gap-2 rounded-xl bg-white/[0.045] p-2 focus-within:ring-1 focus-within:ring-accent/40">
              <textarea ref={memoRef} value={memoText} onChange={e => setMemoText(e.target.value)} onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendMemo() }
              }} placeholder="给自己发条备忘…" rows={2} className="max-h-24 min-h-[42px] flex-1 resize-none bg-transparent px-2 py-1 text-[13px] leading-relaxed text-white outline-none" />
              <button onClick={sendMemo} disabled={!memoText.trim()} className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent text-white disabled:opacity-25"><Send size={14} /></button>
            </div>
            <p className="mt-1.5 truncate px-1 text-[9px] text-secondary opacity-35">支持 #标签、字段：值 · Enter 发送 / Shift+Enter 换行 · {dataFile}</p>
          </div>
        </main>
      )}
    </div>
  )
}
