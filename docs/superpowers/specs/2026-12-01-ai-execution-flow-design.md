# AI 执行流：可判读回执与上下文预算（设计）

日期：2026-12-01
状态：已确认（测试账本不做）

## 1. 问题

日常「做测试 + 查日志」时，AI 平均要比必要多走 2–3 倍步骤。复盘后真正的瓶颈不是模型推理能力，而是**外部动作的回执缺少两个可判读物**：

1. **发了什么**：`api.run` 曾因 body 无 contentType 静默发空包，回执里看不到真实载荷，AI 只能把网关返回的 `999999` 误判为「网关拒绝」，绕三轮。
2. **发到哪一层**：传输层失败与业务层失败走同一个返回通道，无法区分「没发出去」和「发了被拒」。

同时存在两个上下文爆炸源：

| 项 | 现值 | 后果 |
|---|---|---|
| `remote_exec.maxOutputChars` | 40000 字符（约 1 万 token） | 一次 grep 日志即可吃满上下文 |
| `history.list` 默认条数 | 20 条 | 单次约 4 KB |

`history.list` 已经做过摘要化（不含响应预览），`remote_services` 已带 `writable`，database 的错误分类与 errno 定向 `next` 已完成——这些不再重复设计。

## 2. 设计原则

1. **每次外部动作要么发出可核验的请求，要么明确拒绝**，不存在静默降级发送（fail-closed）。
2. **回执有硬上限**：超限只能「截断 + 指针」，禁止原样透传。
3. **大对象落盘，上下文只留引用**（`resultPath` / `runId`）。
4. **默认摘要，展开要显式参数**（progressive disclosure）。
5. **不新增抽象层**：不建统一契约文件、不做测试账本、不做追踪平台。

## 3. 回执（Receipt）

沿用三插件各自的 `attempt` 构造器，不改形状、不加根契约。回执存在的意义只有一条：让「发没发、发到哪层」可判定。

`sent × layer` 五组合法语义：

| sent | layer | 含义 | 下一步 |
|---|---|---|---|
| false | validate | 参数/目标非法 | 改参数，别重试 |
| false | prepare | 通过了校验但组装失败 | 按错误修载荷 |
| false | transport | 连接没建立 | 先排除连接问题 |
| true | transport | 已写入连接但没回包 | 可能已生效，先核验 |
| true | upstream | 拿到了对方响应（含错误码） | 看响应，别怀疑发送 |

本轮的落实范围：remote-exec 与 api-workbench 已有；database 的 `attempt.ts` 目前零消费方，本轮接到失败信封上。

## 4. 上下文预算

| 场景 | 上限 |
|---|---|
| 单次命令回执输出 | 4000 字符（可配） |
| 单次历史列表 | 10 条 |
| 单次日志查询 | 计数 + ≤5 条样本 |
| `api.run` 成功回执响应头 | 白名单 ≤8 个，单值 ≤200 字符 |

## 5. 流程模拟

### 场景 A：验证一条 Kafka 报文能否落库

| 步 | 调用 | 回执内容 | 约字节 |
|---|---|---|---|
| 1 | `remote_services({query:'npl'})` | id / status / writable / control.mode | 180 |
| 2 | `remote_exec({service,command,purpose})` | ok / sent / layer / exitCode / output（≤4000 字符） | ≤4100 |
| 3 | `remote_log({service,path,grep:'<业务键>'})` | matches / samples(≤5) / scanned | ≤800 |
| 4 | `database_execute_sql({sql})` | columns / rows / elapsedMs | 200 |
| 5 | `history.list({limit:3})` | 摘要行（含 sent/layer/digest） | ≤600 |

改前同任务约 10 步、30 KB+；改后 5 步、≤6 KB。

### 场景 B：线上告警查日志

1. `remote_log({service, path, level:'ERROR'})` → 计数 + 2 条样本。
2. 样本里出现 traceId → `remote_log({service, path, traceId})` → 链路行。
3. 需要对照「当时发了什么」→ `history.get({runId})`，响应全文在 `resultPath`。

`remote_log` 的聚合在**远端**执行（grep -c / grep 后 tail），不把整份日志拉回本地再截断。

## 6. 不做的部分

| 项 | 原因 |
|---|---|
| 测试账本（case ledger） | P0+P1 已能让流程顺下来；只在「一天内多次测试横向对比」时才值得，属过度设计 |
| `remote_services.reachable` | 需要从每个终端主动探测目标网络，成本与误报都高；`writable` 已解决「能不能下命令」这个真实决策点 |
| 三插件逐字重复的契约文件 | 已验证其中两份是死代码 |
| 统一追踪平台 / UI | 本问题不需要 |

## 7. 验收

可执行断言（新增/修改的测试必须覆盖）：

1. `remote_exec` 默认输出上限为 4000，超限回 `truncated:true` 与 `omittedChars>0`。
2. `remote_log` 命中数超过样本数时，回执总字节 ≤2 KB，且给出 `matches`。
3. `history.list` 默认返回 ≤10 条，且不含响应预览。
4. `api.run` 成功回执只回白名单响应头，`set-cookie` 等不进回执。
5. database 失败信封带 `attempt`：`errno=1054` → `sent:true, layer:'upstream'`；连接中断 → `sent:false, layer:'transport'`。
6. `guessTableFromSql` 对 CTE 不返回 CTE 名。

## 8. 风险

- `maxOutputChars` 默认值下降会让依赖大输出的老用法开始看到 `truncated:true`；可通过配置调回，且回执给出 `omittedChars` 与收窄建议。
- `remote_log` 会在远端执行 grep，属于命令执行，必须复用既有审批与策略通道，不能自建旁路。
