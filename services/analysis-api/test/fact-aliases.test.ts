import assert from 'node:assert/strict'
import test from 'node:test'

import {
  aliasCategory, assignFactAliases, factAliasRows, resolveFactAliases,
} from '../src/service/fact-aliases.js'

const facts = [
  { id: 'fact:quote:NVDA', type: 'quote' },
  { id: 'fact:technical:NVDA', type: 'technical_evidence' },
  { id: 'fact:financial:NVDA:revenue', type: 'financial_metric' },
  { id: 'fact:valuation:NVDA', type: 'deterministic_valuation' },
  { id: 'fact:event:NVDA', type: 'official_company_event' },
  { id: 'fact:news:NVDA:1', type: 'news' },
  { id: 'fact:news:NVDA:2', type: 'news' },
]

test('短编号按事实类别与出现顺序分配且同一事实只分配一次', () => {
  const index = assignFactAliases(facts)
  assert.equal(index.factIdToAlias.get('fact:quote:NVDA'), 'M1')
  assert.equal(index.factIdToAlias.get('fact:technical:NVDA'), 'T1')
  assert.equal(index.factIdToAlias.get('fact:financial:NVDA:revenue'), 'F1')
  assert.equal(index.factIdToAlias.get('fact:valuation:NVDA'), 'V1')
  assert.equal(index.factIdToAlias.get('fact:event:NVDA'), 'E1')
  assert.equal(index.factIdToAlias.get('fact:news:NVDA:1'), 'N1')
  assert.equal(index.factIdToAlias.get('fact:news:NVDA:2'), 'N2')

  const extended = assignFactAliases([
    facts[0]!,
    { id: 'fact:news:NVDA:3', type: 'news' },
  ], index)
  assert.equal(extended.factIdToAlias.get('fact:news:NVDA:3'), 'N3')
  assert.equal(extended.factIdToAlias.get('fact:quote:NVDA'), 'M1')
})

test('未知事实类型归入财务编号，提交时回填真实 fact.id', () => {
  assert.equal(aliasCategory({ id: 'fact:x', type: 'mystery' }), 'F')
  const index = assignFactAliases(facts)
  const report = {
    title: 'NVDA',
    supportingEvidence: ['F1', 'N2', 'fact:already-real'],
    keyJudgments: [{ judgment: '需求强劲', evidence: ['T1', 'N1'] }],
    invalidationConditions: ['跌破 F1'],
  }
  const resolved = resolveFactAliases(report, index)
  assert.deepEqual(resolved.supportingEvidence, [
    'fact:financial:NVDA:revenue', 'fact:news:NVDA:2', 'fact:already-real',
  ])
  assert.deepEqual(resolved.keyJudgments[0]?.evidence, ['fact:technical:NVDA', 'fact:news:NVDA:1'])
  assert.deepEqual(resolved.invalidationConditions, ['跌破 F1'])
  assert.equal(resolved.title, 'NVDA')
})

test('编号表只列出已分配编号的事实且保持原顺序', () => {
  const index = assignFactAliases(facts)
  const rows = factAliasRows([...facts, { id: 'fact:orphan', type: 'news' }], index)
  assert.deepEqual(rows.map(({ alias }) => alias), ['M1', 'T1', 'F1', 'V1', 'E1', 'N1', 'N2'])
  assert.deepEqual(rows[5], { alias: 'N1', factId: 'fact:news:NVDA:1', type: 'news' })
})
