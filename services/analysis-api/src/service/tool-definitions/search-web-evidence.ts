import { Type } from '@earendil-works/pi-ai'
import type { RegisteredToolDefinition } from './types.js'

export const searchWebEvidenceDefinition: RegisteredToolDefinition = {
  model: {
    name: 'search_web_evidence',
    description: '按主题搜索外部线索，用于补查突发事件、监管与行业动态。结果仍须读取正文核实',
    parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 500 }) }),
  },
  resultSchema: Type.Object({ facts: Type.Array(Type.Unknown()) }),
  allowedRoles: ['main', 'news'], allowedStages: ['research'], sideEffect: 'read_only',
  externalNetwork: 'financial_data', hostAccess: 'none', resultRetention: 'research_record',
  modelProjection: 'bounded_summary', executionMode: 'parallel', countsAsToolRound: true,
  handlerFactory: ({ researchCapability }) => (params, signal, onStart) => (
    researchCapability('search_web_evidence', params, signal, onStart)
  ),
  surfaces: ['analysis', 'conversation'], conversationAvailability: 'conditional',
}
