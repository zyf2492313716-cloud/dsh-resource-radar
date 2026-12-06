/** 各数据源的取数与归一化。所有函数都返回统一结构，网络错误交给上层分组展示。 */

import { XMLParser } from 'fast-xml-parser'

export const SOURCE_KEYS = ['radar', 'arxiv', 'pubmed', 'github', 'hn'] as const
export type SourceKey = (typeof SOURCE_KEYS)[number]

export const SOURCE_LABELS: Record<SourceKey, string> = {
  radar: '福利与资源',
  arxiv: 'arXiv 论文',
  pubmed: 'PubMed 文献',
  github: 'GitHub 仓库',
  hn: 'Hacker News',
}

export type ExtraValue = string | number | boolean | null | string[]

export interface ResourceItem {
  source: SourceKey
  id: string
  title: string
  url: string
  summary: string
  author: string
  published: string
  kind: string
  category: string
  obtain: string
  score: number
  tags: string[]
  extra: Record<string, ExtraValue>
}

export interface SourceGroup {
  source: SourceKey
  label: string
  count: number
  error: string
  items: ResourceItem[]
}

export interface SearchResult {
  query: string
  sources: SourceKey[]
  total: number
  elapsedMs: number
  groups: SourceGroup[]
}

export interface SearchOptions {
  query: string
  limit: number
  kind?: string
  category?: string
  obtain?: string
  days?: number
  minScore?: number
  sort?: string
  timeoutMs: number
  instance: string
  /** 装了 resource-radar 技能时，本地聚合服务地址；空字符串表示不用。 */
  localService?: string
  signal?: AbortSignal
}

const UA = 'dsh-resource-radar/0.1 (+deepseek-harness)'
const CACHE_TTL_MS = 5 * 60 * 1000
const CACHE_MAX = 200

interface CacheEntry {
  value: ResourceItem[]
  expires: number
}

const cache = new Map<string, CacheEntry>()

function cacheGet(key: string): ResourceItem[] | undefined {
  const hit = cache.get(key)
  if (!hit) return undefined
  if (hit.expires <= Date.now()) {
    cache.delete(key)
    return undefined
  }
  return hit.value
}

function cacheSet(key: string, value: ResourceItem[]): void {
  if (!value.length) return
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest) cache.delete(oldest)
  }
  cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS })
}

export function clearCache(): void {
  cache.clear()
}

function clip(text: string, size: number): string {
  const flat = (text || '').replace(/\s+/g, ' ').trim()
  return flat.length > size ? flat.slice(0, size) + '…' : flat
}

function stripTags(text: string): string {
  return (text || '').replace(/<[^>]+>/g, '')
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(textOf).join(' ')
  if (value && typeof value === 'object') {
    const node = value as Record<string, unknown>
    if ('#text' in node) return textOf(node['#text'])
  }
  return ''
}

function joinUrl(base: string, path: string, params?: Record<string, string | number | undefined>): string {
  const url = new URL(path, base.endsWith('/') ? base : base + '/')
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value))
  }
  return url.toString()
}

async function fetchText(url: string, opts: { timeoutMs: number; signal?: AbortSignal; headers?: Record<string, string> }): Promise<string> {
  const timeout = AbortSignal.timeout(opts.timeoutMs)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  const response = await fetch(url, {
    signal,
    headers: {
      'user-agent': UA,
      accept: '*/*',
      ...opts.headers,
    },
  })
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`.trim())
  }
  return await response.text()
}

async function fetchJson<T>(url: string, opts: { timeoutMs: number; signal?: AbortSignal; headers?: Record<string, string> }): Promise<T> {
  const body = await fetchText(url, { ...opts, headers: { accept: 'application/json', ...opts.headers } })
  try {
    return JSON.parse(body) as T
  } catch {
    throw new Error('上游返回的不是 JSON')
  }
}

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('已取消')
}

// ---------------------------------------------------------------- radar

interface RadarItem {
  id?: number | string
  title?: string
  url?: string
  summary?: string
  kind?: string
  category?: string
  obtain?: string
  score?: number
  tags?: string[]
  codes?: string[]
  expires_at?: string
  published_at?: string
  published?: string
  first_seen_at?: string
  source_id?: string
  author?: string
}

interface RadarPayload {
  items?: RadarItem[]
}

interface LocalRadarItem extends RadarItem {
  origin?: string
  extra?: Record<string, unknown>
}

interface LocalRadarPayload {
  groups?: Array<{
    source?: string
    count?: number
    error?: string | null
    items?: LocalRadarItem[]
  }>
}

let localCheckedBase = ''
let localCheckedAt = 0
let localIsUp = false

function sanitizeExtra(raw: Record<string, unknown> | undefined): Record<string, ExtraValue> {
  const out: Record<string, ExtraValue> = {}
  for (const [key, value] of Object.entries(raw || {})) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) {
      out[key] = value
    } else if (Array.isArray(value)) {
      out[key] = value.map((entry) => String(entry))
    }
  }
  return out
}

function mapLocalRadar(row: LocalRadarItem): ResourceItem {
  return {
    source: 'radar',
    id: String(row.id ?? ''),
    title: row.title || '',
    url: row.url || '',
    summary: clip(row.summary || '', 240),
    author: row.author || row.source_id || '',
    published: (row.published || row.published_at || '').slice(0, 19),
    kind: row.kind || '',
    category: row.category || '',
    obtain: row.obtain || '',
    score: Number(row.score || 0),
    tags: (row.tags || []).slice(0, 6),
    extra: sanitizeExtra(row.extra),
  }
}

async function localAlive(base: string, timeoutMs: number): Promise<boolean> {
  if (localCheckedBase === base && Date.now() - localCheckedAt < 30000) return localIsUp
  localCheckedBase = base
  localCheckedAt = Date.now()
  try {
    const health = await fetchJson<{ ok?: boolean }>(joinUrl(base, '/health'), {
      timeoutMs: Math.min(timeoutMs, 1000),
    })
    localIsUp = health.ok === true
  } catch {
    localIsUp = false
  }
  return localIsUp
}

/**
 * 装了 resource-radar 技能时优先走本地索引，既避开演示站限流，也能查到完整的历史条目。
 * 返回 null 表示本地不可用，调用方回退到直连实例。
 */
async function searchRadarLocal(opts: SearchOptions): Promise<ResourceItem[] | null> {
  const base = (opts.localService || '').replace(/\/+$/, '')
  if (!base) return null
  if (!(await localAlive(base, opts.timeoutMs))) return null
  const params: Record<string, string | number | undefined> = {
    q: opts.query || undefined,
    sources: 'radar',
    limit: opts.limit,
    kind: opts.kind,
    category: opts.category,
    obtain: opts.obtain,
    days: opts.days,
    min_score: opts.minScore,
  }
  const url = joinUrl(base, '/search', params)
  const key = `radar-local|${url}`
  const cached = cacheGet(key)
  if (cached) return cached
  try {
    const payload = await fetchJson<LocalRadarPayload>(url, { timeoutMs: opts.timeoutMs, signal: opts.signal })
    const group = (payload.groups || []).find((entry) => entry.source === 'radar')
    if (!group) return null
    if (group.items?.length) {
      const items = group.items.map(mapLocalRadar).slice(0, opts.limit)
      cacheSet(key, items)
      return items
    }
    if (group.error) return null
    return []
  } catch (err) {
    if (opts.signal?.aborted) throw err
    return null
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('已取消'))
      return
    }
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new Error('已取消'))
      },
      { once: true },
    )
  })
}

function normalizeRadar(row: RadarItem): ResourceItem {
  return {
    source: 'radar',
    id: String(row.id ?? ''),
    title: row.title || '',
    url: row.url || '',
    summary: clip(row.summary || '', 240),
    author: row.source_id || '',
    published: (row.published_at || row.first_seen_at || '').slice(0, 19),
    kind: row.kind || '',
    category: row.category || '',
    obtain: row.obtain || '',
    score: Number(row.score || 0),
    tags: (row.tags || []).slice(0, 6),
    extra: {
      codes: row.codes || [],
      expires: row.expires_at || '',
    },
  }
}

export async function searchRadar(opts: SearchOptions): Promise<ResourceItem[]> {
  abortIfNeeded(opts.signal)
  const local = await searchRadarLocal(opts)
  if (local !== null) return local
  const params: Record<string, string | number | undefined> = {
    search: opts.query || undefined,
    limit: opts.limit,
    sort: opts.sort || (opts.query ? 'score' : 'newest'),
    unexpired: 1,
    maxAgeDays: 180,
    kind: opts.kind,
    category: opts.category,
    obtain: opts.obtain,
    minScore: opts.minScore,
    since: opts.days ? new Date(Date.now() - Math.max(1, opts.days) * 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z') : undefined,
  }
  const url = joinUrl(opts.instance, '/api/items', params)
  const key = `radar|${url}`
  const cached = cacheGet(key)
  if (cached) return cached

  let payload: RadarPayload
  try {
    payload = await fetchJson<RadarPayload>(url, { timeoutMs: opts.timeoutMs, signal: opts.signal })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (!/429/.test(message)) throw err
    await sleep(1500, opts.signal)
    payload = await fetchJson<RadarPayload>(url, { timeoutMs: opts.timeoutMs, signal: opts.signal })
  }
  const items = (payload.items || [])
    .filter((row) => row && row.id !== undefined)
    .map(normalizeRadar)
    .slice(0, opts.limit)
  cacheSet(key, items)
  return items
}

export async function getRadarItem(
  id: string,
  opts: { instance: string; localService?: string; timeoutMs: number; signal?: AbortSignal },
): Promise<ResourceItem> {
  abortIfNeeded(opts.signal)
  if (!/^\d+$/.test(id)) throw new Error('资源 id 必须是数字')
  const base = (opts.localService || '').replace(/\/+$/, '')
  if (base && (await localAlive(base, opts.timeoutMs))) {
    try {
      const local = await fetchJson<LocalRadarItem>(joinUrl(base, '/item', { id }), {
        timeoutMs: opts.timeoutMs,
        signal: opts.signal,
      })
      if (local && local.id !== undefined) return mapLocalRadar(local)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message.startsWith('404')) throw new Error('没有找到这条资源')
      if (opts.signal?.aborted) throw err
    }
  }
  const payload = await fetchJson<RadarItem>(joinUrl(opts.instance, `/api/items/${id}`), {
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
  })
  if (!payload || payload.id === undefined) throw new Error('没有找到这条资源')
  return normalizeRadar(payload)
}

// ---------------------------------------------------------------- arXiv

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
  parseTagValue: false,
})

interface ArxivEntry {
  id?: unknown
  title?: unknown
  summary?: unknown
  published?: unknown
  author?: unknown
  category?: unknown
  link?: unknown
}

function firstLink(entry: ArxivEntry): { url: string; pdf: string } {
  let url = ''
  let pdf = ''
  for (const raw of asArray(entry.link)) {
    if (!raw || typeof raw !== 'object') continue
    const link = raw as Record<string, unknown>
    const href = String(link['@_href'] || '')
    if (!href) continue
    if (link['@_title'] === 'pdf' || link['@_type'] === 'application/pdf') pdf = href
    if (!url && (link['@_rel'] === 'alternate' || !link['@_rel'])) url = href
  }
  return { url, pdf }
}

export async function searchArxiv(opts: SearchOptions): Promise<ResourceItem[]> {
  abortIfNeeded(opts.signal)
  const query = `all:"${opts.query.replace(/"/g, '')}"`
  const url =
    'https://export.arxiv.org/api/query?' +
    new URLSearchParams({
      search_query: query,
      start: '0',
      max_results: String(opts.limit),
      sortBy: 'relevance',
    }).toString()
  const key = `arxiv|${url}`
  const cached = cacheGet(key)
  if (cached) return cached

  const body = await fetchText(url, { timeoutMs: opts.timeoutMs, signal: opts.signal, headers: { accept: 'application/atom+xml' } })
  const doc = xmlParser.parse(body) as { feed?: { entry?: ArxivEntry | ArxivEntry[] } }
  const entries = asArray(doc.feed?.entry)
  const items: ResourceItem[] = []
  for (const entry of entries) {
    if (!entry) continue
    const rawId = textOf(entry.id)
    const link = firstLink(entry)
    const cats = asArray(entry.category)
      .map((cat) => (cat && typeof cat === 'object' ? String((cat as Record<string, unknown>)['@_term'] || '') : ''))
      .filter(Boolean)
    const authors = asArray(entry.author)
      .map((author) => (author && typeof author === 'object' ? textOf((author as Record<string, unknown>).name) : ''))
      .filter(Boolean)
    items.push({
      source: 'arxiv',
      id: rawId.split('/').pop()?.replace(/v\d+$/, '') || rawId,
      title: clip(textOf(entry.title), 300),
      url: link.url || rawId,
      summary: clip(textOf(entry.summary), 240),
      author: authors.slice(0, 3).join('、'),
      published: textOf(entry.published).slice(0, 10),
      kind: 'paper',
      category: cats[0] || 'arxiv',
      obtain: 'free',
      score: 0,
      tags: cats.slice(0, 3),
      extra: { pdf: link.pdf },
    })
  }
  cacheSet(key, items)
  return items
}

// ---------------------------------------------------------------- PubMed via Europe PMC

interface EuropePmcResult {
  id?: string
  pmid?: string
  doi?: string
  title?: string
  abstractText?: string
  authorString?: string
  journalTitle?: string
  pubYear?: string
  firstPublicationDate?: string
  source?: string
  isOpenAccess?: string
}

interface EuropePmcPayload {
  resultList?: { result?: EuropePmcResult[] }
}

export async function searchPubmed(opts: SearchOptions): Promise<ResourceItem[]> {
  abortIfNeeded(opts.signal)
  const url = joinUrl('https://www.ebi.ac.uk', '/europepmc/webservices/rest/search', {
    query: opts.query,
    format: 'json',
    pageSize: opts.limit,
    resultType: 'core',
  })
  const key = `pubmed|${url}`
  const cached = cacheGet(key)
  if (cached) return cached

  const payload = await fetchJson<EuropePmcPayload>(url, { timeoutMs: opts.timeoutMs, signal: opts.signal })
  const rows = payload.resultList?.result || []
  const items: ResourceItem[] = rows.map((row) => {
    const pmid = row.pmid || ''
    const source = row.source || 'MED'
    const id = pmid || row.id || ''
    return {
      source: 'pubmed',
      id,
      title: clip(stripTags(row.title || ''), 300),
      url: pmid
        ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`
        : `https://europepmc.org/article/${source}/${row.id || ''}`,
      summary: clip(stripTags(row.abstractText || ''), 240),
      author: clip(row.authorString || '', 80),
      published: (row.firstPublicationDate || row.pubYear || '').slice(0, 10),
      kind: 'paper',
      category: 'biomed',
      obtain: 'free',
      score: 0,
      tags: row.journalTitle ? [row.journalTitle] : [],
      extra: {
        doi: row.doi || '',
        pmid,
        openAccess: row.isOpenAccess === 'Y',
      },
    }
  })
  cacheSet(key, items)
  return items
}

// ---------------------------------------------------------------- GitHub

interface GithubRepo {
  id?: number
  full_name?: string
  html_url?: string
  description?: string | null
  pushed_at?: string
  stargazers_count?: number
  language?: string | null
  topics?: string[]
  owner?: { login?: string }
}

interface GithubPayload {
  items?: GithubRepo[]
}

export async function searchGithub(opts: SearchOptions): Promise<ResourceItem[]> {
  abortIfNeeded(opts.signal)
  const url = joinUrl('https://api.github.com', '/search/repositories', {
    q: opts.query,
    sort: 'stars',
    order: 'desc',
    per_page: opts.limit,
  })
  const key = `github|${url}`
  const cached = cacheGet(key)
  if (cached) return cached

  const token = process.env.RESOURCE_RADAR_GITHUB_TOKEN || process.env.GITHUB_TOKEN || ''
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
  }
  if (token) headers.authorization = `Bearer ${token}`

  const payload = await fetchJson<GithubPayload>(url, { timeoutMs: opts.timeoutMs, signal: opts.signal, headers })
  const items: ResourceItem[] = (payload.items || []).map((repo) => ({
    source: 'github',
    id: repo.full_name || String(repo.id || ''),
    title: repo.full_name || '',
    url: repo.html_url || '',
    summary: clip(repo.description || '', 240),
    author: repo.owner?.login || '',
    published: (repo.pushed_at || '').slice(0, 10),
    kind: 'opensource',
    category: 'opensource',
    obtain: 'free',
    score: Math.min(Number(repo.stargazers_count || 0), 100),
    tags: (repo.topics || []).slice(0, 5),
    extra: {
      stars: Number(repo.stargazers_count || 0),
      language: repo.language || '',
    },
  }))
  cacheSet(key, items)
  return items
}

// ---------------------------------------------------------------- Hacker News

interface HnHit {
  objectID?: string
  title?: string
  story_title?: string
  url?: string
  story_text?: string
  comment_text?: string
  author?: string
  created_at?: string
  points?: number
  num_comments?: number
}

interface HnPayload {
  hits?: HnHit[]
}

export async function searchHn(opts: SearchOptions): Promise<ResourceItem[]> {
  abortIfNeeded(opts.signal)
  const url = joinUrl('https://hn.algolia.com', '/api/v1/search', {
    query: opts.query,
    tags: 'story',
    hitsPerPage: opts.limit,
  })
  const key = `hn|${url}`
  const cached = cacheGet(key)
  if (cached) return cached

  const payload = await fetchJson<HnPayload>(url, { timeoutMs: opts.timeoutMs, signal: opts.signal })
  const items: ResourceItem[] = (payload.hits || []).map((hit) => {
    const objectId = hit.objectID || ''
    return {
      source: 'hn',
      id: objectId,
      title: hit.title || hit.story_title || '',
      url: hit.url || `https://news.ycombinator.com/item?id=${objectId}`,
      summary: clip(stripTags(hit.story_text || hit.comment_text || ''), 200),
      author: hit.author || '',
      published: (hit.created_at || '').slice(0, 10),
      kind: 'news',
      category: 'tech',
      obtain: 'free',
      score: Math.min(Number(hit.points || 0), 100),
      tags: [],
      extra: {
        points: Number(hit.points || 0),
        comments: Number(hit.num_comments || 0),
      },
    }
  })
  cacheSet(key, items)
  return items
}

// ---------------------------------------------------------------- 调度

const ADAPTERS: Record<SourceKey, (opts: SearchOptions) => Promise<ResourceItem[]>> = {
  radar: searchRadar,
  arxiv: searchArxiv,
  pubmed: searchPubmed,
  github: searchGithub,
  hn: searchHn,
}

export function parseSources(input: readonly string[] | undefined): SourceKey[] {
  if (!input || !input.length) return ['radar']
  if (input.includes('all')) return [...SOURCE_KEYS]
  const valid = input.filter((key): key is SourceKey => (SOURCE_KEYS as readonly string[]).includes(key))
  return valid.length ? [...new Set(valid)] : ['radar']
}

function dedupe(items: ResourceItem[]): ResourceItem[] {
  const seen = new Set<string>()
  const out: ResourceItem[] = []
  for (const item of items) {
    const key = item.url || `${item.source}:${item.id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

export async function searchAll(opts: SearchOptions & { sources: SourceKey[] }): Promise<SearchResult> {
  const started = Date.now()
  const groups: SourceGroup[] = []
  const tasks = opts.sources.map(async (source): Promise<SourceGroup> => {
    try {
      const items = dedupe(await ADAPTERS[source]({ ...opts, limit: opts.limit })).slice(0, opts.limit)
      return { source, label: SOURCE_LABELS[source], count: items.length, error: '', items }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (opts.signal?.aborted) throw new Error('已取消')
      return { source, label: SOURCE_LABELS[source], count: 0, error: clip(message, 160), items: [] }
    }
  })
  const settled = await Promise.all(tasks)
  for (const group of settled) groups.push(group)
  abortIfNeeded(opts.signal)
  return {
    query: opts.query,
    sources: opts.sources,
    total: groups.reduce((sum, group) => sum + group.count, 0),
    elapsedMs: Date.now() - started,
    groups,
  }
}
