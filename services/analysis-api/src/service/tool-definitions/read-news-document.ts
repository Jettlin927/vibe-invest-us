import { Type } from '@earendil-works/pi-ai'
import type { RegisteredToolDefinition } from './types.js'

export const readNewsDocumentDefinition: RegisteredToolDefinition = {
  model: {
    name: 'read_news_document',
    description: '读取本次研究中带公开链接的公司事件、新闻候选或外部搜索线索的正文片段。factId 使用事实短编号或原始 ID',
    parameters: Type.Object({ factId: Type.String({ minLength: 1 }) }),
  },
  resultSchema: Type.Object({ facts: Type.Array(Type.Unknown()) }),
  allowedRoles: ['news'], allowedStages: ['research'], sideEffect: 'read_only',
  externalNetwork: 'financial_data', hostAccess: 'none', resultRetention: 'research_record',
  modelProjection: 'bounded_summary', executionMode: 'parallel', countsAsToolRound: true,
}
