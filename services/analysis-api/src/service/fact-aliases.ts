/**
 * 事实短编号：让模型用 F1/T2/N1 这类短引用代替一长串 fact.id。
 * 编号显式列进 Runtime Context，提交报告时由服务端回填真实 fact.id。
 */
export type FactAliasCategory = 'M' | 'T' | 'F' | 'V' | 'E' | 'N' | 'D'

export type FactLike = { id: string; type: string; value?: unknown }

export type FactAliasIndex = {
  /** 短编号 → 真实 fact.id */
  aliasToFactId: Map<string, string>
  /** 真实 fact.id → 短编号 */
  factIdToAlias: Map<string, string>
}

const categoryByFactType: Record<string, FactAliasCategory> = {
  quote: 'M',
  regular_close: 'M',
  daily_bar: 'M',
  market_snapshot: 'M',
  price_window_bar: 'M',
  indicators: 'T',
  technical_evidence: 'T',
  technical_indicator: 'T',
  deterministic_valuation: 'V',
  valuation: 'V',
  valuation_inputs: 'V',
  valuation_multiple: 'V',
  company_event: 'E',
  news: 'N',
  news_document: 'N',
  web_search_lead: 'N',
  financial_overview: 'F',
  financial_metric: 'F',
  fundamentals: 'F',
}

export function aliasCategory(fact: FactLike): FactAliasCategory {
  return categoryByFactType[fact.type] ?? 'F'
}

/**
 * 按事实首次出现的顺序分配短编号；同一 fact.id 只分配一次，
 * 因此预取事实与后续深挖事实可以增量追加索引。
 */
export function assignFactAliases(
  facts: FactLike[], base?: FactAliasIndex, categoryOverride?: 'D',
): FactAliasIndex {
  const index: FactAliasIndex = {
    aliasToFactId: new Map(base?.aliasToFactId ?? []),
    factIdToAlias: new Map(base?.factIdToAlias ?? []),
  }
  const counters = new Map<FactAliasCategory, number>()
  for (const alias of index.aliasToFactId.keys()) {
    const category = alias.charAt(0) as FactAliasCategory
    counters.set(category, Math.max(counters.get(category) ?? 0, Number(alias.slice(1)) || 0))
  }
  for (const fact of facts) {
    if (!fact.id || index.factIdToAlias.has(fact.id)) continue
    const category = categoryOverride ?? aliasCategory(fact)
    const next = (counters.get(category) ?? 0) + 1
    counters.set(category, next)
    const alias = `${category}${next}`
    index.aliasToFactId.set(alias, fact.id)
    index.factIdToAlias.set(fact.id, alias)
  }
  return index
}

export function resolveFactId(value: string, index: FactAliasIndex) {
  return index.aliasToFactId.get(value.trim().toUpperCase()) ?? value
}

/** 仅回填证据和目标价输入，保留模型写出的标题、判断与限制。 */
export function resolveFactAliases(value: unknown, index: FactAliasIndex): unknown {
  function resolve(entry: unknown, field?: string, parent?: string): unknown {
    if (Array.isArray(entry)) {
      if (['evidence', 'supportingEvidence', 'contraryEvidence'].includes(field ?? '')
        || (field === 'inputs' && parent === 'targetPrice')) {
        return entry.map((item) => typeof item === 'string' ? resolveFactId(item, index) : item)
      }
      return entry.map((item) => resolve(item))
    }
    if (entry && typeof entry === 'object') {
      return Object.fromEntries(Object.entries(entry).map(([key, item]) => (
        [key, resolve(item, key, field)]
      )))
    }
    return entry
  }
  return resolve(value)
}

export function projectFactIds(value: unknown, index: FactAliasIndex): unknown {
  if (typeof value === 'string') return index.factIdToAlias.get(value) ?? value
  if (Array.isArray(value)) return value.map((item) => projectFactIds(item, index))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, projectFactIds(item, index)]))
  }
  return value
}

export type FactAliasRow = { alias: string; factId: string; type: string }

/** Runtime Context 里给模型看的紧凑编号表：只有编号、类型和真实 id。 */
export function factAliasRows(facts: FactLike[], index: FactAliasIndex): FactAliasRow[] {
  return facts.flatMap((fact) => {
    const alias = index.factIdToAlias.get(fact.id)
    return alias ? [{ alias, factId: fact.id, type: fact.type }] : []
  })
}

/** 从 Runtime 传入的扁平映射重建索引。 */
export function factAliasIndexFromRecord(record?: Record<string, string>): FactAliasIndex {
  const index: FactAliasIndex = { aliasToFactId: new Map(), factIdToAlias: new Map() }
  for (const [alias, factId] of Object.entries(record ?? {})) {
    if (!alias || !factId) continue
    index.aliasToFactId.set(alias.toUpperCase(), factId)
    index.factIdToAlias.set(factId, alias.toUpperCase())
  }
  return index
}

export function factAliasIndexFromEvents(events: Record<string, unknown>[]): FactAliasIndex {
  const entries: Array<[string, string]> = []
  for (const event of events) {
    const rows = event.type === 'runtime_context'
      ? (event.content as { content?: { factAliases?: unknown } } | null)?.content?.factAliases
      : event.type === 'tool_result'
        ? (event.result as { factAliases?: unknown } | null)?.factAliases : undefined
    if (!Array.isArray(rows)) continue
    for (const row of rows) {
      if (typeof row?.alias === 'string' && /^[MTFVEND]\d+$/.test(row.alias)
        && typeof row.factId === 'string') entries.push([row.alias, row.factId])
    }
  }
  return factAliasIndexFromRecord(Object.fromEntries(entries))
}
