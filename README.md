# dsh-resource-radar

DeepSeek Harness 的资源检索插件。给模型两个工具，一个做多源检索，一个取福利库单条详情。数据源包括资源雷达福利库、arXiv、PubMed、GitHub、Hacker News。

插件本身零配置可用。装了 [resource-radar](https://github.com/zyf2492313716-cloud/resource-radar) 技能时，福利库查询会优先走本机 `127.0.0.1:8791` 的聚合索引，避开演示站限流；没装就直连实例。

## 安装

要求 DSH 0.2.2-rc.1 及以上，Node 22.15 及以上。

```bash
dsh plugin --profile web add github:zyf2492313716-cloud/dsh-resource-radar
```

本地开发时可以直接装目录：

```bash
dsh plugin --profile web add file:/path/to/dsh-resource-radar
```

装完重启 DSH，工具列表里会出现 `resource_radar_search` 和 `resource_radar_item`。

## 配置

默认值写在插件的 `Config` 里，也可以在 profile 的 `cordis.patch.yml` 里按 loader id 覆盖：

```yaml
- id: resource-radar
  config:
    instance: https://radar.zichuanlan.top
    localService: http://127.0.0.1:8791
    timeoutMs: 15000
    maxResults: 8
```

- `instance` 资源雷达实例地址，可以换成自建实例
- `localService` 本地聚合服务地址，留空表示不启用
- `timeoutMs` 单个上游请求超时，1000 到 60000
- `maxResults` 每个来源最多返回条数，1 到 30

环境变量 `RESOURCE_RADAR_INSTANCE` 可以临时覆盖实例地址。GitHub 搜索有匿名限流，配了 `GITHUB_TOKEN` 或 `RESOURCE_RADAR_GITHUB_TOKEN` 会带上认证。

## 工具

### resource_radar_search

```
query      必填，检索关键词
sources    可选，radar、arxiv、pubmed、github、hn、all，默认 ["radar"]
limit      可选，每个来源条数，默认 8
kind       可选，福利库形态：freebie、deal、opensource、news、info
category   可选，福利库分类：pan、course、ai、software、game、vps 等
obtain     可选，获取方式：free、conditional、lottery、trial、promo、paid
days       可选，福利库最近多少天
minScore   可选，福利库质量分下限
sort       可选，福利库排序：score、newest、oldest、expiring、price_asc
```

跨领域找资料时把 `sources` 设成 `["all"]`。返回按来源分组，每组带 `count`、`error` 和 `items`，单条包含原始链接、作者、发布时间、分类、获取方式、质量分和附加信息。

### resource_radar_item

按数字 id 取福利库详情。搜索结果里的 id 直接传进来即可，返回摘要、兑换码、截止时间。

```
id  必填，数字字符串，例如 "170609"
```

## 数据源说明

- 福利库：默认演示实例只读、匿名限流。装了本地技能时优先查本地 SQLite 索引，查不到再向上游补。
- arXiv：Atom 接口，按相关度取前几条。
- PubMed：走 Europe PMC 的 JSON 接口，带摘要、DOI、PMID 和开放获取标记。
- GitHub：仓库搜索按 star 排序，匿名每小时 10 次，建议配 token。
- Hacker News：Algolia 搜索，取 story。

实时源不做二次核验，引用时以链接为准。网盘资源可能涉及版权，只做检索和引用。

## 开发

```bash
npm install
npm run build
npm test
npm run smoke
npm pack
```

- `npm test` 编译后跑 Node 原生测试，覆盖五个适配器、错误隔离、参数校验、渲染和插件注册
- `npm run smoke` 打真实上游，需要联网；装了本地技能会顺带验证本地优先链路
- `npm pack` 生成可安装的 tarball，`prepack` 会自动编译

源码在 `src/`，构建产物在 `lib/`，`lib` 不进 git。

## 兼容性

目标版本 DSH 0.2.2-rc.1。插件是纯 ESM，运行时依赖 `fast-xml-parser` 和 `@deepseek-ai/schemastery`，peer 依赖 `@deepseek-ai/cordis` 与 `@deepseek-ai/dsh-tools`。

## 许可

MIT
