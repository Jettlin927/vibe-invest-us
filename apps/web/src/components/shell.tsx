import type { ReactNode } from 'react'

import type { Page, SystemHealth } from '../types.js'
import type { Theme } from '../lib/theme.js'

export const pages: Array<{ id: Page; label: string }> = [
  { id: 'overview', label: '总览' },
  { id: 'tracking', label: '追踪' },
  { id: 'analysis', label: '新建分析' },
  { id: 'research', label: '研究记录' },
  { id: 'conversation', label: '研究对话' },
  { id: 'portfolio', label: '我的持仓' },
  { id: 'workbench', label: '我的页面' },
  { id: 'settings', label: '系统设置' },
]

export function pageLabel(page: Page) {
  return pages.find((item) => item.id === page)?.label ?? '总览'
}

export function Shell({
  page, onNavigate, health, modelConfigured, context, banner, children,
  theme = 'light', onToggleTheme, onOpenPalette,
}: {
  page: Page
  onNavigate: (page: Page) => void
  health: SystemHealth | null
  modelConfigured: boolean
  context?: ReactNode
  banner?: ReactNode
  children: ReactNode
  theme?: Theme
  onToggleTheme?: () => void
  onOpenPalette?: () => void
}) {
  const ready = health?.status === 'ok' && modelConfigured
  const databaseReady = health?.dependencies.productDatabase.status === 'ok'
  const dataReady = health?.dependencies.financialData.status === 'ok'
  const detail = !health
    ? '尚未取得实例状态'
    : ready
      ? `数据库 schema v${health.dependencies.productDatabase.schemaVersion}`
      : [databaseReady ? null : '数据库不可用', dataReady ? null : '金融数据不可用', modelConfigured ? null : 'AI 模型未配置']
        .filter(Boolean).join(' · ')

  return <div className="v-shell">
    <a className="v-skip" href="#v-main">跳到主内容</a>
    <aside className="v-side">
      <div className="v-side-head">
        <button className="v-brand" onClick={() => onNavigate('overview')}>
          <strong>vibe<i>.</i>invest</strong><span>SELF-HOSTED</span>
        </button>
      </div>
      <nav className="v-nav" aria-label="主导航">
        {pages.map((item, index) => <button
          key={item.id}
          className="v-nav-item"
          aria-current={page === item.id ? 'page' : undefined}
          onClick={() => onNavigate(item.id)}
        >
          <span className="v-nav-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
          <span className="v-nav-label">{item.label}</span>
          {page === item.id && <i className="v-nav-mark" aria-hidden="true" />}
        </button>)}
      </nav>
      <div className="v-side-foot">
        {onOpenPalette && <button type="button" className="v-btn v-btn-quiet v-btn-sm" onClick={onOpenPalette} aria-label="打开命令面板">搜索与跳转 ⌘K</button>}
        <div className="v-status">
          <i className={ready ? 'v-dot' : 'v-dot is-warn'} aria-hidden="true" />
          <strong>本地实例</strong>
        </div>
        <small>{ready ? '全部正常' : '能力受限'} · {detail}</small>
      </div>
    </aside>
    <div className="v-main">
      <header className="v-top">
        <div className="v-top-context">
          <strong>{pageLabel(page)}</strong>
          {context}
        </div>
        <div className="v-top-actions">
          {onOpenPalette && <button type="button" className="v-palette-trigger" onClick={onOpenPalette} aria-label="打开命令面板">
            搜索与跳转<kbd aria-hidden="true">⌘K</kbd>
          </button>}
          {onToggleTheme && <button
            type="button"
            className="v-btn v-btn-quiet v-btn-sm"
            aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
            aria-pressed={theme === 'dark'}
            onClick={onToggleTheme}
          >{theme === 'dark' ? '☀ 浅色' : '☾ 深色'}</button>}
          <div className="v-status" aria-live="polite">
            <i className={ready ? 'v-dot' : 'v-dot is-warn'} aria-hidden="true" />
            <small>{ready ? '全部正常' : '能力受限'}</small>
          </div>
        </div>
      </header>
      <main className="v-page" id="v-main">
        {banner}
        <div className="v-page-transition" key={page}>{children}</div>
      </main>
    </div>
  </div>
}

export function PageHead({
  eyebrow, title, description, actions,
}: {
  eyebrow?: string
  title: string
  description?: string
  actions?: ReactNode
}) {
  return <header className="v-head">
    <div className="v-head-text">
      {eyebrow && <p className="v-eyebrow">{eyebrow}</p>}
      <h1>{title}</h1>
      {description && <p>{description}</p>}
    </div>
    {actions && <div className="v-head-actions">{actions}</div>}
  </header>
}
