import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import { apply, Config, name as pluginName, inject } from '../lib/index.js'
import { clearCache } from '../lib/sources.js'

function makeContext() {
  const definitions = []
  const ctx = {
    tools: {
      register(definition) {
        definitions.push(definition)
        return () => {}
      },
    },
    effect(fn) {
      const disposer = fn()
      return disposer
    },
  }
  return { ctx, definitions }
}

const config = {
  instance: 'https://radar.example',
  localService: '',
  timeoutMs: 5000,
  maxResults: 5,
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

beforeEach(() => {
  clearCache()
})

test('plugin metadata and config defaults', () => {
  assert.equal(pluginName, 'resource-radar')
  assert.deepEqual(inject, ['tools'])
  assert.equal(Config({}).instance, 'https://radar.zichuanlan.top')
  assert.equal(Config({}).maxResults, 8)
  assert.equal(Config({}).localService, 'http://127.0.0.1:8791')
})

test('apply registers two tools with expected schemas', () => {
  const { ctx, definitions } = makeContext()
  apply(ctx, config)
  assert.equal(definitions.length, 2)
  assert.deepEqual(definitions.map((d) => d.name), ['resource_radar_search', 'resource_radar_item'])
  assert.deepEqual(definitions[0].parameters.required, ['query'])
  assert.deepEqual(definitions[0].parameters.properties.sources.items.enum, ['radar', 'arxiv', 'pubmed', 'github', 'hn', 'all'])
  assert.equal(definitions[1].parameters.properties.id.type, 'string')
  assert.deepEqual(definitions[1].parameters.required, ['id'])
})

test('search tool clamps limit, maps sources and renders text', async () => {
  let seen = ''
  globalThis.fetch = async (url) => {
    seen = String(url)
    return jsonResponse({
      items: [
        { id: 1, title: 'hit', url: 'https://example.com/1', score: 90, kind: 'freebie', category: 'ai', obtain: 'free' },
      ],
    })
  }
  const { ctx, definitions } = makeContext()
  apply(ctx, config)
  const value = await definitions[0].execute(
    { query: 'AI', sources: ['radar'], limit: 99 },
    { signal: new AbortController().signal },
  )
  assert.equal(value.total, 1)
  assert.equal(value.groups[0].source, 'radar')
  assert.match(seen, /limit=5/)
  const content = definitions[0].output.render({ query: 'AI', limit: 99 }, value)
  assert.match(content[0].text, /查询「AI」共 1 条/)
  assert.match(content[0].text, /https:\/\/example.com\/1/)
})

test('search tool rejects blank query and out-of-range filters', async () => {
  const { ctx, definitions } = makeContext()
  apply(ctx, config)
  await assert.rejects(
    () => definitions[0].execute({ query: '   ' }, { signal: new AbortController().signal }),
    /不能为空/,
  )
  await assert.rejects(
    () => definitions[0].execute({ query: 'x', minScore: 101 }, { signal: new AbortController().signal }),
    /0 到 100/,
  )
  await assert.rejects(
    () => definitions[0].execute({ query: 'x', days: 0 }, { signal: new AbortController().signal }),
    /大于 0/,
  )
})

test('item tool fetches detail and renders codes', async () => {
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/api\/items\/170609$/)
    return jsonResponse({
      id: 170609,
      title: '免费额度',
      url: 'https://example.com/item',
      summary: '一段摘要',
      kind: 'freebie',
      category: 'ai',
      obtain: 'free',
      score: 88,
      tags: ['ai'],
      codes: ['ABC'],
      expires_at: '2026-12-31T00:00:00Z',
      source_id: 'demo',
    })
  }
  const { ctx, definitions } = makeContext()
  apply(ctx, config)
  const value = await definitions[1].execute(
    { id: '170609' },
    { signal: new AbortController().signal },
  )
  assert.equal(value.title, '免费额度')
  const content = definitions[1].output.render({ id: '170609' }, value)
  assert.match(content[0].text, /兑换码 ABC/)
})
