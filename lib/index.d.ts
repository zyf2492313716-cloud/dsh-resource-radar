/**
 * DSH 资源雷达插件。
 *
 * 把福利库、arXiv、PubMed、GitHub、Hacker News 收进两个模型可调用的工具：
 * resource_radar_search 做多源检索，resource_radar_item 取福利库单条详情。
 */
import type { Context } from '@deepseek-ai/cordis';
import Schema from '@deepseek-ai/schemastery';
export declare const name = "resource-radar";
export declare const inject: string[];
export interface Config {
    /** 资源雷达实例地址，只读演示站或自建实例。 */
    instance: string;
    /** 装了 resource-radar 技能时的本地聚合服务地址，留空则始终直连实例。 */
    localService: string;
    /** 单个上游请求的超时，毫秒。 */
    timeoutMs: number;
    /** 每个来源最多返回多少条。 */
    maxResults: number;
}
export declare const Config: Schema<Config>;
export declare function apply(ctx: Context, config: Config): void;
