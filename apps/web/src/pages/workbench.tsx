import { useEffect, useRef, useState } from 'react'

import { productApi, readWorkbenchResponse as read } from '../api/client.js'
import { Banner, Card, Chip, EmptyState, Field, Skeleton } from '../components/ui.js'
import { PageHead } from '../components/shell.js'
import type { WorkbenchPageProps } from '../types.js'

type Block = { type: 'positions' | 'stances' | 'watchlist' | 'research'; title?: string; symbols?: string[] }
type SavedPage = { id: string; title: string; blocks: Block[]; revision: number; updatedAt: string }
type Row = {
  id?: string; symbol: string; quantity?: number; averageCost?: number; note?: string; stance?: string
  conditions?: string[]; sourceThreadId?: string | null; sourceRecordId?: string | null
  sourceRecordKind?: 'research' | 'conversation' | null; sourceReportVersionId?: string | null
  status?: string; updatedAt?: string; createdAt?: string; report?: { title?: string }
  sources?: Array<{ href: string; label?: string }>
}

const labels = { positions: '持仓', stances: '研究立场', watchlist: '自选', research: '研究记录' }
const blockOrder: Block['type'][] = ['positions', 'stances', 'watchlist', 'research']
const stanceStatus: Record<string, string> = { suggested: '模型建议', confirmed: '用户确认', pending: '待确认' }

/** 我的页面：保存视角的组合面板，数据在每次打开或刷新时读取当前事实。 */
export function WorkbenchPage({ pageId, onOpen }: WorkbenchPageProps) {
  const [pages, setPages] = useState<SavedPage[]>([])
  const [page, setPage] = useState<SavedPage | null>(null)
  const [versions, setVersions] = useState<SavedPage[]>([])
  const [data, setData] = useState<Partial<Record<Block['type'], Row[]>>>({})
  const [gaps, setGaps] = useState<string[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [title, setTitle] = useState('')
  const [blocks, setBlocks] = useState<Block[]>([])
  const [refresh, setRefresh] = useState(0)
  const loadedRef = useRef<string | null>(null)

  // 同一页面刷新时保留已渲染的内容，避免区块与版本历史闪成空态。
  useEffect(() => {
    let active = true
    const samePage = loadedRef.current === (pageId ?? null)
    if (!samePage) { setLoading(true); setEditing(false); setPage(null); setPages([]); setVersions([]) }
    loadedRef.current = pageId ?? null
    setError('')
    void read(pageId ? productApi.workbench.page(pageId) : productApi.workbench.pages()).then((value) => {
      if (!active) return
      if (pageId) { setPage(value.page); setVersions(value.versions) } else setPages(value.pages)
    }).catch((cause) => { if (active) setError(String(cause.message)) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [pageId, refresh])

  useEffect(() => {
    if (!page) return
    let active = true
    const types = [...new Set(page.blocks.map((block) => block.type))]
    const loaders = {
      positions: [productApi.portfolio.stored, 'positions'],
      stances: [productApi.workbench.stances, 'stances'],
      watchlist: [productApi.tracking.read, 'watchlist'],
      research: [productApi.research.list, 'records'],
    } as const
    setData({}); setGaps([])
    void Promise.all(types.map(async (type) => {
      const [load, fieldName] = loaders[type]
      try {
        const value = await read(load())
        if (active) setData((previous) => ({ ...previous, [type]: value[fieldName] }))
      } catch { if (active) setGaps((previous) => [...previous, labels[type]]) }
    }))
    return () => { active = false }
  }, [page])

  function edit(current?: SavedPage) {
    setTitle(current?.title ?? '我的决策页')
    setBlocks(current?.blocks ?? blockOrder.map((type) => ({ type })))
    setEditing(true)
  }

  async function save(revision?: number) {
    if (saving) return
    setSaving(true); setError('')
    try {
      const operationId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) => value.toString(16).padStart(2, '0')).join('')
      const value = revision !== undefined && page
        ? await read(productApi.workbench.restore(page.id, { operationId, revision }))
        : await read(productApi.workbench.save({
          operationId,
          ...(page ? { id: page.id } : {}),
          title,
          blocks: blocks.map((block) => ({
            ...block,
            ...(block.symbols ? { symbols: [...new Set(block.symbols.map((symbol) => symbol.trim()).filter(Boolean))] } : {}),
          })),
        }))
      setEditing(false)
      if (value.page.id !== pageId) onOpen(value.page.id)
      else setRefresh((current) => current + 1)
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setSaving(false) }
  }

  return <div className="v-workbench">
    <PageHead
      eyebrow="PERSONAL WORKBENCH"
      title={page?.title ?? '我的页面'}
      description="保存你关注的视角。每个组件在打开或刷新时读取当前数据，不缓存旧事实。"
      actions={<>
        {page && <Chip>{`版本 ${page.revision}`}</Chip>}
        {page && <button type="button" className="v-btn v-btn-primary" disabled={saving} onClick={() => edit(page)}>编辑页面</button>}
        <button type="button" className="v-btn v-btn-quiet" disabled={loading || saving} onClick={() => setRefresh((current) => current + 1)}>刷新数据</button>
        {page && <button type="button" className="v-btn v-btn-quiet" onClick={() => onOpen()}>全部页面</button>}
      </>}
    />

    {error && <Banner>{error}</Banner>}

    {editing && <Card className="v-wb-editor" title={page ? `编辑：${page.title}` : '新建页面'} description="最多 20 个组件；标的筛选留空表示显示全部。">
      <form className="v-wb-form" onSubmit={(event) => { event.preventDefault(); void save() }}>
        <div className="v-wb-field">
          <Field label="页面标题">
            <input className="v-input" value={title} required maxLength={200} onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <p className="v-wb-hint">保存后显示为页面标题，最多 200 字。</p>
        </div>
        <div className="v-wb-blocks">
          {blocks.map((block, index) => <section className="v-wb-block" key={index}>
            <header>
              <h3>组件 {index + 1}</h3>
              <button
                type="button"
                className="v-btn v-btn-quiet v-btn-sm"
                onClick={() => setBlocks(blocks.filter((_, i) => i !== index))}
              >移除组件 {index + 1}</button>
            </header>
            <div className="v-wb-block-fields">
              <Field label="组件类型">
                <select
                  className="v-select"
                  value={block.type}
                  onChange={(event) => setBlocks(blocks.map((item, i) => i === index ? { ...item, type: event.target.value as Block['type'] } : item))}
                >{Object.entries(labels).map(([type, label]) => <option key={type} value={type}>{label}</option>)}</select>
              </Field>
              <div className="v-wb-field">
                <Field label="组件标题">
                  <input
                    className="v-input"
                    maxLength={200}
                    value={block.title ?? ''}
                    onChange={(event) => setBlocks(blocks.map((item, i) => i === index ? { ...item, title: event.target.value || undefined } : item))}
                  />
                </Field>
                <p className="v-wb-hint">留空使用组件类型的默认标题。</p>
              </div>
              <div className="v-wb-field">
                <Field label="标的筛选">
                  <input
                    className="v-input"
                    placeholder="NVDA, AAPL"
                    value={block.symbols?.join(',') ?? ''}
                    onChange={(event) => setBlocks(blocks.map((item, i) => i === index ? { ...item, symbols: event.target.value.toUpperCase().split(/[,，]/) } : item))}
                  />
                </Field>
                <p className="v-wb-hint">留空显示全部；如 NVDA, AAPL</p>
              </div>
            </div>
          </section>)}
        </div>
        <div className="v-wb-form-actions">
          <button type="button" className="v-btn v-btn-quiet" disabled={blocks.length >= 20} onClick={() => setBlocks([...blocks, { type: 'research' }])}>添加组件</button>
          <button type="submit" className="v-btn v-btn-primary" disabled={saving || blocks.length === 0}>{saving ? '保存中…' : '保存页面'}</button>
          <button type="button" className="v-btn v-btn-quiet" disabled={saving} onClick={() => setEditing(false)}>取消</button>
          <small>共 {blocks.length} 个组件</small>
        </div>
      </form>
    </Card>}

    {!loading && !pageId && !pages.length && !page && !editing && <Card
      className="v-wb-index"
      title="已保存的页面"
      description={pages.length ? `共 ${pages.length} 个页面，按版本号与更新时间列出。` : undefined}
      actions={<button type="button" className="v-btn v-btn-primary v-btn-sm" onClick={() => edit()}>新建页面</button>}
    >
      {pages.length
        ? <div className="v-wb-cards">{pages.map((item) => <article className="v-wb-card" key={item.id}>
          <button type="button" className="v-wb-card-open" onClick={() => onOpen(item.id)}>
            <strong>{item.title}</strong>
            <span>{item.blocks.map((block) => labels[block.type]).join(' · ')}</span>
          </button>
          <footer>
            <Chip>{`版本 ${item.revision}`}</Chip>
            <small>{item.updatedAt}</small>
          </footer>
        </article>)}</div>
        : <EmptyState
          title="还没有保存的页面"
          hint="在研究对话里描述你需要的视角，或先新建一个页面再挑组件；保存后会在这里按版本列出。"
          action={<div className="v-wb-empty-actions">
            <button type="button" className="v-btn v-btn-primary" onClick={() => edit()}>新建空白页面</button>
            <button type="button" className="v-btn v-btn-quiet" onClick={() => onOpen()}>查看研究对话</button>
          </div>}
        />}
    </Card>}

    {!page && !pages.length && loading && <Card title="正在读取页面" description="页面配置与组件数据分别读取，缺数会单独提示。">
      <Skeleton rows={4} label="正在读取页面" />
    </Card>}

    {!loading && page && !editing && <>
      <div className="v-wb-meta">
        <span>{page.blocks.length} 个组件</span>
        <span>版本 {page.revision}</span>
        <span>更新于 {page.updatedAt}</span>
      </div>
      <div className="v-wb-grid">{page.blocks.map((block, index) => {
        const rows = data[block.type]?.filter((row) => !block.symbols?.length || block.symbols.includes(row.symbol))
        const failed = gaps.includes(labels[block.type])
        return <Card
          key={index}
          className="v-wb-block-card"
          title={block.title || labels[block.type]}
          description={block.symbols?.length ? `筛选：${block.symbols.join(' · ')}` : undefined}
          actions={<Chip tone={failed ? 'danger' : rows ? 'ok' : 'default'}>
            {failed ? '读取失败' : rows ? `${rows.length} 条` : '读取中'}
          </Chip>}
        >
          {failed
            ? <Banner action={<button type="button" className="v-btn v-btn-sm v-btn-quiet" onClick={() => setRefresh((current) => current + 1)}>重试</button>}>
              {labels[block.type]}读取失败，请刷新重试。
            </Banner>
            : !rows
              ? <Skeleton rows={2} label={`正在读取${labels[block.type]}`} />
              : rows.length === 0
                ? <EmptyState title="暂无匹配记录" hint={block.symbols?.length ? '当前筛选条件没有匹配到数据，可编辑组件放开筛选。' : '数据源可用，但没有可展示的记录。'} />
                : <ul className="v-wb-rows">{rows.map((row, rowIndex) => <WbRow key={row.id ?? `${row.symbol}-${rowIndex}`} row={row} type={block.type} />)}</ul>}
        </Card>
      })}</div>

      <details className="v-card v-wb-versions">
        <summary>
          <span><span className="v-wb-sr">历史版本</span>版本历史<h2 className="v-sr-only">版本历史与恢复</h2></span>
          <span className="v-wb-versions-hint">恢复会写入一个新版本，不会删除历史记录</span>
        </summary>
        <div className="v-card-body">
          <ul className="v-wb-version-list">
            <li className="is-current">
              <span>{`版本 ${page.revision} · ${page.title} · ${page.updatedAt}`}</span>
              <Chip tone="accent">当前版本</Chip>
            </li>
            {versions.filter((version) => version.revision !== page.revision).map((version) => <li key={version.revision}>
              <span>{`版本 ${version.revision} · ${version.title} · ${version.updatedAt}`}</span>
              {version.revision === page.revision
                ? <Chip tone="accent">当前版本</Chip>
                : <button
                  type="button"
                  className="v-btn v-btn-quiet v-btn-sm"
                  disabled={saving}
                  onClick={() => void save(version.revision)}
                >恢复版本 {version.revision}</button>}
            </li>)}
          </ul>
          {!versions.some((version) => version.revision !== page.revision)
            && <p className="v-wb-versions-empty">还没有更早的版本；再保存一次就会写入新版本，之后可以在这里对比并恢复。</p>}
        </div>
      </details>
    </>}
  </div>
}

function WbRow({ row, type }: { row: Row; type: Block['type'] }) {
  const recordHref = row.sourceRecordId
    ? `/${row.sourceRecordKind === 'conversation' ? 'conversations' : 'research'}/${encodeURIComponent(row.sourceRecordId)}${row.sourceReportVersionId ? `?reportVersionId=${encodeURIComponent(row.sourceReportVersionId)}` : ''}`
    : null
  return <li className="v-wb-row">
    <div className="v-wb-row-head">
      <strong>{row.symbol}</strong>
      {row.status && <Chip>{stanceStatus[row.status] ?? row.status}</Chip>}
    </div>
    {type === 'positions' && <p className="v-wb-row-main">{row.quantity} 股 · 平均成本 {row.averageCost}</p>}
    {type === 'research' && <a className="v-wb-row-main" href={`/research/${encodeURIComponent(row.id!)}`}>{row.report?.title || '查看研究'}</a>}
    {type === 'stances' && <p className="v-wb-row-main">{row.stance ?? row.note}</p>}
    {type === 'watchlist' && <p className="v-wb-row-main">{row.note ?? '未写备注'}</p>}
    {type === 'stances' && row.updatedAt && <small>更新于 {row.updatedAt}</small>}
    {row.conditions?.length ? <p className="v-wb-row-conditions">验证条件：{row.conditions.join('；')}</p> : null}
    <div className="v-wb-row-links">
      {row.sourceThreadId && <a href={`/conversations/${encodeURIComponent(row.sourceThreadId)}`}>来源对话</a>}
      {recordHref && <a href={recordHref}>来源记录</a>}
      {row.sources?.map((source, index) => <a key={index} href={source.href} target="_blank" rel="noreferrer">{source.label || '查看原文'}</a>)}
    </div>
  </li>
}
