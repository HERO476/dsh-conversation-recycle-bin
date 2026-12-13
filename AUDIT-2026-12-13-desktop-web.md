# AUDIT 2026-12-13 — 桌面端 / 网页端（双方均为 0.3.0-rc.1）

> 快照：2026-12-13。取证时插件为 `0.3.33`；同日 `0.3.34` 修复 B1–B5（见第 8 节）。
> 历史 AUDIT 是当时快照，不是当前检查清单。

## 1. 版本基线（本轮重新确认）

| 载体 | 版本 | 依据 | 备注 |
| --- | --- | --- | --- |
| 官方桌面端（DeepSeek Harness） | `@deepseek-ai/dsh-desktop 0.3.0-rc.1`，内置 `@deepseek-ai/dsh-desktop-runtime 0.3.0-rc.1` | `resources/app.asar/package.json`、`resources/app.asar/dsh/package.json` | `dshBuildCommit 644b8bf…`；Host 端口 `127.0.0.1:12264` |
| 官方 stable feed | `0.3.0-rc.1`（`releaseDate: 2026-12-12T11:11:47Z`） | `download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml` | 桌面端 auto-update 目标 |
| npm dist-tags | `latest=0.2.2-rc.5`、**`next=0.3.0-rc.1`**、`alpha=0.3.0-alpha.1` | `npm view @deepseek-ai/dsh dist-tags` | 网页端「最新版」取 `next`：与桌面端同一 runtime |
| 网页端最新 | `0.3.0-rc.1` | `npm i @deepseek-ai/dsh@0.3.0-rc.1 dsh-web-app@0.3.0-rc.1` 到 `test/.tmp/host030`，隔离 `DSH_HOME` 启动 `--port 18183` | 664 包，Node `^24.22.3` 满足（本机 v24.22.3） |
| 本机旧网页载体 | `profiles/node_modules/@deepseek-ai/dsh 0.2.2-alpha.2` | 该 profile 的 `dependencies` 为空 | 本轮不以其为基线 |

结论：桌面端与网页端的「最新版」本轮是**同一个 0.3.0-rc.1**。这比 12-02 那轮（stable 仍 rc.5、alpha 在前）好判断，但 0.2.2-rc.5 仍是 npm `latest`，两个 tag 分裂的状态未变。

## 2. 静态门禁

| 命令 | 结果（修复前） | 结果（`0.3.34` 后） |
| --- | --- | --- |
| `npm run check` | 30 文件语法 + manifest `9/9` | 同左 |
| `npm test` | 12 文件 / 301 例 | **14 文件 / 311 例** |
| `npm run check:host-api`（0.3.0-rc.1） | **19 PASS / 2 FAIL**（B1、B2） | **21/21 PASS** |
| `verify-host-api --snapshot=…` | 快照 `hostVersion` 仍是 `0.2.2-rc.5`（B4） | 快照 `0.3.0-rc.1`，自校验 21 条通过 |

## 3. 运行态取证

### 3.1 桌面端（已挂载，未带凭据）

`127.0.0.1:12264` 上：

```text
/conversation-recycle-bin/api/state   401
/conversation-recycle-bin/api/nope    401
/definitely-not-a-route-xyz           404
```

未知路径 404、插件前缀下任意路径 401 ⇒ 前缀由 Host 注册并被认证层挡住（不是「路径不存在」）。插件在 `profiles/desktop` 仍以 junction 挂载（`node_modules/dsh-conversation-recycle-bin` → 工作区）。

桌面端**未**做带 cookie 的 E2E：Electron 壳在自己的进程内用 launch URL 换 authority 绑定 cookie，不对外泄漏 token；本轮 CUA 驱动桌面窗口在 120 s 内未返回结果（`cua.getApp` 超时），因此没有截图或 DOM 证据。

### 3.2 网页端 0.3.0-rc.1（隔离 Host，全生命周期）

隔离 `DSH_HOME=test/.tmp/home030`，`dsh plugin --profile web add link:<repo>` 安装，`dsh web --no-open --port 18183` 启动。启动日志：

```text
[conversation-recycle-bin] API registered at /conversation-recycle-bin/api (mode=soft, memory=on, …)
[conversation-recycle-bin] archive hook subscribed (archive → recycle bin)
```

`verify-host-contract --token` → 6/6 PASS（`GET /` 200 / 49853 B、boot data 含包名、`/favicon.svg` 200、`/state` 200 v0.3.33、state 契约字段、projection checkpoint foreignVersion 0）。

生命周期（全部 200）：

| 步骤 | 结果 |
| --- | --- |
| `POST /preview {mode:'soft'}` | 200，`confirmation.token` + `expiresAt` |
| `POST /delete {mode:'soft', confirmToken}` | 200，`trashId=mxlcf6cz-1gix8sess` |
| `GET /trash` | 200，条目含 `canRestore/canPurge`、`daysLeft=30` |
| `POST /trash/restore` | 200，`memoryLeftOnDisk=false` |
| `GET /sessions` | 200，被恢复会话重新出现 |
| `POST /preview {mode:'hard'}` → `POST /delete` | 200，`trashId=mxlcfvri-2fab3sess` |
| `POST /trash/confirm` → `POST /trash/purge`（需 `confirmPhrase:"DELETE"`） | 200 |
| `GET /audit` | 200，`delete / restore / delete` 三条，`malformed:0` |

磁盘状态：purge 后会话目录消失、`delete-conversation/trash` 为空、`audit.jsonl` 保留。

**0.3.0 数据面实测**：

- `readSessionLogCwd` 能解 v4 `.jsonl.zstd` 首行并取到 `cwd`（`C:\Users\34332\.dsh`）。
- `/sessions` 从 `storages/session_projcache/sessions/<id>.json`（`version: 7`、`record.rows.title.val`）解出中文标题「申请收录dsh指令记忆插件」，与 Host 写入的 checkpoint 结构一致。
- `blank` 判定来自 Host 的 `sessionListMetadata`，与 checkpoint 一致。

**客户端半体**：页面 HTML 里的组合 bundle `plugins/??…,dsh-conversation-recycle-bin/client.js…` 返回 **200 / 3835899 B**，含 `__ModuleLoader__`、`sidebar.workspaces.session.menu.item`、`conversation.session.header.actions`、`action.menuDelete`、`删除对话`。

### 3.3 网页端 DOM 级取证（headless Edge 159 + CDP）

服务端 bundle 200 只证明"Host 愿意发"，不证明"插件真的挂在界面上"。用系统自带 Edge（`--headless=new --remote-debugging-port=9333`）开同一隔离 Host，经 CDP 直接驱动页面：

1. 首启引导（"继续"）→ 侧边栏展开 → 工作区节点默认折叠，点击 `[role="treeitem"][aria-expanded="false"]` 展开后才出现会话行（`data-row-key="session:…"`）。
2. 会话行的操作按钮**只在真实指针悬停后出现**（`Input.dispatchMouseEvent` 的 `mouseMoved` 有效，脚本里合成的 `mouseover` 派发无效）：悬停后行内出现 `会话"未命名"的操作` / `归档会话` / `置顶会话`。
3. 点开 `会话"…"的操作` 菜单，菜单项为：`置顶会话`、`重命名`、`标为未读`、`分叉会话`、`复制 Session ID`、`在应用中打开`、**`删除对话…`**（`role="menuitem"`，正是本插件注入的 `sidebar.workspaces.session.menu.item`）。
4. 点 `删除对话…` 打开插件面板，面板文本：`删除这个对话？` / `「session-6806237b-…」将从会话列表中移除。` / `334 B` / `移入回收站（推荐）` / `彻底删除` / `同时删除该对话的关联记忆` + `宿主配置为保留记忆（deleteMode = keep）` / 记忆适配器 reason / `刷新` / `取消` / `删除`。
5. 点 `删除` → 面板显示 `已删除 1 个对话；移入回收站的记忆条目 0 条。`，会话行从列表消失；回读 API：`/trash` 出现 1 条 `mode=soft, status=trashed`，`/audit` 记录 `delete:web-ui`（`source` 正确识别为 web-ui，说明 Origin/请求头判定在 0.3.0 上成立）。

面板里 `334 B` 旁的记录数是 `—`（`events: null`）：这是设计——对非 live 的已存会话，精确事件数要解析整份日志，`eventCountFor()` 宁可返回 `null` 也不把 projection 游标当计数。

## 4. 发现的问题

### B0（高 / 阻断；审计前已在工作区修好）Cordis 4 把 root Context 放在符号上，读 `ctx.root` 直接抛

`lib/index.js` 的 `slotFor()` 原本用 `ctx?.root` 给路由槽与归档钩子槽分主。0.3.0-rc.1 内置 **Cordis 4.2.0**，它的 Context Proxy 对任何未 `inject` 的普通属性抛 `cannot get property "root" without inject`；该读取发生在 `apply()` 的 `ctx.effect()` 里、`webServer.register()` **之前**，于是插件的表现是「装上但没有任何路由」，连 boot 日志里的 `API registered` 都不会出现。

审计开始前工作区里已有一份未提交的修复（`rootOf(ctx)`：优先读 `Symbol.for('cordis.root')`，`ctx.root` 作兜底，两次读取都在 `try` 内）与一条对应用例。本轮的作用是**确认它就是 0.3.0-rc.1 上插件能挂载的原因**——3.2 / 3.3 节的全部运行态证据都建立在含此修复的代码上——并把它并入本版发布，而不是让它继续躺在一个未提交的工作区里。修复本身记在 `0.3.34` 的 CHANGELOG，本节只记录取证结论。

### B1（中 / 验收工具；假红）`webServer handler` 断言把 0.3.0 的 upgrade 路由当成 HTTP 漂移

0.3.0 的 `dsh-host-webserver/src/index.ts` 同时声明：

```ts
export interface WebRoute { handler: (req: IncomingMessage, res: ServerResponse, peer?: PeerScope) => … }
export interface WebUpgradeRoute { handler: (req: IncomingMessage, socket: Duplex, head: Buffer, peer?: PeerScope) => … }
```

`handlerParameterLists()` 扫全文件，于是四个参数的 upgrade handler 落入 `widened`，断言 `FAIL`，`check:host-api` 退出码 1。真实契约（`WebRoute` 三参）没有变化，`lib/index.js` 的 `register({kind:'prefix', handler: api.handler})` 与 0.3.0 的 `route.handler(req, res, admission.peer)` 调用点一致。

### B2（中 / 验收工具；假红）`connection` 断言不认方法简写 `admit(request: X): Y {`

0.3.0 的实现是 `rpc-host.ts:117` 的 `admit(request: ConnectionTrustRequest): PeerAdmission {`。旧正则 `admit\s*[:(]\s*(?:async\s+)?\(` 里 `[:(]` 先吃掉 `(`、再要求一个 `(`，于是健康 Host 被判「没有准入 API」。这与 0.3.33 修掉的 handler 抽取器是同一类缺陷（同一个 `[:(]` 写法）。

### B3（低 / 诊断信息）回归测试线硬编码 `0.2`

`hostLine !== '0.2'` 让刚验过的 0.3.0-rc.1 被通报「不在回归测试线内」。警告仍然有效（范围确实比测过的宽），但指向错误，等于把真漂移变成噪声。

### B4（低 / 验收工具）`host-contract.snapshot.json` 的 `hostVersion` 停在 `0.2.2-rc.5`

快照是「这版插件防御哪个 Host」的声明，停在两版之前会让 `--snapshot` 自校验的上下文失真（断言名单本身一致，21 条）。

### B5（中 / 插件运行时；本轮不显形）`readSessionLogCwd` 把日志世代写死成 `v4`

```js
const rank = (name) => (name.includes('v4') ? 0 : name.endsWith('.zstd') ? 1 : 2)
```

会话目录里同时保留迁移前的旧代日志是 Host 格式迁移的正常结果（本机真实数据里 `session.jsonl.zstd`、`session.v3.jsonl.zstd`、`session.v4.jsonl.zstd` 三种并存）。崩溃恢复靠这个首行 `cwd` 决定日志搬回哪个目录：Host 一旦升到 `.v5`，旧 `.v4` 会排在它前面，恢复会把对话放回**旧目录**且不报错。0.3.0-rc.1 仍是 v4，所以本轮不显形——这正是「写死当前版本号」的隐患，而不是本轮故障。

## 5. 本轮未验证

- 桌面端带 cookie 的完整 E2E 与三处 UI 入口（只证明了前缀已注册、Host 契约与运行态在同一 runtime 上成立）。
- 桌面端 UI 入口的 DOM/截图证据：本机 Tabbit CLI 报 `CLI_REGISTRATION_UNAVAILABLE`（需重启浏览器刷新注册）；CUA 对 Electron 窗口的 `getWindows()` 两次各 60–120 s 未返回；桌面端进程命令行没有 `--remote-debugging-port`，加它必须重启应用（未经许可）。网页端第 3.3 节已用同一套客户端代码 + 同一 runtime 完成 DOM 级验证，桌面端余下的差异只有 Electron 壳的 cookie 注入与窗口渲染。
- `0.2.3-alpha.*` 上的一切：`admit()` 回退分支有 5 例单元测试（`test/api.test.mjs`，fake connection：admit-only 放行、拒绝状态映射、已准入 Peer 不再调 admit、非法形状、两种准入形状），缺的是**真实 alpha 载体**上的一次运行。
- purge 中途 kill 的事务恢复、低磁盘、杀软占用、共享 `DSH_HOME` 双 Host 并发。
- `zstd` 日志的**写入**侧（插件只读首行，从不写会话日志）。

## 6. 结论

- **0.3.0-rc.1（桌面端与网页端同一版本）对插件是兼容的**：Host 契约 21 项全绿，隔离网页 Host 上软删/恢复/硬删/purge/审计/sessions/title/bundle 全部实测通过。
- 本轮 4 个发现（B1、B2、B3、B4）都在**复查工具**里，其中两个是同一个正则缺陷的两种表现；它们会掩盖真实漂移，因此按缺陷处理。
- 1 个发现（B5）是插件**运行时**的真缺陷，只是要等 Host 换世代才显形。
- 审计时未改代码；B1–B5 随后在 `0.3.34` 修复，见第 8 节。

## 7. 最小修复方案（0.3.34 已实施）

1. `scripts/verify-host-api.mjs`：新增 `handlerParameterListsInType(source, typeName)`，按 `interface WebRoute` / `type WebRoute = {` 定位声明体（花括号配平），断言优先用它；找不到时才回退全文扫描，并用 `isUpgradeSignature(params)`（第二参 `socket`、第三参 `head`）把 upgrade 路由排除出 `widened`。
2. 同文件：把准入探测抽成 `connectionAdmissionProbe(source)`，接受 `admit(` / `admit: (` / `.admit(` / `requestRejection(` / `requestRejection:`，保持 `(?<![\w$.])` 前缀锁（注释里的 prose 不算证据）。
3. 同文件：`REGRESSION_TESTED_HOST_LINES = ['0.2', '0.3']` 取代 `hostLine !== '0.2'`；加线必须与产生它的运行一起加。
4. `host-contract.snapshot.json`：用 `--write-snapshot` 重新生成（`hostVersion: 0.3.0-rc.1`，断言名单不变）。
5. `lib/host/paths.js`：`readSessionLogCwd` 的排序改为按 `session.v<N>.jsonl` 的**数字**降序、同代 `.zstd` 优先。
6. 回归测试：新增 `test/session-log-generation.test.mjs`（4 例）与 `test/host-probe.test.mjs`（5 例，静态断言探测脚本的防御面）。

## 8. 修复记录（0.3.34，2026-12-13）

- `lib/index.js`：`slotFor()` 改用 `rootOf(ctx)`（`Symbol.for('cordis.root')` 优先，`ctx.root` 兜底，均在 `try` 内）；`test/api.test.mjs` 增一条 Cordis 4 guard Proxy 用例。此项审计前已在工作区，本轮纳入发布。
- `scripts/verify-host-api.mjs`：新增 `handlerParameterListsInType()`、`isUpgradeSignature()`、`handlerTypeScopeSelfTest()`、`connectionAdmissionProbe()`、`connectionAdmissionSelfTest()`、`REGRESSION_TESTED_HOST_LINES`；handler 断言的 detail 现在会标出 `WebRoute member` 还是 `whole file`。
- `lib/host/paths.js`：`readSessionLogCwd` 按世代数字排序（不再 `includes('v4')`）。
- `host-contract.snapshot.json`：`hostVersion` → `0.3.0-rc.1`。
- `test/session-log-generation.test.mjs`（新增 4 例）、`test/host-probe.test.mjs`（新增 5 例）→ 合计 **311 例 / 14 文件**。
- `package.json` / `lib/version.js` → `0.3.34`；README 用例数与文件数同步；CHANGELOG 记录本版。
- 复验：`npm run check` 9/9；`npm test` 14/14 文件、311 例；`verify-host-api`（0.3.0-rc.1）**21/21**；`--snapshot` 自校验通过；隔离 0.3.0-rc.1 网页 Host 生命周期与 `verify-host-contract` 6/6 在修复后复跑仍全绿。
