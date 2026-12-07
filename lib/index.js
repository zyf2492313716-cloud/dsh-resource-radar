/**
 * DSH 资源雷达插件。
 *
 * 把福利库、arXiv、PubMed、GitHub、Hacker News 收进两个模型可调用的工具：
 * resource_radar_search 做多源检索，resource_radar_item 取福利库单条详情。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import Schema from '@deepseek-ai/schemastery';
import { getRadarItem, parseSources, searchAll, SOURCE_KEYS, } from './sources.js';
export const name = 'resource-radar';
export const inject = ['tools'];
export const Config = Schema.object({
    instance: Schema.string()
        .description('资源雷达实例地址')
        .default('https://radar.zichuanlan.top'),
    localService: Schema.string()
        .description('本地聚合服务地址，留空表示不启用')
        .default('http://127.0.0.1:8791'),
    timeoutMs: Schema.natural()
        .description('单个上游请求超时，毫秒')
        .min(1000)
        .max(60000)
        .default(15000),
    maxResults: Schema.natural()
        .description('每个来源最多返回条数')
        .min(1)
        .max(30)
        .default(8),
});
const sourceEnum = [...SOURCE_KEYS, 'all'];
const extraSchema = {
    type: 'object',
    additionalProperties: true,
};
const itemSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        source: { type: 'string', enum: [...SOURCE_KEYS] },
        id: { type: 'string' },
        title: { type: 'string' },
        url: { type: 'string' },
        summary: { type: 'string' },
        author: { type: 'string' },
        published: { type: 'string' },
        kind: { type: 'string' },
        category: { type: 'string' },
        obtain: { type: 'string' },
        score: { type: 'number' },
        tags: { type: 'array', items: { type: 'string' } },
        extra: extraSchema,
    },
};
const groupSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        source: { type: 'string', enum: [...SOURCE_KEYS] },
        label: { type: 'string' },
        count: { type: 'number' },
        error: { type: 'string' },
        items: { type: 'array', items: itemSchema },
    },
};
const searchSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        query: { type: 'string' },
        sources: { type: 'array', items: { type: 'string', enum: [...SOURCE_KEYS] } },
        total: { type: 'number' },
        elapsedMs: { type: 'number' },
        groups: { type: 'array', items: groupSchema },
    },
};
function extraSummary(item) {
    const extra = item.extra;
    const bits = [];
    const codes = extra.codes;
    if (Array.isArray(codes) && codes.length)
        bits.push('兑换码 ' + codes.join(' / '));
    if (typeof extra.stars === 'number' && extra.stars)
        bits.push(`star ${extra.stars}`);
    if (typeof extra.points === 'number' && extra.points)
        bits.push(`${extra.points} 分`);
    if (typeof extra.doi === 'string' && extra.doi)
        bits.push('doi ' + extra.doi);
    if (extra.openAccess === true)
        bits.push('开放获取');
    if (typeof extra.pdf === 'string' && extra.pdf)
        bits.push('PDF ' + extra.pdf);
    return bits.join('  ');
}
function itemLines(item) {
    const lines = [`- ${item.title}`, `  ${item.url}`];
    const meta = [item.author, item.published, item.kind, item.category, item.obtain].filter(Boolean).join('  ');
    if (meta)
        lines.push('  ' + meta);
    if (item.summary)
        lines.push('  ' + item.summary);
    if (item.tags.length)
        lines.push('  标签 ' + item.tags.join('，'));
    const extra = extraSummary(item);
    if (extra)
        lines.push('  ' + extra);
    return lines;
}
function renderSearch(value) {
    const lines = [`查询「${value.query}」共 ${value.total} 条，耗时 ${value.elapsedMs}ms`];
    for (const group of value.groups) {
        lines.push('');
        if (group.error) {
            lines.push(`[${group.label}] 失败：${group.error}`);
            continue;
        }
        lines.push(`[${group.label}] ${group.count} 条`);
        for (const item of group.items)
            lines.push(...itemLines(item));
    }
    return lines.join('\n');
}
function renderItem(item) {
    const lines = [item.title, item.url];
    const meta = [item.kind, item.category, item.obtain, item.score ? `分 ${item.score}` : ''].filter(Boolean).join('  ');
    if (meta)
        lines.push(meta);
    if (item.summary)
        lines.push('', item.summary);
    if (item.tags.length)
        lines.push('', '标签 ' + item.tags.join('，'));
    const extra = extraSummary(item);
    if (extra)
        lines.push('', extra);
    return lines.join('\n');
}
export function apply(ctx, config) {
    const instance = (process.env.RESOURCE_RADAR_INSTANCE || config.instance).replace(/\/+$/, '');
    ctx.effect(() => ctx.tools.register(defineTool({
        name: 'resource_radar_search',
        description: '多源找资料：福利库（免费额度、限免、网盘、好价）、arXiv 论文、PubMed 文献、GitHub 仓库、Hacker News 热帖。' +
            '找资源、找免费额度、找网盘、查论文、找开源轮子、蹲羊毛时使用。默认只查福利库；' +
            '跨领域找资料时把 sources 设为 ["all"]，或按需组合 radar、arxiv、pubmed、github、hn。' +
            '结果按来源分组，带原始链接；实时源不做二次核验，引用时以链接为准。',
        parameters: {
            query: {
                type: 'string',
                required: true,
                description: '检索关键词，中英文都行。跨领域调研建议用领域内的正式说法或英文术语。',
            },
            sources: {
                type: 'array',
                items: { type: 'string', enum: [...sourceEnum] },
                description: '要查的来源。默认 ["radar"]；["all"] 表示五个源全查。',
            },
            limit: {
                type: 'integer',
                description: `每个来源返回条数，默认 ${config.maxResults}，上限 ${config.maxResults}。`,
            },
            kind: {
                type: 'string',
                enum: ['freebie', 'deal', 'opensource', 'news', 'info'],
                description: '仅福利库：形态筛选。',
            },
            category: {
                type: 'string',
                description: '仅福利库：分类筛选，例如 pan、course、ai、software、game、vps、opensource、edu、design、dev。',
            },
            obtain: {
                type: 'string',
                enum: ['free', 'conditional', 'lottery', 'trial', 'promo', 'paid'],
                description: '仅福利库：获取方式筛选。',
            },
            days: {
                type: 'integer',
                description: '仅福利库：最近多少天。',
            },
            minScore: {
                type: 'integer',
                description: '仅福利库：质量分下限，0 到 100。',
            },
            sort: {
                type: 'string',
                enum: ['score', 'newest', 'oldest', 'expiring', 'price_asc'],
                description: '仅福利库：排序方式，默认有关键词按 score，无关键词按 newest。',
            },
        },
        output: {
            schema: searchSchema,
            render: (_args, value) => [{ type: 'text', text: renderSearch(value) }],
        },
        async execute(args, exec) {
            const query = args.query.trim();
            if (!query)
                throw new Error('query 不能为空');
            if (args.days !== undefined && args.days < 1)
                throw new Error('days 必须大于 0');
            if (args.minScore !== undefined && (args.minScore < 0 || args.minScore > 100)) {
                throw new Error('minScore 必须在 0 到 100 之间');
            }
            const limit = Math.min(Math.max(args.limit ?? config.maxResults, 1), config.maxResults);
            return searchAll({
                query,
                limit,
                sources: parseSources(args.sources),
                kind: args.kind,
                category: args.category,
                obtain: args.obtain,
                days: args.days,
                minScore: args.minScore,
                sort: args.sort,
                timeoutMs: config.timeoutMs,
                instance,
                localService: config.localService,
                signal: exec.signal,
            });
        },
    })));
    ctx.effect(() => ctx.tools.register(defineTool({
        name: 'resource_radar_item',
        description: '取资源雷达福利库的单条详情，按数字 id 查询。搜索结果里的 id 可以直接传进来，返回标题、原文链接、摘要、兑换码和截止时间。',
        parameters: {
            id: {
                type: 'string',
                required: true,
                description: '福利库条目的数字 id，例如 "170609"。',
            },
        },
        output: {
            schema: itemSchema,
            render: (_args, value) => [{ type: 'text', text: renderItem(value) }],
        },
        async execute(args, exec) {
            return getRadarItem(args.id.trim(), {
                instance,
                localService: config.localService,
                timeoutMs: config.timeoutMs,
                signal: exec.signal,
            });
        },
    })));
}
