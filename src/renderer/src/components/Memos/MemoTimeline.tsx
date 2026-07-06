export interface TimelineMemo { id: string; text: string; createdAt: number }

export default function MemoTimeline({ memos, onJump, compact = false }: {
  memos: TimelineMemo[]; onJump: (id: string) => void; compact?: boolean
}) {
  if (!memos.length) return null
  const maxTicks = compact ? 36 : 60
  const step = Math.max(1, Math.ceil(memos.length / maxTicks))
  const ticks = memos.filter((_, index) => index % step === 0 || index === memos.length - 1)
  return (
    <aside className={`${compact ? 'w-8' : 'w-10'} relative flex flex-shrink-0 flex-col items-center justify-around border-r border-white/5 py-3`}>
      <div className="absolute inset-y-3 left-1/2 w-px -translate-x-1/2 bg-white/10" />
      {ticks.map((memo, index) => {
        const major = index === 0 || index === ticks.length - 1 || index % 5 === 0
        return (
          <button key={memo.id} onClick={() => onJump(memo.id)} className="group relative z-10 flex h-2 w-full items-center justify-center" title="">
            <span className={`block rounded-full bg-secondary transition-all group-hover:bg-accent ${major ? 'h-px w-5' : 'h-px w-2.5 opacity-55'}`} />
            <span className="pointer-events-none absolute left-full z-50 ml-2 hidden w-64 rounded-xl border border-white/10 bg-[#272727] p-3 text-left shadow-2xl group-hover:block">
              <b className="block text-[10px] font-normal text-secondary">{new Date(memo.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}</b>
              <span className="mt-1 block line-clamp-3 text-[12px] leading-relaxed text-secondaryDark">{memo.text}</span>
            </span>
          </button>
        )
      })}
    </aside>
  )
}
