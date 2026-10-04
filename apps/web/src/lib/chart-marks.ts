import { asRecord } from './format.js'
import type { ChartMark } from '../components/charts.js'
import type { Fact } from '../types.js'

/** 把冻结事实转成图上标记：官方事件用菱形，新闻用圆点，按日期去重。 */
export function buildMarks(facts: Fact[]): ChartMark[] {
  const seen = new Set<string>()
  const marks: ChartMark[] = []
  for (const fact of facts) {
    const value = asRecord(fact.value)
    if (fact.type === 'company_event') {
      const date = String(value.filedAt ?? fact.observedAt).slice(0, 10)
      const key = `event-${date}`
      if (seen.has(key)) continue
      seen.add(key)
      marks.push({ date, kind: 'event', label: `${String(value.form ?? 'SEC')} ${eventTypeLabel(String(value.eventType ?? ''))}` })
    } else if (fact.type === 'news') {
      const date = String(fact.observedAt).slice(0, 10)
      const title = String(value.title ?? value.summary ?? '新闻')
      const key = `news-${date}`
      if (seen.has(key)) continue
      seen.add(key)
      marks.push({ date, kind: 'news', label: title })
    }
  }
  return marks.slice(-16)
}

export function eventTypeLabel(value: string) {
  return ({ earnings: '财报', company_event: '公司事件', guidance: '指引', dividend: '分红' } as Record<string, string>)[value] ?? value
}

/** 估值事实里的 PE 参考区间：画成价格带，而不是只写在文字里。 */
export function valuationBand(facts: Fact[]) {
  const valuation = facts.find((fact) => fact.type === 'valuation')
  if (!valuation) return null
  const methods = asRecord(asRecord(valuation.value).methods)
  const pe = asRecord(methods.pe)
  if (String(pe.status) !== 'available') return null
  const range = Array.isArray(pe.range) ? pe.range.map(Number) : []
  const target = Number(pe.targetPrice)
  const low = range.find((item) => Number.isFinite(item)) ?? (Number.isFinite(target) ? target : null)
  const high = range.length > 1 && Number.isFinite(range[1]) ? range[1] : low
  if (low === null || high === null) return null
  return { low, high, label: `估值参考 ${low.toFixed(2)}${high !== low ? `–${high.toFixed(2)}` : ''}` }
}
