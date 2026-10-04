import { useEffect, useState } from 'react'

type OutlineItem = { id: string; number: string; title: string }

/** 阅读进度轨：长报告的章节与滚动位置联动，点击可跳转。 */
export function ReportOutline({ containerId }: { containerId: string }) {
  const [items, setItems] = useState<OutlineItem[]>([])
  const [activeId, setActiveId] = useState<string>('')

  useEffect(() => {
    const container = document.getElementById(containerId)
    if (!container) return
    const blocks = [...container.querySelectorAll<HTMLElement>('.rs-block[data-outline]')]
    const next = blocks.map((block, index) => {
      block.id = `${containerId}-block-${index}`
      const [number, ...rest] = String(block.dataset.outline ?? '').split(' ')
      return { id: block.id, number: number ?? String(index + 1), title: rest.join(' ') }
    })
    setItems(next)
    if (next.length === 0) return
    if (typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting)
      if (visible.length === 0) return
      const top = visible.sort((left, right) => left.boundingClientRect.top - right.boundingClientRect.top)[0]
      setActiveId(top.target.id)
    }, { rootMargin: '-96px 0px -55% 0px', threshold: [0, 1] })
    for (const block of blocks) observer.observe(block)
    return () => observer.disconnect()
  }, [containerId])

  if (items.length < 3) return null

  return <nav className="rs-outline" aria-label="报告章节">
    <ol>
      {items.map((item) => <li key={item.id}>
        <button
          type="button"
          className={item.id === activeId ? 'is-active' : undefined}
          aria-current={item.id === activeId ? 'true' : undefined}
          onClick={() => document.getElementById(item.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        >
          <span className="rs-outline-number">{item.number}</span>
          <span className="rs-outline-title">{item.title}</span>
        </button>
      </li>)}
    </ol>
  </nav>
}
