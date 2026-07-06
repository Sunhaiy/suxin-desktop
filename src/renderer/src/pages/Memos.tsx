import { useEffect, useRef, useState } from 'react'
import { Check, MessageSquareText, Search, Send, Trash2 } from 'lucide-react'
import MemoTimeline from '../components/Memos/MemoTimeline'

interface Memo { id: string; text: string; createdAt: number; updatedAt: number; tags: string[]; fields: Record<string, string> }
interface MemoPage { items: Memo[]; nextCursor: number | null }
type MemoChange = { type: 'added'; memo: Memo } | { type: 'deleted'; id: string }

function formatTime(time: number): string {
  return new Date(time).toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  })
}

export default function Memos() {
  const [memos, setMemos] = useState<Memo[]>([])
  const [text, setText] = useState('')
  const [dataFile, setDataFile] = useState('')
  const [cursor, setCursor] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const [field, setField] = useState('all')
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.electron.invoke<MemoPage>('quick:listMemos', { limit: 100 }).then(page => { setMemos(page.items); setCursor(page.nextCursor) })
    void window.electron.invoke<string>('quick:getDataFile').then(setDataFile)
    return window.electron.on('quick:memosChanged', value => {
      const change = value as MemoChange
      setMemos(items => change.type === 'added' ? [...items, change.memo] : items.filter(memo => memo.id !== change.id))
    })
  }, [])

  useEffect(() => {
    const value = query.trim()
    if (!value) {
      void window.electron.invoke<MemoPage>('quick:listMemos', { limit: 100 }).then(page => { setMemos(page.items); setCursor(page.nextCursor) })
      return
    }
    const timer = setTimeout(() => {
      void window.electron.invoke<Memo[]>('quick:searchMemos', { query: value, field, limit: 300 }).then(items => { setMemos(items); setCursor(null) })
    }, 180)
    return () => clearTimeout(timer)
  }, [query, field])

  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight }) }, [memos.length])

  async function send() {
    const content = text.trim()
    if (!content) return
    const memo = await window.electron.invoke<Memo | null>('quick:addMemo', content)
    if (memo) setMemos(items => items.some(item => item.id === memo.id) ? items : [...items, memo])
    setText('')
  }

  async function remove(memo: Memo) {
    if (!window.confirm(`删除这条备忘？\n\n${memo.text.slice(0, 100)}`)) return
    const deleted = await window.electron.invoke<boolean>('quick:deleteMemo', memo.id)
    if (deleted) setMemos(items => items.filter(item => item.id !== memo.id))
  }

  function jumpToMemo(id: string) {
    listRef.current?.querySelector<HTMLElement>(`[data-memo-id="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center border-b border-dividerLight px-4 py-2.5">
        <MessageSquareText size={15} className="mr-2 text-accent" />
        <span className="text-[13px] font-semibold text-secondaryDark">我的备忘</span>
        <span className="ml-2 text-[10px] text-secondary">{memos.length} 条</span>
        <label className="ml-auto flex w-72 items-center gap-2 rounded-lg bg-primaryDark px-3 py-1.5"><Search size={11} className="text-secondary" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索备忘；精确字段用 项目=关键词" className="min-w-0 flex-1 bg-transparent text-[11px] text-secondaryDark outline-none" /></label>
        <select value={field} onChange={event => setField(event.target.value)} className="ml-2 rounded-lg bg-primaryDark px-2 py-1.5 text-[10px] text-secondary outline-none"><option value="all">全部内容</option><option value="text">正文</option><option value="tags">标签</option><option value="fields">结构化字段</option></select>
      </div>
      <div className="flex min-h-0 flex-1">
        <MemoTimeline memos={memos} onJump={jumpToMemo} />
      <div ref={listRef} className="flex-1 space-y-4 overflow-y-auto px-8 py-5">
        {cursor && !query && <button onClick={async () => {
          const page = await window.electron.invoke<MemoPage>('quick:listMemos', { before: cursor, limit: 100 })
          setMemos(items => [...page.items, ...items]); setCursor(page.nextCursor)
        }} className="mx-auto block rounded-full bg-white/5 px-4 py-1.5 text-[10px] text-secondary hover:text-accent">加载更早记录</button>}
        {!memos.length && <div className="flex h-full flex-col items-center justify-center text-secondary opacity-30"><MessageSquareText size={40} /><p className="mt-3 text-[13px]">给自己发第一条消息吧</p></div>}
        {memos.map(memo => (
          <div key={memo.id} data-memo-id={memo.id} className="group ml-auto max-w-[72%]">
            <div onContextMenu={event => { event.preventDefault(); void remove(memo) }} className="whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-accent/80 px-4 py-3 text-[13px] leading-relaxed text-white shadow">{memo.text}</div>
            <div className="mt-1 flex items-center justify-end gap-1 text-[9px] text-secondary opacity-45"><Check size={9} />{formatTime(memo.createdAt)}<button onClick={() => remove(memo)} className="ml-1 opacity-0 group-hover:opacity-100"><Trash2 size={10} /></button></div>
          </div>
        ))}
      </div>
      </div>
      <div className="border-t border-dividerLight p-4">
        <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-xl bg-primaryDark p-2 ring-1 ring-white/5 focus-within:ring-accent/40">
          <textarea value={text} onChange={event => setText(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() }
          }} rows={2} placeholder="写点什么…" className="max-h-32 min-h-[44px] flex-1 resize-none bg-transparent px-2 py-1 text-[13px] text-secondaryDark outline-none" />
          <button onClick={send} disabled={!text.trim()} className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent text-white disabled:opacity-25"><Send size={14} /></button>
        </div>
        <p className="mx-auto mt-1.5 max-w-3xl truncate px-1 text-[9px] text-secondary opacity-35">支持 #标签、字段：值；精确查字段可搜索“字段=关键词” · {dataFile}</p>
      </div>
    </div>
  )
}
