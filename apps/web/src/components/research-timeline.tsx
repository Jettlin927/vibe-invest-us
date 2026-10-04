import { useRef, type CSSProperties, type KeyboardEvent } from 'react'

import { formatAnalysisDate } from '../lib/format.js'
import type { ResearchSummary } from '../types.js'

/** 研究档案时间轨：把「结论会被新事实改写」这件事画成一条可点的时间轴。 */
export function ResearchTimeline({ records, selectedId, onOpen, onPreview, onPreviewEnd }: {
  records: ResearchSummary[]
  selectedId?: string
  onOpen: (id: string) => Promise<void> | void
  onPreview?: (id: string) => void
  onPreviewEnd?: () => void
}) {
  const railRef = useRef<HTMLOListElement>(null)
  const dated = records
    .map((record) => ({ record, at: dateOf(record) }))
    .filter((item): item is { record: ResearchSummary; at: Date } => item.at !== null)
    .sort((left, right) => left.at.valueOf() - right.at.valueOf())
  if (dated.length < 2) return null

  const first = dated[0]!.at.valueOf()
  const last = dated.at(-1)!.at.valueOf()
  const span = Math.max(last - first, 1)
  const tone = (status: string) => status === 'completed' ? 'is-done' : status === 'failed' ? 'is-failed' : 'is-partial'
  // 同一天或相邻的记录标签会挤在一起：按 x 间距贪心分行，最多三行
  const placed = dated.map(({ record, at }, index) => {
    const x = ((at.valueOf() - first) / span) * 100
    return { record, at, x, index, row: 0 }
  })
  for (let i = 1; i < placed.length; i += 1) {
    const previous = placed[i - 1]!
    const current = placed[i]!
    if (current.x - previous.x < 9) current.row = (previous.row + 1) % 3
  }
  const rows = Math.max(...placed.map((item) => item.row)) + 1

  // 键盘遍历：左右键在记录之间移动，Home/End 跳到首尾
  function moveFocus(current: number, delta: number | 'first' | 'last') {
    const buttons = [...(railRef.current?.querySelectorAll<HTMLButtonElement>('.v-timeline-tick') ?? [])]
    if (buttons.length === 0) return
    const next = delta === 'first' ? 0 : delta === 'last' ? buttons.length - 1 : Math.min(Math.max(current + delta, 0), buttons.length - 1)
    buttons[next]?.focus()
  }

  return <section className="v-timeline" aria-label="研究档案时间轨" style={{ '--v-rows': rows } as CSSProperties}>
    <header className="v-timeline-head">
      <p className="v-eyebrow">研究档案时间轨</p>
      <p className="v-muted">
        {dated.length} 份记录 · {formatDay(dated[0]!.at)} → {formatDay(dated.at(-1)!.at)}
      </p>
    </header>
    <ol
      className="v-timeline-rail"
      ref={railRef}
      onKeyDown={(event: KeyboardEvent<HTMLOListElement>) => {
        const index = placed.findIndex((item) => item.record.id === document.activeElement?.getAttribute('data-record'))
        if (event.key === 'ArrowRight') { event.preventDefault(); moveFocus(index, 1) }
        if (event.key === 'ArrowLeft') { event.preventDefault(); moveFocus(index, -1) }
        if (event.key === 'Home') { event.preventDefault(); moveFocus(index, 'first') }
        if (event.key === 'End') { event.preventDefault(); moveFocus(index, 'last') }
      }}
    >
      {placed.map(({ record, at, x, row }) => {
        const active = record.id === selectedId
        return <li key={record.id} style={{ left: `${x}%`, '--v-row': row } as CSSProperties} className={active ? 'is-active' : undefined}>
          <button
            type="button"
            className={`v-timeline-tick ${tone(record.status)}`}
            data-record={record.id}
            aria-current={active ? 'true' : undefined}
            aria-label={`打开 ${record.symbol} ${formatAnalysisDate(record.reportCreatedAt ?? record.createdAt)} 的研究记录`}

            onClick={() => void onOpen(record.id)}
            onMouseEnter={() => onPreview?.(record.id)}
            onMouseLeave={() => onPreviewEnd?.()}
            onFocus={() => onPreview?.(record.id)}
            onBlur={() => onPreviewEnd?.()}
          >
            <span className="v-timeline-dot" aria-hidden="true" />
            <span className="v-timeline-label" aria-hidden="true">{record.symbol}</span>
            <span className="v-timeline-preview" aria-hidden="true">
              <strong>{record.symbol}</strong>
              <span>{record.report?.title ?? '尚无报告标题'}</span>
              <small>{formatAnalysisDate(record.reportCreatedAt ?? record.createdAt)}</small>
            </span>
          </button>
        </li>
      })}
    </ol>
  </section>
}

function dateOf(record: ResearchSummary) {
  const value = record.reportCreatedAt ?? record.createdAt
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? null : date
}

function formatDay(date: Date) {
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' }).format(date)
}
