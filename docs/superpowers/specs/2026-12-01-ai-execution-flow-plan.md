# AI 执行流优化：实施计划

设计文档：`docs/superpowers/specs/2026-12-01-ai-execution-flow-design.md`

执行顺序：P0 → P1，每项改完立即跑该插件测试。

## P0（止住上下文爆炸与误导）

### P0-1 remote_exec 输出预算

- `dsh-remote-exec/src/index.ts`：`maxOutputChars` 默认 40_000 → 4_000
- `dsh-remote-exec/src/service.ts`：`OUTPUT_CAP` 40_000 → 4_000；截断处记录 `omittedChars`
- `dsh-remote-exec/src/adapter.ts`：`ExecOutcome` 增加可选 `omittedChars`
- `dsh-remote-exec/src/tools.ts`：`toExecResult` 回传 `omittedChars`，截断时 instruction 提示在远端收窄
- 测试：`test/config.test.mjs` 默认值断言；`test/exec-result.test.mjs` 新增截断用例

验证：`cd dsh-remote-exec && npm test`

### P0-2 history.list 默认 10 条

- `dsh-api-workbench/src/tools.ts`：`history.list` 默认 limit 20 → 10，描述写明「默认 10 条摘要」

验证：`cd dsh-api-workbench && npm test`

### P0-3 api.run 成功回执响应头白名单

- `dsh-api-workbench/src/runner.ts`：新增 `briefResponseHeaders()`，只保留 `content-type`/`content-length`/`location`/`x-trace-id`/`x-request-id`/`traceparent`，单值 ≤200 字符，最多 8 个；`runRequest` 成功回执改用该函数（落盘仍保留全量脱敏头）
- 测试：`test/runner.test.mjs` 新增用例

验证：`cd dsh-api-workbench && npm test`

## P1（砍掉绕路）

### P1-4 remote_log 远端聚合查询

- `dsh-remote-exec/src/log-query.ts`（新）：构造安全的远端聚合命令 + 解析样本
- `dsh-remote-exec/src/tools.ts`：注册 `remote_log`，复用既有 `command()` 通道（审批/策略/租约不变）
- 参数：`service`、`path`、`grep`、`level`、`tail`（扫描行数，默认 5000）、`maxSamples`（默认 5）
- 回执：`matches` / `samples` / `scanned` / `truncated` / `runId`
- 单引号转义，拒绝含换行与 NUL 的输入
- 测试：`test/log-query.test.mjs`

验证：`cd dsh-remote-exec && npm test`

### P1-5 database 失败信封接 attempt

- `dsh-database/src/host/ai-tool-contract.ts`：新增 `attemptForFailure()`，`failureRecord` 支持可选 `attempt`，`aiToolFailure` 在拿到 `sql` 时带上
- 判定优先级：错误码 → `sent:true/upstream`；`phase==='check'` → `false/prepare`；`effect==='unknown'` → `true/transport`；连接类 → `false/transport`；其余 → `true/transport`
- 测试：`test/ai-tool-contract.test.mjs` 新增 5 条映射用例

验证：`cd dsh-database && npm test`

### P1-6 guessTableFromSql 跳过 CTE 名

- `dsh-database/src/host/sql-error-taxonomy.ts`：收集全部 `FROM/INTO/UPDATE` 目标，剔除 `WITH name AS (` 定义的名字后取第一个
- 测试：`test/ai-tool-contract.test.mjs` 或 `test/error-code-classification.test.mjs` 新增 CTE 用例

验证：`cd dsh-database && npm test`

## 全量验收

```
cd dsh-remote-exec && npm test
cd dsh-api-workbench && npm test
cd dsh-database && npm test
```

## 执行结果（2026-12-01）

| 项 | 结果 |
|---|---|
| P0-1 remote_exec 预算 | 默认 40000→4000；超限回 `omittedChars` + 收窄建议；交互式 read 与命令输出解耦（40k） |
| P0-2 history.list | 默认 10 条摘要 |
| P0-3 api.run 响应头 | 白名单 ≤8 个、单值 ≤200 字符；敏感头不进回执，全量仍落 history |
| P1-4 remote_log | 远端聚合（计数 + ≤5 样本 + 游标式扫描行数），复用 remote_exec 审批通道 |
| P1-5 database attempt | 失败信封带 sent/layer/digest，5 条映射用例覆盖 |
| P1-6 CTE | `guessTableFromSql` 跳过 CTE 名 |

| 插件 | 测试 | 类型检查 | 构建 |
|---|---|---|---|
| dsh-remote-exec | 1182 项，1177 通过 / 0 失败 / 5 跳过 | 通过 | conformance + check-package 通过 |
| dsh-api-workbench | 166 通过 / 0 失败 | 通过 | check-build 通过 |
| dsh-database | 1966 通过 / 0 失败 | 通过 | 构建通过 |

未做：打包装机验证（需要 `pnpm pack` 并装进本地 profile，非沙箱操作）。

## 独立复检修复（同日第二轮）

| 阻断 | 修法 | 守护测试 |
|---|---|---|
| `remote_log` 命令带 `exit 0`，会关掉共享交互 shell | 改成 `if/else`，不加 `exit` | 断言命令中不含 `exit` |
| 只读查询的 errno/sqlState 在 worker 回执与宿主还原两处被丢弃 | worker 回执补 `errno/sqlState/vendorCode`，connection-service 还原时挂回错误对象，connection-api 透传 | 「宿主真实错误形状」用例 + 源码断言两处都保留 |
| `normalizeFailureRecord` 不生成 attempt，多语句部分失败与 SCHEMA_REQUIRED 走这条路径 | 复用 `attemptForFailure`；`SCHEMA_REQUIRED` 等派发前 code 归为 `validate` | 部分失败 → `true/transport`；SCHEMA_REQUIRED → `false/validate` |

弱守护补强：默认输出预算（不传配置时 10k 输出必须被截到 4000）、`history.list` 默认 10 条、响应头单值 200 字符上限——三条都改为「改动即变红」。

第二轮验证：remote-exec 1184 项（1179 通过 / 0 失败 / 5 跳过）、api-workbench 168 通过、database 1970 通过；三插件 typecheck 均通过。

## 第三轮：写库风险阻断（装机前）

判定顺序改为「先连接类、再结果未知、最后才是驱动错误码」：

| 场景 | 真实错误形状 | 结果 |
|---|---|---|
| OceanBase-Oracle 写操作结果未知 | `effect:'unknown'` + `databaseCode:'63100'` | `sent:true / transport`（可能已生效，先核验，禁止重复提交） |
| 连接异常 | `sqlState:'08006'`（分类为 `disconnected`） | `sent:false / transport` |

`remote_log` 样本改为按 UTF-8 字节裁剪：单条 ≤200 字节、合计 ≤1000 字节，且不切断多字节字符。5 条 300 个中文字符的最坏回执从 5529 字节降到 2 KB 预算内。

变异证据（改坏后测试确实变红，已还原）：

| 变异 | 结果 |
|---|---|
| 把 `hasDriverCode` 放回第一分支 | 「结果未知」「08006」两条用例同时失败 |
| `MAX_SAMPLE_BYTES` 从 200 改成 900 | 「5 条中文样本控制在 2 KB」用例失败 |

第三轮验证：remote-exec 1185 项（1180 通过 / 0 失败 / 5 跳过）、database 1972 通过；两插件 typecheck 通过。

### C 收口：回执只回约定字段 + 2048 字节硬截断

`remote_log` 原来把执行结果全量展开，`operation` 一项就占 700–900 字节（实测长 serviceId + 长 path 回执 2317 字节）。现在：

1. 只回 `serviceId/ok/sent/layer/runId/code/error/matches/samples/scanLines/samplesTruncated/instruction`，不展开 `operation`；
2. 出口 `fitLogReceipt` 做 2048 字节兜底：先丢尾部样本，再裁 `instruction`。

变异证据：把出口改回 `...rest` 展开 → 真实工具入口用例失败，`receipt 2317`。

第四轮验证：remote-exec 1186 项（1181 通过 / 0 失败 / 5 跳过），typecheck 通过。

### C 再次收口：截断语义与最终兜底

1. `fitLogReceipt` 每丢一条样本就置 `samplesTruncated = true`，并把提示重写为「预算所限，只展示前 N 条」，N 取实际条数；原有 truncated 文案也统一改成实际条数。
2. 兜底顺序：丢样本 → 重写提示 → 夹 `serviceId`（≤200 字节）→ 夹 `error`（≤300 字节）→ 清空提示。
3. 上限条件选择「硬夹标识」而不是「文档约定 serviceId/error ≤850 字节」：异常长的标识通常是调用方拼接错误，此时回执仍必须返回并守住预算；夹到 200/300 字节后前缀仍可辨认，也不依赖调用方遵守文档。

截断用例（serviceId 900）：断言 ≤2048、`samplesTruncated === true`、提示中的 N 等于实际样本数。serviceId 2000 用例断言整份回执 ≤2048 且 serviceId ≤200 字节。

变异证据：

| 变异 | 结果 |
|---|---|
| 禁用 `fitLogReceipt`（回执不兜底） | 「超出预算」用例失败 |
| 只裁 instruction、不丢样本 | 「samplesTruncated」用例失败：`false !== true` |

第五轮验证：remote-exec 1188 项（1183 通过 / 0 失败 / 5 跳过），typecheck 通过。首轮跑出一次平台登录超时的既有偶发失败，重跑通过，与本轮改动无关。

