/** 在线冒烟：打真实上游，确认五个适配器都能取到数据。用法：npm run build && npm run smoke */

import {
  searchArxiv,
  searchGithub,
  searchHn,
  searchPubmed,
  searchRadar,
  searchAll,
} from '../lib/sources.js'

const instance = process.env.RESOURCE_RADAR_INSTANCE || 'https://radar.zichuanlan.top'
const localService = process.env.RESOURCE_RADAR_LOCAL ?? 'http://127.0.0.1:8791'
const timeoutMs = 20000
const limit = 3

const cases = [
  ['radar', () => searchRadar({ query: 'AI', limit, timeoutMs, instance, localService })],
  ['arxiv', () => searchArxiv({ query: 'metagenomics', limit, timeoutMs, instance })],
  ['pubmed', () => searchPubmed({ query: 'causal inference', limit, timeoutMs, instance })],
  ['github', () => searchGithub({ query: 'markdown editor', limit, timeoutMs, instance })],
  ['hn', () => searchHn({ query: 'AI', limit, timeoutMs, instance })],
]

let failed = 0
for (const [name, run] of cases) {
  try {
    const items = await run()
    if (!items.length) throw new Error('返回 0 条')
    console.log(`PASS  ${name}  ${items.length} 条  ${items[0].title.slice(0, 60)}`)
  } catch (err) {
    failed += 1
    console.log(`FAIL  ${name}  ${err instanceof Error ? err.message : String(err)}`)
  }
}

try {
  const result = await searchAll({
    query: 'single cell RNA',
    limit: 2,
    sources: ['radar', 'arxiv', 'pubmed', 'github', 'hn'],
    timeoutMs,
    instance,
    localService,
  })
  const ok = result.groups.filter((group) => group.count > 0).length
  if (result.total === 0) throw new Error('五个源合计 0 条')
  console.log(`PASS  searchAll  ${ok}/5 个源有结果，共 ${result.total} 条，${result.elapsedMs}ms`)
} catch (err) {
  failed += 1
  console.log(`FAIL  searchAll  ${err instanceof Error ? err.message : String(err)}`)
}

console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
process.exit(failed ? 1 : 0)
