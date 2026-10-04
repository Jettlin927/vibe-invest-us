import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

import { DisclosureSection } from '../disclosure.js'

export function Card({
  title, description, actions, children, flush = false, className = '', headClassName = '', as = 'section',
}: {
  title?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  flush?: boolean
  className?: string
  headClassName?: string
  as?: 'section' | 'article' | 'div'
}) {
  const Element = as
  return <Element className={`v-card${flush ? ' v-card-flush' : ''}${className ? ` ${className}` : ''}`}>
    {(title || actions) && <div className={`v-card-head${headClassName ? ` ${headClassName}` : ''}`}>
      <div>
        {title && (typeof title === 'string' ? <h2>{title}</h2> : title)}
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="v-card-actions">{actions}</div>}
    </div>}
    {children && (flush ? children : <div className="v-card-body">{children}</div>)}
  </Element>
}

export function StatGrid({ children, label }: { children: ReactNode; label?: string }) {
  return <section className="v-stats" aria-label={label}>{children}</section>
}

export function Stat({ label, value, note, tone, hero = false }: { label: string; value: ReactNode; note?: ReactNode; tone?: number | null; hero?: boolean }) {
  const toneClass = tone === null || tone === undefined ? '' : tone > 0 ? ' v-up' : tone < 0 ? ' v-down' : ''
  return <div className={hero ? 'v-stat is-hero' : 'v-stat'}>
    <span>{label}</span>
    <strong className={toneClass || undefined}>{value}</strong>
    {note !== undefined && <small>{note}</small>}
  </div>
}

export function Chip({ children, tone = 'default' }: { children: ReactNode; tone?: 'default' | 'ok' | 'warn' | 'danger' | 'accent' }) {
  return <span className={`v-chip${tone === 'default' ? '' : ` is-${tone}`}`}>{children}</span>
}

export function Metrics({ items }: { items: Array<{ label: string; value: ReactNode }> }) {
  return <div className="v-metrics">
    {items.map((item) => <div key={item.label}><span>{item.label}</span><strong>{item.value}</strong></div>)}
  </div>
}

export function BarRow({ label, ratio, value, tone = 'up', title }: {
  label: string; ratio: number; value: ReactNode; tone?: 'up' | 'down'; title?: string
}) {
  const width = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0)) * 100
  return <div className="v-bar-row" title={title}>
    <span className="v-truncate">{label}</span>
    <span className={`v-bar-track${tone === 'down' ? ' is-down' : ''}`}><i style={{ width: `${width}%` }} /></span>
    <small>{value}</small>
  </div>
}

export function EmptyState({ title, hint, action }: { title: ReactNode; hint?: ReactNode; action?: ReactNode }) {
  return <div className="v-empty">
    <strong>{title}</strong>
    {hint && <p>{hint}</p>}
    {action}
  </div>
}

export function Skeleton({ rows = 3, label = '正在读取数据' }: { rows?: number; label?: string }) {
  return <div className="v-skeleton" role="status" aria-live="polite" aria-label={label}>
    <span className="v-sr-only">{label}</span>
    <i className="is-lg" />
    {Array.from({ length: rows }, (_, index) => <i key={index} />)}
    <i className="is-sm" />
  </div>
}

export function Banner({ children, tone = 'danger', action }: { children: ReactNode; tone?: 'danger' | 'warn' | 'info'; action?: ReactNode }) {
  return <p className={`v-banner${tone === 'danger' ? '' : ` is-${tone}`}`} role={tone === 'danger' ? 'alert' : 'status'}>
    <span>{children}</span>
    {action}
  </p>
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return <label className="v-field">
    <span>{label}</span>
    {children}
    {hint && <small>{hint}</small>}
  </label>
}

export function Tabs<T extends string>({ items, value, onChange, label, panelId: providedPanelId }: {
  items: Array<{ id: T; label: string }>
  value: T
  onChange: (id: T) => void
  label: string
  /** 与 TabPanel 共用的面板 id；不传时由组件内部生成。 */
  panelId?: string
}) {
  const generatedId = useId()
  const panelId = providedPanelId ?? generatedId
  return <div className="v-tabs" role="tablist" aria-label={label}>
    {items.map((item) => <button
      key={item.id}
      role="tab"
      type="button"
      id={`${panelId}-${item.id}`}
      aria-selected={value === item.id}
      aria-controls={panelId}
      className="v-tab"
      onClick={() => onChange(item.id)}
    >{item.label}</button>)}
  </div>
}

export function TabPanel({ children, id, labelledBy }: { children: ReactNode; id?: string; labelledBy?: string }) {
  return <div role="tabpanel" id={id} aria-labelledby={labelledBy}>{children}</div>
}

/** 原生 <dialog>：自带 ESC 关闭、焦点陷阱与 ::backdrop；jsdom 不支持 showModal 时回退到 open 属性。 */
export function Dialog({
  open, onClose, title, eyebrow, children,
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  eyebrow?: ReactNode
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  useEffect(() => {
    const element = ref.current
    if (!element) return
    if (open && !element.open) {
      if (typeof element.showModal === 'function') {
        try { element.showModal() } catch { element.setAttribute('open', '') }
      } else element.setAttribute('open', '')
    }
    if (!open && element.open) {
      if (typeof element.close === 'function') element.close()
      else element.removeAttribute('open')
    }
  }, [open])
  return <dialog
    className="v-dialog"
    ref={ref}
    aria-labelledby={headingId}
    onCancel={(event) => { event.preventDefault(); onClose() }}
    onClose={() => { if (open) onClose() }}
  >
    <div className="v-dialog-form">
      {eyebrow && <p className="v-eyebrow">{eyebrow}</p>}
      <h2 id={headingId}>{title}</h2>
      {children}
    </div>
  </dialog>
}

/** 兼容别名：与 DisclosureSection 语义一致，供轨迹等页面快速折叠区块使用。 */
export function Disclosure({ title, description, children, defaultOpen = false, name, actions }: {
  title: string
  description?: string
  children: ReactNode
  defaultOpen?: boolean
  name?: string
  actions?: ReactNode
}) {
  return <DisclosureSection name={name ?? title} title={title} description={description} defaultOpen={defaultOpen} actions={actions}>{children}</DisclosureSection>
}

/** 进入视口后浮现一次；用于长页面的分区节奏。 */
export function Reveal({ children, className = '', delay = 0, as = 'div' }: {
  children: ReactNode
  className?: string
  delay?: number
  as?: 'div' | 'section'
}) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const element = ref.current
    if (!element || typeof IntersectionObserver === 'undefined') { element?.classList.add('is-visible'); return }
    if (element.getBoundingClientRect().top < window.innerHeight * 0.92) { element.classList.add('is-visible'); return }
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        element.classList.add('is-visible')
        observer.disconnect()
      }
    }, { rootMargin: '0px 0px -8% 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const Element = as
  return <Element
    ref={ref as never}
    className={`v-reveal${className ? ` ${className}` : ''}`}
    style={delay ? { transitionDelay: `${delay}ms` } : undefined}
  >{children}</Element>
}

/** 数字滚动到目标值；减少动态偏好下直接显示终值。 */
export function CountUp({ value, format, durationMs = 700 }: {
  value: number
  format: (next: number) => string
  durationMs?: number
}) {
  const [display, setDisplay] = useState(value)
  const previous = useRef(value)
  useEffect(() => {
    const from = previous.current
    previous.current = value
    const reduced = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced || typeof requestAnimationFrame !== 'function' || !Number.isFinite(from) || from === value) {
      setDisplay(value)
      return
    }
    let frame = 0
    const started = performance.now()
    const step = () => {
      const linear = Math.min(1, (performance.now() - started) / durationMs)
      const eased = 1 - Math.pow(1 - linear, 3)
      setDisplay(from + (value - from) * eased)
      if (linear < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame) }
  }, [value, durationMs])
  return <>{format(display)}</>
}
