/** 各数据源的取数与归一化。所有函数都返回统一结构，网络错误交给上层分组展示。 */
export declare const SOURCE_KEYS: readonly ["radar", "arxiv", "pubmed", "github", "hn"];
export type SourceKey = (typeof SOURCE_KEYS)[number];
export declare const SOURCE_LABELS: Record<SourceKey, string>;
export type ExtraValue = string | number | boolean | null | string[];
export interface ResourceItem {
    source: SourceKey;
    id: string;
    title: string;
    url: string;
    summary: string;
    author: string;
    published: string;
    kind: string;
    category: string;
    obtain: string;
    score: number;
    tags: string[];
    extra: Record<string, ExtraValue>;
}
export interface SourceGroup {
    source: SourceKey;
    label: string;
    count: number;
    error: string;
    items: ResourceItem[];
}
export interface SearchResult {
    query: string;
    sources: SourceKey[];
    total: number;
    elapsedMs: number;
    groups: SourceGroup[];
}
export interface SearchOptions {
    query: string;
    limit: number;
    kind?: string;
    category?: string;
    obtain?: string;
    days?: number;
    minScore?: number;
    sort?: string;
    timeoutMs: number;
    instance: string;
    /** 装了 resource-radar 技能时，本地聚合服务地址；空字符串表示不用。 */
    localService?: string;
    signal?: AbortSignal;
}
export declare function clearCache(): void;
export declare function searchRadar(opts: SearchOptions): Promise<ResourceItem[]>;
export declare function getRadarItem(id: string, opts: {
    instance: string;
    localService?: string;
    timeoutMs: number;
    signal?: AbortSignal;
}): Promise<ResourceItem>;
export declare function searchArxiv(opts: SearchOptions): Promise<ResourceItem[]>;
export declare function searchPubmed(opts: SearchOptions): Promise<ResourceItem[]>;
export declare function searchGithub(opts: SearchOptions): Promise<ResourceItem[]>;
export declare function searchHn(opts: SearchOptions): Promise<ResourceItem[]>;
export declare function parseSources(input: readonly string[] | undefined): SourceKey[];
export declare function searchAll(opts: SearchOptions & {
    sources: SourceKey[];
}): Promise<SearchResult>;
