import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import {
  clearCache,
  getRadarItem,
  parseSources,
  searchAll,
  searchArxiv,
  searchGithub,
  searchHn,
  searchPubmed,
  searchRadar,
} from '../lib/sources.js'

const base = {
  query: 'test',
  limit: 3,
  timeoutMs: 5000,
  instance: 'https://radar.example',
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function textResponse(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'application/atom+xml' } })
}

beforeEach(() => {
  clearCache()
})

test('radar adapter normalizes fields and calls the right query', async () => {
  let seen = ''
  globalThis.fetch = async (url) => {
    seen = String(url)
    return jsonResponse({
      items: [
        {
          id: 170609,
          title: '免费额度',
          url: 'https://example.com/1',
          summary: '摘要',
          kind: 'freebie',
          category: 'ai',
          obtain: 'free',
          score: 88,
          tags: ['ai'],
          codes: ['ABC'],
          expires_at: '2026-12-31T00:00:00Z',
          published_at: '2026-12-01T10:00:00Z',
          source_id: 'demo',
        },
      ],
    })
  }
  const items = await searchRadar({ ...base, query: 'AI', days: 7, minScore: 60 })
  assert.equal(items.length, 1)
  assert.equal(items[0].id, '170609')
  assert.deepEqual(items[0].extra.codes, ['ABC'])
  assert.match(seen, /\/api\/items\?/)
  assert.match(seen, /search=AI/)
  assert.match(seen, /minScore=60/)
  assert.match(seen, /unexpired=1/)
})

test('arxiv adapter parses atom entries', async () => {
  globalThis.fetch = async () =>
    textResponse(`<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <id>http://arxiv.org/abs/2412.00001v1</id>
          <title>Test Paper</title>
          <summary>An abstract.</summary>
          <published>2025-01-01T00:00:00Z</published>
          <author><name>Alice</name></author>
          <author><name>Bob</name></author>
          <category term="cs.LG"/>
          <link href="http://arxiv.org/abs/2412.00001v1" rel="alternate"/>
          <link title="pdf" href="http://arxiv.org/pdf/2412.00001v1" type="application/pdf"/>
        </entry>
      </feed>`)
  const items = await searchArxiv({ ...base, query: 'graph' })
  assert.equal(items.length, 1)
  assert.equal(items[0].id, '2412.00001')
  assert.equal(items[0].title, 'Test Paper')
  assert.equal(items[0].author, 'Alice、Bob')
  assert.equal(items[0].category, 'cs.LG')
  assert.equal(items[0].extra.pdf, 'http://arxiv.org/pdf/2412.00001v1')
})

test('pubmed adapter uses europe pmc json', async () => {
  globalThis.fetch = async () =>
    jsonResponse({
      resultList: {
        result: [
          {
            pmid: '39961105',
            doi: '10.7326/ANNALS-24-01871',
            title: 'Target trial emulation',
            abstractText: '<p>An abstract.</p>',
            authorString: 'Hernán MA',
            journalTitle: 'Annals of Internal Medicine',
            pubYear: '2024',
            firstPublicationDate: '2024-11-01',
            source: 'MED',
            isOpenAccess: 'Y',
          },
        ],
      },
    })
  const items = await searchPubmed({ ...base, query: 'causal inference' })
  assert.equal(items.length, 1)
  assert.equal(items[0].id, '39961105')
  assert.equal(items[0].url, 'https://pubmed.ncbi.nlm.nih.gov/39961105/')
  assert.equal(items[0].summary, 'An abstract.')
  assert.equal(items[0].extra.doi, '10.7326/ANNALS-24-01871')
  assert.equal(items[0].extra.openAccess, true)
})

test('github adapter maps stars and topics', async () => {
  globalThis.fetch = async () =>
    jsonResponse({
      items: [
        {
          full_name: 'toeverything/AFFiNE',
          html_url: 'https://github.com/toeverything/AFFiNE',
          description: 'Knowledge base',
          pushed_at: '2026-11-01T00:00:00Z',
          stargazers_count: 82501,
          topics: ['notes', 'editor'],
          owner: { login: 'toeverything' },
          language: 'TypeScript',
        },
      ],
    })
  const items = await searchGithub({ ...base, query: 'markdown editor' })
  assert.equal(items[0].id, 'toeverything/AFFiNE')
  assert.equal(items[0].score, 100)
  assert.deepEqual(items[0].tags, ['notes', 'editor'])
  assert.equal(items[0].extra.stars, 82501)
})

test('hn adapter keeps story link and points', async () => {
  globalThis.fetch = async () =>
    jsonResponse({
      hits: [
        {
          objectID: '123',
          title: 'Show HN: something',
          url: 'https://example.com/hn',
          author: 'pg',
          created_at: '2026-11-20T00:00:00Z',
          points: 42,
          num_comments: 7,
        },
      ],
    })
  const items = await searchHn({ ...base, query: 'something' })
  assert.equal(items[0].title, 'Show HN: something')
  assert.equal(items[0].author, 'pg')
  assert.equal(items[0].extra.points, 42)
})

test('searchAll isolates errors and preserves source order', async () => {
  globalThis.fetch = async (url) => {
    const target = String(url)
    if (target.includes('/api/items')) {
      return jsonResponse({ items: [{ id: 1, title: 'radar hit' }] })
    }
    return jsonResponse({ message: 'rate limited' }, 403)
  }
  const result = await searchAll({
    ...base,
    query: 'x',
    sources: ['radar', 'github', 'hn'],
  })
  assert.deepEqual(result.sources, ['radar', 'github', 'hn'])
  assert.deepEqual(result.groups.map((g) => g.source), ['radar', 'github', 'hn'])
  assert.equal(result.groups[0].count, 1)
  assert.match(result.groups[1].error, /403/)
  assert.equal(result.total, 1)
})

test('getRadarItem validates numeric ids', async () => {
  await assert.rejects(() => getRadarItem('abc', base), /数字/)
})

test('parseSources handles defaults, all and garbage', () => {
  assert.deepEqual(parseSources(undefined), ['radar'])
  assert.deepEqual(parseSources(['all']), ['radar', 'arxiv', 'pubmed', 'github', 'hn'])
  assert.deepEqual(parseSources(['github', 'github', 'arxiv']), ['github', 'arxiv'])
  assert.deepEqual(parseSources(['nope']), ['radar'])
})

test('aborted searches reject instead of returning partial data', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => searchAll({ ...base, query: 'x', sources: ['radar'], signal: controller.signal }),
    /取消/,
  )
})
