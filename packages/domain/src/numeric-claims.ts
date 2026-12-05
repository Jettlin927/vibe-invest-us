import type { FinancialFact } from './financial-data.js'

const decimal = String.raw`[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`
const numberPattern = new RegExp(String.raw`(${decimal})\s*(%|％|[x×倍]|亿|万|美元|USD)?`, 'gu')
const ranges = new RegExp(String.raw`(${decimal})\s*(?:美元|USD)?\s*(?:至|到|→|[-–—~～])\s*(${decimal})`, 'gu')
const technicalRelationship = /回撤|跌幅|涨幅|drawdown|decline|gain/i
const valuationRelationship = /市盈率|\bP\/?E\b/i

function precision(token: string) {
  return 0.5 * 10 ** -(token.split('.')[1]?.length ?? 0)
}

function close(actual: number, expected: number, tolerance: number) {
  return Math.abs(actual - expected) <= tolerance + 1e-8
}

/** Check report measurements against eligible evidence using the displayed precision. */
export function supportsNumericClaim(statement: string, facts: readonly FinancialFact[]) {
  const text = statement
    .replace(/\b\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?\b|\b\d{1,2}\/\d{1,2}\b/g, '')
    .replace(/\d+(?:日|天|周|月|年|季|根)|[一二三四]季度|(?:\bQ[1-4]\b)/gi, '')
  const amounts = [...text.matchAll(numberPattern)]
  const values = new Set<number>()
  const collect = (value: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value)) values.add(value)
    else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (!['symbol', 'inputFactIds', 'barCount', 'totalBarCount'].includes(key)) collect(child)
      }
    }
  }
  for (const fact of facts) {
    if (fact.evidenceLevel === 'lead' || fact.evidenceLevel === 'title_only') continue
    collect(fact.value)
  }
  const supported = (amount: number, tolerance: number, percent: boolean) => [...values].some((value) => (
    close(value, amount, tolerance) || (percent && close(value * 100, amount, tolerance))
  ))
  const parsed = (token: string) => Number(token.replaceAll(',', ''))
  const percents = amounts.filter(([, , unit]) => unit === '%' || unit === '％')
  const isTechnical = percents.length > 0 && technicalRelationship.test(text)
  if (isTechnical) for (const match of text.matchAll(ranges)) {
    const from = parsed(match[1]!), to = parsed(match[2]!)
    if (!(from > 0 && to > 0)) continue
    const percent = percents.find((part) => part.index >= match.index + match[0].length)
    if (!percent) continue
    const change = (to / from - 1) * 100
    const shown = parsed(percent[1]!)
    const rounding = precision(percent[1]!) + (precision(match[2]!) / from
      + to * precision(match[1]!) / (from * from)) * 100
    if (!close(shown, change, rounding) && !(shown >= 0 && close(shown, Math.abs(change), rounding))) return false
  }
  for (const match of amounts) {
    const [, token = '', unit] = match
    const scale = unit === '亿' ? 1e8 : unit === '万' ? 1e4 : 1
    const amount = parsed(token) * scale
    const tolerance = precision(token) * scale
    const percent = unit === '%' || unit === '％'
    if (supported(amount, tolerance, percent)) continue
    if (percent && isTechnical && [...text.matchAll(ranges)].some((range) => {
      const from = parsed(range[1]!), to = parsed(range[2]!)
      return from > 0 && to > 0 && supported(from, precision(range[1]!), false)
        && supported(to, precision(range[2]!), false) && close(Math.abs((to / from - 1) * 100), Math.abs(amount), tolerance)
    })) continue
    if ((unit === 'x' || unit === '×' || unit === '倍') && valuationRelationship.test(text)) {
      const pair = text.match(new RegExp(String.raw`(${decimal})\s*[/÷]\s*(${decimal})`))
      if (pair) {
        const numerator = parsed(pair[1]!), denominator = parsed(pair[2]!)
        if (denominator > 0 && close(numerator / denominator, amount, tolerance)
          && supported(numerator, precision(pair[1]!), false)
          && supported(denominator, precision(pair[2]!), false)) continue
      }
    }
    // Unqualified standalone digits can be ticker names, dates or enumeration.
    if (!unit && !isTechnical && !text.match(/价格|高点|低点|收入|营收|利润|指引|区间|支撑|阻力|市值|price|revenue/i)) continue
    return false
  }
  return true
}
