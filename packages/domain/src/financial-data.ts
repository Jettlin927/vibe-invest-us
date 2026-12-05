export type FinancialFact = {
  id: string
  type: string
  value: unknown
  observedAt: string
  fetchedAt: string
  source: string
  sourceReference: string
  evidenceLevel?: string
  marketSession?: 'regular' | 'regular_close' | 'pre_market' | 'after_hours'
}

export type FinancialContext = {
  symbol: string
  facts: FinancialFact[]
  gaps?: unknown[]
  indicators?: unknown
  valuation?: unknown
  [key: string]: unknown
}

export type FactQueryResult = {
  facts: FinancialFact[]
  sources?: unknown[]
  excerpt?: string
  eligibility?: unknown
  gaps?: unknown[]
}

export function newsDocumentUrl(fact: FinancialFact): string | undefined {
  if (!['news', 'company_event', 'web_search_lead', 'news_document'].includes(fact.type)) return undefined
  const value = fact.value as { url?: unknown; link?: unknown } | null
  for (const candidate of [fact.sourceReference, value?.url, value?.link]) {
    if (typeof candidate !== 'string') continue
    try {
      const url = new URL(candidate)
      if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) {
        return url.href
      }
    } catch { /* 部分来源把链接单独放在 value 中 */ }
  }
}

export type PaginatedFactQueryResult = FactQueryResult & {
  returnedCount: number
  totalCount: number
  nextCursor: string | null
  truncated: boolean
  items?: unknown[]
}

export type PriceWindowQueryResult = PaginatedFactQueryResult & {
  symbol: string
  actualStart: string
  actualEnd: string
  totalBarCount: number
  sampling: 'daily' | 'weekly'
}

export type QuoteSnapshot = {
  symbol: string
  price: number | null
  previousClose?: number | null
  observedAt: string | null
  source: string | null
  degraded: boolean
  sources: unknown[]
}
