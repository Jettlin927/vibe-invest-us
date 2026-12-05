import { researchStages } from '@vibe-invest/contracts'

export function pipelineIndex(status: string, stages: string[]) {
  if (['completed', 'partial'].includes(status)) return researchStages.length
  return Math.max(0, ...stages.map((stage) => researchStages.indexOf(stage as typeof researchStages[number])))
}

export function pipelineLabel(stage: string) {
  return ({ prefetch: '数据预取', research: '主笔研究', critic: '反方审稿', revision: '修订定稿' } as Record<string, string>)[stage]
}
