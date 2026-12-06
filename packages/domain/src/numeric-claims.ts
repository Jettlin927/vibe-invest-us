import type { FinancialFact } from './financial-data.js'

const decimal = String.raw`[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`
const numberPattern = new RegExp(String.raw`(${decimal})\s*(%|％|[x×倍]|(?:亿|万)\s*(?:美元|USD|股)?|美元|USD|股)?`, 'gu')
const ranges = new RegExp(String.raw`(${decimal})\s*(?:美元|USD)?\s*(?:至|到|→|[-–—~～])\s*(?:(?:高点|低点|峰值|谷底|high|low)\s*)?(${decimal})`, 'gu')
const changeRelationship = /回撤|跌幅|涨幅|涨跌|同比|环比|drawdown|decline|gain|yoy|qoq/i
const valuationRelationship = /市盈率|\bP\/?E\b/i

function precision(token: string) {
  return 0.5 * 10 ** -(token.split('.')[1]?.length ?? 0)
}

function close(actual: number, expected: number, tolerance: number) {
  return Math.abs(actual - expected) <= tolerance + 1e-8
}

const periodLabel = /(?<![A-Za-z0-9_])(?:CY|FY)\d{4}(?:[ -]?Q[1-4])?(?![A-Za-z0-9_])/gi
const periodScope = /(?<![A-Za-z])TTM(?![A-Za-z])|过去(?:四|4)个季度|滚动(?:十二|12)个月/gi
const metricLabel = /(?<gross_margin>毛利率)|(?<operating_margin>经营利润率|运营利润率|营业利润率)|(?<fcf_margin>自由现金流利润率)|(?<operating_cash_flow_margin>经营现金流利润率)|(?<revenue>营收|营业收入|销售收入|收入|revenue)|(?<net_income>净利润|净收益|净利(?!率)|net income)|(?<gross_profit>毛利润|毛利(?!率)|gross profit)|(?<operating_income>经营利润|运营利润|营业利润|operating income)|(?<operating_cash_flow>经营现金流|经营活动现金流)|(?<free_cash_flow>自由现金流|FCF)|(?<capex>资本开支|资本支出|capex)|(?<diluted_shares>稀释股数|稀释股份)|(?<eps_diluted>稀释每股收益|每股收益|摊薄EPS|EPS)|(?<pe>市盈率|\bP\/?E\b)|(?<ps>市销率|\bP\/?S\b)|(?<evToEbitda>(?:企业价值|EV)\/EBITDA)|(?<evToRevenue>(?:企业价值|EV)\/(?:收入|营收|Revenue))|(?<regular_close>正常收盘(?:价)?|常规收盘(?:价)?|正式收盘(?:价)?|最新收盘(?:价)?|日线收盘(?:价)?|收盘(?:价)?|(?<=日)收(?=\s*[\d$]))|(?<after_hours>盘后(?:最新)?(?:成交(?:价)?|报价|价格|价))|(?<volume_ratio>量比|成交量比)|(?<quote>现价|当前价格)/giu
const multipleMetrics = ['pe', 'ps', 'evToEbitda', 'evToRevenue']

type Measurement = { metric: string; value: number; period?: string; scope?: string; sensitivity?: [number, number] }

function qualifiedMeasurements(fact: FinancialFact): Measurement[] {
  if (fact.type === 'regular_close' && typeof fact.value === 'number') return [{ metric: 'regular_close', value: fact.value }]
  if (fact.type === 'quote' && typeof fact.value === 'number') return [
    { metric: 'quote', value: fact.value },
    ...(fact.marketSession === 'after_hours' ? [{ metric: 'after_hours', value: fact.value }] : []),
  ]
  if (!fact.value || typeof fact.value !== 'object') return []
  const value = fact.value as Record<string, unknown>
  if (fact.type === 'technical_evidence' && value.volumePrice && typeof value.volumePrice === 'object'
    && 'volumeRatio5To20' in value.volumePrice && typeof value.volumePrice.volumeRatio5To20 === 'number') {
    return [{ metric: 'volume_ratio', value: value.volumePrice.volumeRatio5To20 }]
  }
  if (fact.type === 'supplemental_financial' && Array.isArray(value.metrics) && typeof value.period === 'string') {
    const period = value.period
    return (value.metrics as unknown[]).flatMap((metric) => {
      if (!metric || typeof metric !== 'object' || !('metric' in metric) || !('value' in metric)
        || typeof metric.metric !== 'string' || typeof metric.value !== 'number') return []
      return [{ metric: metric.metric, value: metric.value, period, scope: 'quarter' }]
    })
  }
  if (['reported_financial', 'derived_financial_metric'].includes(fact.type)
    && typeof value.metric === 'string' && typeof value.value === 'number') return [{
    metric: value.metric, value: value.value,
    period: typeof value.period === 'string' ? value.period : undefined,
    scope: typeof value.scope === 'string' ? value.scope : undefined,
  }]
  if (['valuation_multiple', 'deterministic_valuation'].includes(fact.type)
    && typeof value.method === 'string' && typeof value.multiple === 'number') {
    const [low, high] = Array.isArray(value.sensitivityRange) ? value.sensitivityRange : []
    const usesTrailingDenominator = typeof value.formula === 'string' && /\/\s*ttm_\w+/.test(value.formula)
    return [{ metric: value.method, value: value.multiple,
      period: typeof value.financialPeriod === 'string' ? value.financialPeriod : undefined,
      scope: usesTrailingDenominator ? 'ttm' : undefined,
      ...(typeof low === 'number' && typeof high === 'number' ? { sensitivity: [low, high] } : {}) }]
  }
  return []
}

function claimContext(statement: string, index: number) {
  const prefix = statement.slice(0, index).split(/[。！？!?；;\n，]|,(?!\d)/u).at(-1) ?? ''
  const labels = [...prefix.matchAll(metricLabel)]
  const label = labels.at(-1)
  const metric = label && Object.keys(label.groups ?? {}).find((key) => label.groups?.[key] !== undefined)
  const period = [...prefix.matchAll(periodLabel)].at(-1)?.[0].replace(/[ -]/g, '').toUpperCase()
  const ttm = [...prefix.matchAll(periodScope)].length > 0
  const measure = label ? prefix.slice(label.index + label[0].length) : prefix
  const relation = /同比|\byoy\b/i.test(measure) ? 'yoy' : /环比|\bqoq\b/i.test(measure) ? 'qoq' : undefined
  const volumeContext = prefix.split(/[（）()]|同时|并且/).at(-1) ?? ''
  const volumeThreshold = metric === 'volume_ratio'
    && /(?:回升至|升至|降至|超过|低于|达到|跌破|大于|小于|高于|不低于|不高于|阈值(?:为)?|≥|≤|>|<)\s*$/.test(measure)
    && !/(?:当前|目前|最新|已|实际)/.test(volumeContext)
  return { metric, period, ttm, relation, volumeThreshold, rangeContext: /敏感性|区间|[（(]/.test(measure),
    supplemental: /\b8\s*[-‑–—]?\s*K\b|未审计|补充披露/i.test(prefix) }
}

const blank = (value: string) => ' '.repeat(value.length)

function rejectedNumbers(statement: string, facts: readonly FinancialFact[], scenarioCondition: boolean) {
  const rejected = new Set<number>()
  const text = statement
    .replace(/\b\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?\b|(?<![\w.])\d{1,2}\/\d{1,2}(?![\w.])/g, blank)
    .replace(periodLabel, blank).replace(periodScope, blank)
    .replace(/\b(?:8\s*[-‑–—]?\s*K|10\s*[-‑–—]?\s*[KQ])\b/gi, blank)
    .replace(/\d+(?:\s*[-–—~～至到]\s*\d+)?\s*(?:个交易日|交易日|个月|个季度|日|天|周|月|年|季|根)|[一二三四]季度|\bQ[1-4]\b/gi, blank)
    .replace(/(?<![A-Za-z0-9_])[CDFMNTEV][1-9]\d*(?![A-Za-z0-9_])/g, blank)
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
  const formalMeasurements: Measurement[] = []
  const supplementalMeasurements: Measurement[] = []
  for (const fact of facts) {
    if (fact.evidenceLevel === 'lead' || fact.evidenceLevel === 'title_only') continue
    if (fact.type === 'supplemental_financial') {
      supplementalMeasurements.push(...qualifiedMeasurements(fact))
    } else {
      formalMeasurements.push(...qualifiedMeasurements(fact))
      collect(fact.value)
    }
  }
  const supported = (amount: number, tolerance: number, percent: boolean) => [...values].some((value) => (
    close(value, amount, tolerance) || (percent && close(value * 100, amount, tolerance))
  ))
  const parsed = (token: string) => Number(token.replaceAll(',', ''))
  const percents = amounts.filter(([, , unit]) => unit === '%' || unit === '％')
  const isChange = percents.length > 0 && changeRelationship.test(text)
  const pairs = [...text.matchAll(ranges)]
  if (isChange) for (const match of pairs) {
    const from = parsed(match[1]!), to = parsed(match[2]!)
    if (!(from > 0 && to > 0)) continue
    const end = match.index + match[0].length
    const percent = percents.find((part) => part.index >= end
      && !/[。！？!?；;\n]/.test(text.slice(end, part.index)))
    if (!percent) continue
    const change = (to / from - 1) * 100
    const shown = parsed(percent[1]!)
    const rounding = precision(percent[1]!) + (precision(match[2]!) / from
      + to * precision(match[1]!) / (from * from)) * 100
    if (!close(shown, change, rounding) && !(shown >= 0 && close(shown, Math.abs(change), rounding))) rejected.add(percent.index)
  }
  for (const match of amounts) {
    const [, token = '', unit] = match
    const scale = unit?.startsWith('亿') ? 1e8 : unit?.startsWith('万') ? 1e4 : 1
    const amount = parsed(token) * scale
    const tolerance = precision(token) * scale
    const percent = unit === '%' || unit === '％'
    const { metric, period, ttm, relation, rangeContext, supplemental, volumeThreshold } = claimContext(statement, match.index)
    if (scenarioCondition && volumeThreshold && (!unit || /^(?:x|×|倍)$/i.test(unit))) continue
    const measurements = supplemental ? supplementalMeasurements : formalMeasurements
    const multipleRange = rangeContext && metric && multipleMetrics.includes(metric) && pairs.find((range) => {
      const end = range.index + range[0].length
      return match.index >= range.index && match.index < end && /^\s*(?:x|×|倍)/i.test(text.slice(end))
    })
    if (multipleRange) {
      const [, low = '', high = ''] = multipleRange
      if (!measurements.some(({ metric: key, period: factPeriod, scope, sensitivity }) =>
        key === metric && (!period || factPeriod === period) && (!ttm || scope === 'ttm') && sensitivity
        && close(sensitivity[0], parsed(low), precision(low)) && close(sensitivity[1], parsed(high), precision(high)))) {
        rejected.add(match.index)
      }
      continue
    }
    const isMultiple = /^(?:x|×|倍)$/i.test(unit ?? '')
    if (metric && (supplemental || ['regular_close', 'after_hours', 'volume_ratio'].includes(metric)
      || (metric === 'quote' ? measurements.some(({ metric }) => metric === 'quote')
        : multipleMetrics.includes(metric) ? measurements.some(({ metric }) => multipleMetrics.includes(metric))
          : measurements.some(({ metric }) => !['quote', 'regular_close', 'after_hours', 'volume_ratio'].includes(metric)
              && !multipleMetrics.includes(metric))))) {
      const ratio = metric.endsWith('_margin') || Boolean(relation && percent)
      const key = ratio && relation && percent && !metric.endsWith('_margin') ? [metric, relation].join('_') : metric
      const shares = unit?.endsWith('股') ?? false
      const money = /美元|USD/i.test(unit ?? '')
      if (ratio !== percent || (metric !== 'volume_ratio' && isMultiple !== multipleMetrics.includes(metric))
        || (shares && metric !== 'diluted_shares') || (money && ['diluted_shares', 'volume_ratio'].includes(metric))) {
        rejected.add(match.index)
        continue
      }
      if (measurements.some((measurement) => measurement.metric === key
        && (!period || measurement.period === period)
        && (!ttm || measurement.scope === 'ttm')
        && close(measurement.value * (percent ? 100 : 1), amount, tolerance))) continue
      rejected.add(match.index)
      continue
    }
    if (supported(amount, tolerance, percent)) continue
    if (percent && isChange && pairs.some((range) => {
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
    if (/(?:YTD|年初至今|累计)/i.test(text) && text.includes('+')) {
      const equals = text.indexOf('=')
      const terms = equals >= 0 ? amounts.filter((part) => part.index < equals) : []
      if (terms.length >= 2 && terms.length <= 4 && match.index > equals) {
        const toAmount = ([, value = '', termUnit]: RegExpMatchArray) => parsed(value)
          * (termUnit?.startsWith('亿') ? 1e8 : termUnit?.startsWith('万') ? 1e4 : 1)
        if (terms.every((part) => supported(toAmount(part), tolerance, false))
          && close(terms.reduce((sum, part) => sum + toAmount(part), 0), amount, tolerance)) continue
      }
    }
    // Unqualified standalone digits can be ticker names, dates or enumeration.
    if (!unit && !isChange && !text.match(/价格|高点|低点|收入|营收|利润|指引|区间|支撑|阻力|市值|price|revenue/i)) continue
    rejected.add(match.index)
  }
  return rejected
}


/** Check report measurements against eligible evidence using the displayed precision. */
export function supportsNumericClaim(statement: string, facts: readonly FinancialFact[], scenarioCondition = false) {
  return !rejectedNumbers(statement, facts, scenarioCondition).size
}

function claimParts(text: string, separators: RegExp) {
  const parts: Array<{ body: string; separator: string; start: number; end: number }> = []
  let depth = 0
  let start = 0
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!
    if ('（([【'.includes(character)) depth++
    if ('）)]】'.includes(character) && depth) depth--
    if (depth || !separators.test(character)) continue
    if (character === ',' && /\d/.test(text[index - 1] ?? '') && /\d/.test(text[index + 1] ?? '')) continue
    parts.push({ body: text.slice(start, index).trim(), separator: character, start, end: index })
    start = index + 1
  }
  parts.push({ body: text.slice(start).trim(), separator: '', start, end: text.length })
  return parts.filter(({ body }) => body)
}

/** Preserve independently supported clauses. Keep conditional/causal sentences together. */
export function auditNumericClaims(statement: string, facts: readonly FinancialFact[], scenarioCondition = false) {
  const positions = rejectedNumbers(statement, facts, scenarioCondition)
  if (!positions.size) return { text: statement, rejected: [] }
  const overlaps = (start: number, end: number) => [...positions].some((index) => index >= start && index < end)
  const rejected: string[] = []
  const accepted = []
  for (const sentence of claimParts(statement, /[。！？!?；;\n]/u)) {
    if (!overlaps(sentence.start, sentence.end)) {
      accepted.push(sentence.body + sentence.separator)
      continue
    }
    if (/^(?:若|如果|倘若|只要|一旦|除非)|[，,]\s*(?:则|才|否则|因此|所以|从而|意味着)|\b(?:if|unless|otherwise)\b/i.test(sentence.body)) {
      rejected.push(sentence.body)
      continue
    }
    const clauses = claimParts(statement.slice(sentence.start, sentence.end), /[，,]/u)
    const verified = []
    for (const clause of clauses) {
      if (overlaps(sentence.start + clause.start, sentence.start + clause.end) || !supportsNumericClaim(clause.body, facts, scenarioCondition)) {
        rejected.push(clause.body)
      } else verified.push(clause.body.replace(/^(?:而|但|同时|此外)[，,]?\s*/, ''))
    }
    if (verified.length) accepted.push(verified.join('，') + sentence.separator)
  }
  return { text: accepted.join('').trim(), rejected }
}
