import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { statusLabel } from '../lib/format.js'
import type { Page, ResearchSummary } from '../types.js'
import type { Theme } from '../lib/theme.js'

type Command = {
  id: string
  group: '动作' | '研究记录' | '页面'
  label: string
  hint?: string
  run: () => void
}

/** ⌘K 命令面板：把跳转、检索与常用动作收进一个键盘入口。 */
export function CommandPalette({
  open, onClose, records, positions, theme, onNavigate, onOpenRecord, onToggleTheme, onStartAnalysis, onRefreshQuotes, pages,
}: {
  open: boolean
  onClose: () => void
  records: ResearchSummary[]
  positions: Array<{ symbol: string }>
  theme: Theme
  onNavigate: (page: Page) => void
  onOpenRecord: (id: string) => Promise<void> | void
  onToggleTheme: () => void
  onStartAnalysis: (symbol: string) => void
  onRefreshQuotes: () => Promise<void> | void
  pages: Array<{ id: Page; label: string }>
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const commands = useMemo<Command[]>(() => {
    const held = [...new Set(positions.map((position) => position.symbol))]
    const latestSymbol = records.find((record) => record.report?.title)?.symbol
    const list: Command[] = [
      { id: 'theme', group: '动作', label: theme === 'dark' ? '切换到浅色主题' : '切换到深色主题', hint: '外观', run: onToggleTheme },
      { id: 'new-analysis', group: '动作', label: '发起新分析', hint: latestSymbol ? `最近标的 ${latestSymbol}` : '输入代码后开始研究', run: () => onNavigate('analysis') },
      { id: 'refresh-quotes', group: '动作', label: '刷新持仓行情', hint: `${positions.length} 项持仓`, run: () => { onNavigate('portfolio'); void onRefreshQuotes() } },
    ]
    for (const symbol of held.slice(0, 4)) {
      list.push({ id: `analyze-${symbol}`, group: '动作', label: `分析 ${symbol}`, hint: '来自持仓', run: () => onStartAnalysis(symbol) })
    }
    for (const record of records.slice(0, 20)) {
      list.push({
        id: `record-${record.id}`,
        group: '研究记录',
        label: `${record.symbol} · ${record.report?.title ?? '尚无报告标题'}`,
        hint: statusLabel(record.status),
        run: () => void onOpenRecord(record.id),
      })
    }
    for (const page of pages) {
      list.push({ id: `page-${page.id}`, group: '页面', label: page.label, hint: '跳转', run: () => onNavigate(page.id) })
    }
    return list
  }, [records, positions, theme, pages, onNavigate, onOpenRecord, onToggleTheme, onStartAnalysis, onRefreshQuotes])

  const matched = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return commands.slice(0, 12)
    return commands
      .filter((command) => `${command.label} ${command.hint ?? ''}`.toLowerCase().includes(needle))
      .slice(0, 12)
  }, [commands, query])

  useEffect(() => {
    const element = dialogRef.current
    if (!element) return
    if (open && !element.open) {
      setQuery('')
      setActiveIndex(0)
      if (typeof element.showModal === 'function') {
        try { element.showModal() } catch { element.setAttribute('open', '') }
      } else element.setAttribute('open', '')
      window.setTimeout(() => inputRef.current?.focus(), 10)
    }
    if (!open && element.open) {
      if (typeof element.close === 'function') element.close()
      else element.removeAttribute('open')
    }
  }, [open])

  useEffect(() => { setActiveIndex(0) }, [query])

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((current) => matched.length === 0 ? 0 : (current + 1) % matched.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((current) => matched.length === 0 ? 0 : (current - 1 + matched.length) % matched.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const command = matched[activeIndex]
      if (!command) return
      command.run()
      onClose()
    }
  }

  let lastGroup = ''

  return <dialog
    className="v-palette"
    ref={dialogRef}
    aria-label="命令面板"
    onCancel={(event) => { event.preventDefault(); onClose() }}
    onClose={() => { if (open) onClose() }}
    onClick={(event) => { if (event.target === dialogRef.current) onClose() }}
  >
    <div className="v-palette-search">
      <span aria-hidden="true">⌘K</span>
      <input
        ref={inputRef}
        className="v-palette-input"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="搜索研究记录、页面或动作…"
        aria-label="搜索研究记录、页面或动作"
        aria-controls={listId}
        aria-activedescendant={matched[activeIndex] ? `${listId}-${matched[activeIndex]!.id}` : undefined}
        role="combobox"
        aria-expanded="true"
      />
      <button type="button" className="v-btn v-btn-sm v-btn-quiet" onClick={onClose}>Esc</button>
    </div>
    <ul className="v-palette-list" id={listId} role="listbox" aria-label="命令结果">
      {matched.length === 0 && <li className="v-palette-empty">没有匹配的结果</li>}
      {matched.map((command, index) => {
        const showGroup = command.group !== lastGroup
        lastGroup = command.group
        return <li key={command.id}>
          {showGroup && <p className="v-palette-group">{command.group}</p>}
          <button
            type="button"
            id={`${listId}-${command.id}`}
            role="option"
            aria-selected={index === activeIndex}
            className={`v-palette-item${index === activeIndex ? ' is-active' : ''}`}
            onMouseEnter={() => setActiveIndex(index)}
            onClick={() => { command.run(); onClose() }}
          >
            <span className="v-palette-label">{command.label}</span>
            {command.hint && <span className="v-palette-hint">{command.hint}</span>}
          </button>
        </li>
      })}
    </ul>
  </dialog>
}
