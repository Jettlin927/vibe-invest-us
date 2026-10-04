import { useId, useState, type ReactNode } from 'react'

export function useDisclosure(name: string, defaultOpen = true) {
  const key = `vibe-invest:disclosure:${name}`
  const [open, setOpen] = useState(() => {
    try {
      const saved = window.localStorage.getItem(key)
      return saved === null ? defaultOpen : saved === 'true'
    } catch { return defaultOpen }
  })
  function toggle() {
    const next = !open
    setOpen(next)
    try { window.localStorage.setItem(key, String(next)) } catch { /* 浏览器禁止存储时仍可折叠。 */ }
  }
  return { open, toggle }
}

/** 统一的折叠区块：按钮带 aria-expanded/aria-controls，aria-label 为「展开/收起 + 标题」。 */
export function DisclosureSection({ name, title, description, eyebrow, className = '', summary, actions, defaultOpen = true, children }: {
  name: string; title: string; description?: string; eyebrow?: string; className?: string
  summary?: ReactNode; actions?: ReactNode; defaultOpen?: boolean; children: ReactNode
}) {
  const { open, toggle } = useDisclosure(name, defaultOpen)
  const bodyId = useId()
  return <section className={`v-section${className ? ` ${className}` : ''}`}>
    <header className="v-section-head">
      <div>
        {eyebrow && <p className="v-eyebrow">{eyebrow}</p>}
        <h2>{title}</h2>
        {description && <p className="v-note">{description}</p>}
      </div>
      <div className="v-section-actions">
        {actions}
        <button
          type="button"
          className="v-btn v-btn-quiet v-btn-sm"
          aria-label={`${open ? '收起' : '展开'}${title}`}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={toggle}
        >{open ? '收起' : '展开'}</button>
      </div>
    </header>
    {summary}
    <div id={bodyId} hidden={!open} className="v-section-content">{children}</div>
  </section>
}
