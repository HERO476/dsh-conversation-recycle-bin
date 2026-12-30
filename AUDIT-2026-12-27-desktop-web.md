# AUDIT 2026-12-27 — 桌面端 / 网页端（双方均为 0.4.0-rc.1）

> 快照：2026-12-27。取证基线插件 `0.3.39`，修复后为 `0.3.40`。
> 历史 AUDIT 是当时快照，不是当前检查清单。`AUDIT-*.md` 不进发布 tarball。

## 1. 版本基线

| 载体 | 版本 | 依据 |
| --- | --- | --- |
| 官方桌面端（正在运行，pid 19944，端口 7556） | `dsh-desktop-runtime 0.4.0-rc.1` | `resources/app.asar/dsh/package.json`（`check:host-api` 直接读取）；内置 Cordis **4.3.0**；12-26 更新 |
| Windows stable feed | `0.4.0-rc.1` | `download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml`（releaseDate `2026-12-26T16:15:14.778Z`） |
| npm dist-tags | **`next=0.4.0-rc.1`、`latest=0.3.0-rc.5`**、`alpha=0.4.0-alpha.3` | `npm view @deepseek-ai/dsh dist-tags --json` |
| 网页端（隔离安装） | `@deepseek-ai/dsh 0.4.0-rc.1`（npm 666 包，hoisted 布局） | `npm install @deepseek-ai/dsh@0.4.0-rc.1` 到 `test/.tmp/host040`；`DSH_HOME=test/.tmp/home040`，`dsh web --no-open --port 18187`；Node v24.22.3 |
| 插件源码 | `0.3.39`（本地 HEAD `73f7dfd`，无新提交） | 工作区仅 `.trae/`、`r2.log` 两个既有未跟踪项 |
| 插件（修复后） | **`0.3.40`** | `package.json` / `lib/version.js` |

## 2. 0.3.0-rc.5 → 0.4.0-rc.1 差异（npm 树逐文件哈希对比）

同一方式把两份 `@deepseek-ai/dsh` 分别装到 `test/.tmp/host035`（rc.5）与 `host040`（0.4.0-rc.1），对 `node_modules/@deepseek-ai/*` 逐文件 SHA-256 对比（391 包 vs 388 包，395 个包有差异）：

- **大改版**：`cordis` 4.2.1 → **4.3.0**（14 文件）；会话存储引入格式目录（v0→v4 迁移），`dsh-session-persistence-jsonl` 新增 `deletion.d.ts` / `lease.d.ts` / `win32.d.ts`（删除预留 + 内核写锁），`dsh-session-store` 新增 `validateSessionLog`；`dsh-workspace` 新增 `deleteSession(sessionId)`（永久删除并级联子代理/旁路会话，写 `workspace/session-deleted`）；`dsh-api-session-controller` 63 文件改动（`listState.list` 改为经 `ctx.sessionQuery.listSessions`）；`dsh-client-modules`、`dsh-client-ui-conversation/workspace/settings/sidebar/renderer` 等前端大量改版。
- `dsh-base` / `dsh-web-app` 新增 `session-search-sqlite`（`warmup: true`）、`session-environment`、`auxiliary-model` 等行；移除 `workflow-ptc` / `tool-workflow`。
- **插件依赖的契约面仍兼容**：`verify-host-api` 只有 `engines.dsh` 一项失败（见 B1），其余 21 项通过；放宽后 22/22。`webServer` 前缀路由与 `handler(req, res, peer?)`、`connection.admit`、`__ModuleLoader__.load` + `<id>/client.js`、四个 Client Slot、`workspace/session-archived|unarchiving` 事件、projection checkpoint 版本 7 全部保持。
- **0.4 物理格式观察**：zstd 会话日志要求**首帧恰好只含一行 header**（`assertZstdHeaderFrame`），事件另起帧；把整份日志压成单帧会被 Host 当作损坏日志静默过滤（本轮夹具最初因此 `/sessions` 返回 0 行，属夹具问题不是插件缺陷）。插件恢复回收站条目时原样搬移日志文件，不重写日志，故不受影响。
- 0.4 Host 自带 `workspaceRegistry.deleteSession`，但 stock Web/桌面 UI 没有调用方（全树 grep 仅定义与 catalog）；插件仍用自己的可逆移动式删除，实测无冲突。

## 3. 静态门禁

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 语法 + manifest **10/10** |
| `npm test` | 15 文件 / **320 例**（319 pass + 1 按需 SKIP；新增 1 例 engines 回归） |
| `npm run check:host-api`（桌面 app.asar 0.4.0-rc.1） | 修复前 21 PASS / 1 FAIL（engines）；修复后 **22/22 PASS** |
| `check:host-api --snapshot=host-contract.snapshot.json` | 22 断言名一致；快照 `hostVersion` 刷新为 **`0.4.0-rc.1`** 后自校验通过 |
| `verify-host-api --host=<npm 安装根>` / `<…/@deepseek-ai/dsh>` | 均 **22/22 PASS**（`@deepseek-ai/dsh 0.4.0-rc.1`，Cordis 4.3.0） |
| `verify-host-mount --host=<npm rc.1 的 dsh 包目录>` | 修复前 FAIL（`/state` 404，Host 日志 `skipping profile bundle … incompatible`）；修复后 **2/2 PASS**（`v0.3.40 connectionFence=true`） |

## 4. 桌面端取证（0.4.0-rc.1，未重启应用）

- 运行中的 Host 为 `DeepSeek Harness.exe` pid 19944（`dsh-desktop-host`，`DSH_PROFILE=desktop`），监听 `127.0.0.1:7556`。
- **B1 的直接证据**：未认证探测 `GET /conversation-recycle-bin/api/state` → **404**（修复前与未知路由同码；rc.5 基线上该路由存在时为 401）。
- `npm run check:host-api` 直接解析 `resources/app.asar`：`@deepseek-ai/dsh-desktop-runtime 0.4.0-rc.1`、Cordis 4.3.0，修复前 21/22、修复后 22/22。
- **边界**：按用户长期约束「禁止重启 DSH」，未重启桌面应用。桌面端无带 cookie 的 E2E 与窗口 DOM；桌面证据 = app.asar 静态契约 22/22 + 真实端口探测。
- **运行中桌面端已就地生效（未重启应用）**：`plugin_manager list_bundles` 显示 `dsh-conversation-recycle-bin` 0.3.40 `enabled:true` 且无 `incompatible-version` 错误（其余 4 个插件的既有不兼容错误与本插件无关）；调用 `plugin_manager set_bundle { target: 'dsh-conversation-recycle-bin', enabled: true }` 返回 `application:"applied"`、`changed:false`（`hmr.reconcileProfile` 就地重算 profile，未改 profile 文件）；随后 `plugin_manager list_plugins` 出现 `include:conversation-recycle-bin` `enabled:true, fiberPhase:"active"`（总数 316 → 318，同批 `include:turn-recovery` 也恢复 active）；7556 端口 `GET /conversation-recycle-bin/api/state` 由 **404 → 401**（路由已挂载、被认证层挡住，body 为 connection 层的 `unauthorized`），未知路径仍 404、`/` 401。

## 5. 网页端运行态（隔离 0.4.0-rc.1 网页 Host）

### 5.1 修复前

- `verify-host-mount` 激活通过、`/state` **404**；Host 日志原文：
  `dsh: skipping profile bundle "dsh-conversation-recycle-bin": Error: Plugin dsh-conversation-recycle-bin@0.3.39 is incompatible with dsh 0.4.0-rc.1: requirements {"engines.dsh":">=0.2.1-rc.2 <0.4.0-0"} …`
- 夹具 `/sessions` 0 行、preview 无 confirmation（全被字段缺失拖累的 428 / 0 行均为下游表现）。

### 5.2 修复后（engines 放宽为 `>=0.2.1-rc.2 <0.5.0-0`）

- 启动日志：`API registered at /conversation-recycle-bin/api (… home040, mode=soft, memory=on …)`、`archive hook subscribed (archive → recycle bin)`、`dsh web: http://127.0.0.1:18187/?token=…`；无 `did not activate`、无 `session list unavailable`。
- `verify-host-contract --token`：**6/6 PASS**（GET / 200 · 52898 B、boot data 含包名、`/favicon.svg` 200、`/state` 200、state 契约字段 `v0.3.39`（实验时版本；终跑 `0.3.40`）、projection `foreignVersion 0, malformed 0`）。
- `verify-host-mount`：**2/2 PASS**（`v0.3.40`）。

### 5.3 夹具

`test/.tmp/home040` 隔离 home；5 个合成会话（A `回收站软删测试对话`、B `硬删除测试对话`、C `无检查点对话`、D `保持不动对话`、E `合成消息会话`，cwd = `test/.tmp/demo-ws-040`），日志为 0.4 物理格式：`session.v4.jsonl.zstd` 两帧（首帧仅 header 行、第二帧 5 个事件），A/B/D 有 v7 per-session 检查点、C/E 没有；`workspace.json` 为 0.4 schema（workspace 记录需 `createdAt`/`updatedAt`）；`.dsh-memory/data/mdcg` 写入 schema 2 的灵枢库（n1/n2 属 E、n3 protected、n4 属 C 且 `depends_on:['n1']`）。会话列表由 Host 0.4 的 `sessionQuery.listSessions` → `persistence.list` 读出（不再经过插件自扫）。

### 5.4 API 全生命周期（28/28）

| 场景 | 结果 |
| --- | --- |
| `/sessions` + `/state` 诊断 | 5 行；A/B/D 标题来自 v7 检查点；C/E 空标题；`total:5 absent:2 foreignVersion:0 malformed:0 unreadable:0` |
| A 软删 | 200；trash `mode:soft, status:trashed, daysLeft:30, origin:user`；日志留盘；`/sessions` 仍列出且 `archived:true`；恢复 200 后 `archived:false` 且标题正确 |
| B 硬删 → confirm → purge | 200；trash `mode:hard`；trash confirm 200；`DELETE` purge 200；活动目录与检查点均消失；trash 清空 |
| C+E 批删 | preview `phrase:'2'`、`bytes 400/399`；错句 400 `E_CONFIRM_PHRASE`；正确句 200、2 条 results；逐条恢复 200；C+E 回到列表 |
| 审计 | 8 条，`malformed:0`；action 覆盖 `delete/restore/purge`（soft/hard） |
| D 未动 | 日志与检查点在位，仍列出 |

### 5.5 运行中会话（0.4 写租约下）

- Web 启动创建的空白会话 `session-6bda6714-…` 在 `/sessions` 为 `live:true`，preview soft `live:true, events:3, sizeBytes:361, warnings:['This is an empty conversation.']`。
- 软删 200（18ms）→ 回收站 → 恢复 200；硬删 200（27ms）→ 目录移走 → confirm + purge 200；宿主与插件日志均无异常。

### 5.6 真实灵枢记忆库级联（13/13）

- `/state` 灵枢适配器 `available:true`；preview E `memory.total=2, protected=1`。
- 带记忆硬删 E：200，`memory:2`；live `_index.json` 仅剩 `n3,n4`，`n4.depends_on=[]`；`contextual/n1.md`、`n2.md` 移出，`n3.md` 保留。
- 恢复 E：200；`n1,n2,n3,n4` 与内容文件、`n4.depends_on=['n1']` 完整还原。

### 5.7 DOM 级（headless Edge 159.0.4402.78 + CDP，三轮）

1. 侧栏渲染 5 行（含启动时的空白新会话），A/D 标题正确。
2. 真实指针悬停 A 行 → 行内出现 `会话“回收站软删测试对话”的操作` → 菜单包含 Host 自带项与插件 `删除对话…` → 点击打开 `role="dialog"`：`删除这个对话？` / `「回收站软删测试对话」将从会话列表中移除。` / `— 条日志记录 · 412 B` / `移入回收站（推荐）` / `彻底删除` / `同时删除该对话的关联记忆` / `记忆存储不可用：未检测到与对话关联的记忆存储。` / `刷新 取消 删除`；`取消` 正常关闭。
3. **头部入口**：打开 D 会话后 header 出现 `aria-label="删除对话"` 可见按钮。
4. **设置页**：账号菜单 → 设置 → `对话删除`：`回收站、批量删除与审计留痕。`、归档自动入站开关与生效时间、记忆适配器（`灵枢认知图 (md_cg) 可用` / `无记忆存储 不可用`）、`本分钟已删除 0/20`、`单次上限 20`、`回收站为空。`，布局正常。
5. **自动归档钩子**：`POST /archive-auto/ack {decision:'on'}` → `/state.autoArchive` `effective:on`；DOM 悬停 D → 点原生 `归档会话` → `/trash` 出现 `{mode:'soft', origin:'auto-archive', hold:'auto-archive', daysLeft:null}`；`/sessions` D `archived:true`；恢复后 `archived:false`。
6. 控制台：三个轮次均无错误/异常（含插件与宿主前端）。

### 5.8 排查后判定「不是缺陷」的现象

- 首轮 `/sessions` 0 行、preview 无 confirmation：夹具日志写成单 zstd 帧，0.4.0 的 `assertZstdHeaderFrame` 判定损坏后把会话从列表过滤；改为两帧后 5 行。与插件无关。
- 首轮 workspace 域 `stored record 'ws-040' in table 'workspaces' does not match its schema`：0.4 的 workspace 记录新增 `createdAt`/`updatedAt` 必填；夹具补齐后正常。
- A 软删后仍出现在 `/sessions` 且 `archived:true`：这是插件软删的既有设计（日志留盘 + 归档，侧栏默认隐藏归档）；不是回归。

## 6. 本轮发现

- **B1（阻断，桌面端 + 网页端）**：`package.json#engines.dsh` 上界仍为 `<0.4.0-0`，0.4.0-rc.1 的 Host 直接**跳过加载插件 bundle**（`skipping profile bundle "dsh-conversation-recycle-bin" … incompatible`）。表现：桌面端 7556 端口 `/conversation-recycle-bin/api/state` 404；隔离网页端激活日志正常但 `/state` 404、`/sessions` 0 行、全部删除入口消失。修复：`>=0.2.1-rc.2 <0.5.0-0`。
- **B2（低，验收工具）**：`verify-host-api` 的 `REGRESSION_TESTED_HOST_LINES` 仍为 `['0.2','0.3']`，在 0.4.0-rc.1 上错误打印 WARN；加入 `'0.4'`，并新增 1 例回归测试。
- **元数据**：`host-contract.snapshot.json#hostVersion` 由 `0.3.0-rc.5` 刷新为 `0.4.0-rc.1`（22 断言名不变）；README 的 engines 说明、用例数（319 → 320）、已知限制第 1/17 条同步。
- 插件运行时代码在 0.4.0-rc.1 上**无其他缺陷**：Host 契约 22/22、真实挂载 2/2、运行态 6/6、API 28/28、记忆级联 13/13、DOM 三处入口与设置/归档全通过。

## 7. 修复记录（0.3.40，2026-12-27）

- `package.json`：`engines.dsh` `>=0.2.1-rc.2 <0.4.0-0` → `>=0.2.1-rc.2 <0.5.0-0`；版本 `0.3.39 → 0.3.40`。
- `lib/version.js`：`0.3.40`。
- `scripts/verify-host-api.mjs`：`REGRESSION_TESTED_HOST_LINES` 加入 `'0.4'`；注释同步为 0.2.x–0.4.x。
- `host-contract.snapshot.json`：`--write-snapshot` 在 0.4.0-rc.1 桌面宿主上重写（`hostVersion: 0.4.0-rc.1`，22 条断言名不变）；`--snapshot` 自校验通过。
- `test/host-probe.test.mjs`：新增 `probe: engines.dsh admits the 0.4 line and still stops before 0.5`（断言 `0.4` 在测试线内、上界 `<0.5.0-0`、旧 `<0.4.0-0` 不再存在）。
- `README.md`：运行要求引擎范围、状态版本、用例数 320、已知限制第 1/17 条。
- `CHANGELOG.md`、`AUDIT-INDEX.md`、本文件：0.4.0-rc.1 基线与 B1/B2 登记。
- 桌面端生效（未重启应用）：`plugin_manager set_bundle(enabled:true)` 触发 HMR `reconcileProfile`，运行中的桌面 Host 加载 0.3.40（`list_plugins` `include:conversation-recycle-bin` active；7556 `/state` 404 → 401）。
- 未执行 `git commit` / `git push`（本轮未要求）。

## 8. 本轮未验证

- **桌面端带 cookie 的 E2E / 窗口 DOM**：未重启桌面应用；运行中的桌面 Host 已通过 `plugin_manager set_bundle(enabled:true)` 的 HMR reconcile 就地加载 0.3.40（`list_plugins` `include:conversation-recycle-bin` active；7556 `/state` 404→401），但桌面壳 launch URL / authority cookie 不对外，未做带 cookie 的桌面端功能 E2E 与窗口 DOM；桌面窗口的客户端入口是否即时刷新未单独验证。
- **0.5.x 线**：`engines.dsh` 上界之外，未验证。
- 真实壁纸/玻璃主题像素级截图、双 Host 共享 `DSH_HOME` 并发写、低磁盘/杀软占用下的 purge 事务恢复：继承上一轮未验证。
