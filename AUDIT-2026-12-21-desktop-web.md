# AUDIT 2026-12-21 — 桌面端 / 网页端（双方均为 0.3.0-rc.4）

> 快照：2026-12-21。取证基线插件 `0.3.37`，修复后 `0.3.38`（见第 7 节）。
> 历史 AUDIT 是当时快照，不是当前检查清单。`AUDIT-*.md` 不进发布 tarball。

## 1. 版本基线

| 载体 | 版本 | 依据 |
| --- | --- | --- |
| 官方桌面端（正在运行，pid 31288，端口 12530） | `dsh-desktop-runtime 0.3.0-rc.4` | `resources/app.asar/dsh/package.json`（`npm run check:host-api` 直接读取）；内置 Cordis 4.2.1；`app.asar` 修改时间 2026-12-17 20:00 |
| Windows stable feed | `0.3.0-rc.4` | `download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml`（releaseDate 2026-12-17T12:00:43Z） |
| npm dist-tags | `latest=0.3.0-rc.4`、`next=0.3.0-rc.4`、`alpha=0.3.0-alpha.1` | `npm view @deepseek-ai/dsh dist-tags --json` |
| 网页端（隔离安装） | `@deepseek-ai/dsh 0.3.0-rc.4`（npm 663 包，hoisted 布局） | `npm install @deepseek-ai/dsh@0.3.0-rc.4` 到 `test/.tmp/host034`；`DSH_HOME=test/.tmp/home034`，`dsh web --no-open --port 18185`；Node v24.22.3 |
| 插件源码 | `0.3.37`（GitHub `master=abf5150` = 本地 HEAD = npm latest） | `git status` 干净（未跟踪的 `.trae/`、`r2.log` 为既有文件）；GitHub branches: `master abf5150`、`release/0.3.36 22becec`、`main 08ee66f`；无更新 |
| 插件（修复后） | **`0.3.38`** | `package.json` / `lib/version.js` |

GitHub 仓库 open issues 仍是 #1（半透明 overlay 主题对话框透出正文）与 #2（无记忆库时原始 ENOENT），两者已在 `0.3.37` 修复，本轮在 rc.4 上复验通过（见第 5 节），issue 状态本身未关闭。

## 2. rc.3 → rc.4 差异（npm 树逐文件哈希对比）

用同一 `npm install` 方式把 rc.3 / rc.4 分别装到 `test/.tmp/host033`、`host034`，对 `node_modules/@deepseek-ai/*` 388 个包按文件 SHA-256 对比（忽略 `package.json` 版本字段、`.map`/`.md`/`.txt`）：

- **Host 侧关键包内容完全一致**，只有版本字符串 `0.3.0-rc.3 → 0.3.0-rc.4`：`dsh-host-webserver`、`dsh-session-persistence-jsonl`、`dsh-session-query-sqlite`、`dsh-session-projection`、`dsh-session-projection-cache`、`dsh-workspace`、`dsh-api-session-controller`、`dsh-api-workspace-controller`、`dsh-client-modules`（`lib/index.js` 仅 commit 常量 `4dc8703 → 63fc956`）、`dsh-client-ui-conversation`、`dsh-client-ui-workspace` 等。
- **有实际代码改动的包**（除版本外）：
  - `dsh-tool-bash`（`lib/index.js`、`src/index.ts`）：执行路径允许 `description` 省略（`args.description?.trim()`），`defineTool` 执行 schema 不再标 `required`，模型侧 parameters 仍把 `["description","command"]` 标为 required；`presentBashCall` 对可选 description 做条件字段。
  - `dsh-client-ui-tool`（`lib/client.js`、`src/client/tool/models/terminal-card-model.ts`）：配合 bash description 可选，新增 `ParsedToolCall` 类型；`shellCall(block,{name,args})` 在 `bash` 且记录有绝对 cwd 时接受缺失 description，空字符串仍判非法。
  - `dsh-exec-host/lib/daemon.js`：版本注释字符串。
  - `dsh-cua-windows/native/*`：原生二进制随版本重建。
  - 其余 `dsh-client-ui-connectors`、`settings-account`、`settings-general`、`sidebar`、`timeline` 的 `lib/client.js` 仅内嵌版本串变化（逐字符 diff 只有 `0.3.0-rc.3 → 0.3.0-rc.4`）。
- 结论：rc.4 未触及插件依赖的 Host 契约面、归档事件、v7 投影结构、Client Slot 名称与 Settings 容器；本轮仍按真机运行态逐项复验。

另外把**桌面 `app.asar`** 与 **npm rc.4** 逐文件哈希对比：Host 侧 `dsh-host-webserver`、`dsh-client-modules`、`dsh-workspace`、`dsh-session-persistence-jsonl`、`dsh-session-query-sqlite`、`dsh-session-projection`、`dsh-session-projection-cache`、`dsh-api-session-controller`、`dsh-api-workspace-controller` 的 `lib` 字节完全一致；`dsh-client-ui-conversation` / `workspace` / `sidebar` / `settings-general` / `tool` 的 `lib/client.js` 长度或内容有差异，逐字符 diff 均为 CSS Modules 类名哈希不同（如 `_2STzOG_` vs `BNl2La_`、`GAkraW_` vs `bhn1Oq_`），属桌面与 npm 各自构建产物，不是逻辑差异。

## 3. 静态门禁（修复前后）

| 命令 | 0.3.37 基线（rc.4） | 0.3.38 修复后 |
| --- | --- | --- |
| `npm run check` | 语法 + manifest **10/10** | 同左（最终复跑） |
| `npm test` | 15 文件 / **317 例**（316 pass + 1 SKIP） | 15 文件 / **319 例**（318 pass + 1 SKIP） |
| `npm run check:host-api`（默认读桌面 app.asar rc.4） | **22/22 PASS** | 同左 |
| `check:host-api --snapshot=host-contract.snapshot.json` | 22 断言名一致；`hostVersion` 仍是 `0.3.0-rc.3` | `hostVersion` 刷新 **`0.3.0-rc.4`**，自校验通过 |
| `verify-host-api --host=<npm 安装根>` | `WARN host host034 is outside the regression-tested 0.2 / 0.3 line(s)` + `SKIP plugin engines.dsh admits the installed host`（20 PASS + 1 WARN + 1 SKIP） | **22/22 PASS**（`@deepseek-ai/dsh 0.3.0-rc.4`，Cordis 4.2.0） |
| `verify-host-api --host=<.../node_modules/@deepseek-ai/dsh>` 或 `.../@deepseek-ai` | **10 FAIL**（`package missing`，`host null vs plugin 7`） | 均归一化到安装根，**22/22 PASS** |
| `verify-host-mount --host=<npm rc.4 的 dsh 包目录>` | 2/2（`v0.3.37`） | 2/2（`v0.3.38` 最终复跑） |

## 4. 桌面端取证（rc.4，未重启应用）

- 运行中的 Host 为 `DeepSeek Harness.exe` pid 31288（`dsh-desktop-host`，`DSH_PROFILE=desktop`，`DSH_HOME=C:\Users\34332\.dsh`），监听 `127.0.0.1:12530`；`profiles/desktop/node_modules/dsh-conversation-recycle-bin` 是指向工作区的 junction。
- 未认证真实端口探测：`GET /conversation-recycle-bin/api/state` → **401**、`/conversation-recycle-bin/api/nope` → **401**、`/definitely-not-a-route-xyz` → **404**、`/` → **401**。未知路径 404 而插件前缀下任意路径 401 ⇒ 前缀已由 Host 注册并被认证层挡住。
- `npm run check:host-api` 直接解析 `resources/app.asar`：`@deepseek-ai/dsh-desktop-runtime 0.3.0-rc.4`、Cordis 4.2.1、22/22 通过。
- 桌面转发器静态核对（从 `app.asar` 的 `lib/main.js` 读取 `forwardWebRequest`）：仍只删除 `host/origin/cookie/sec-fetch-site` 四个头并重新注入 Host cookie，插件自定义头 `x-conversation-recycle-bin` 保留；`/plugins/` 响应 `cache-control: no-store`。
- 桌面应用日志（`%APPDATA%\@deepseek-ai\dsh-desktop\logs`）最新仍是 2026-12-13 的崩溃日志，12-17 / 12-21 启动未产生新 Host 崩溃日志。
- **边界**：按用户长期约束「禁止重启 DSH」，没有重启桌面应用；无法取得桌面壳的 authority cookie / launch URL，因此桌面端未做带 cookie 的 E2E 与窗口 DOM。桌面侧证据 = 静态契约 22/22 + 桌面转发器静态核对 + 真实端口挂载探测 + 与 npm rc.4 的关键包字节级对比。

## 5. 网页端运行态（隔离 rc.4 网页 Host）

### 5.1 启动与契约

- 启动日志：`[conversation-recycle-bin] API registered at /conversation-recycle-bin/api (… home034, mode=soft, memory=on …)`、`archive hook subscribed (archive → recycle bin)`、`dsh web: http://127.0.0.1:18185/?token=…`；stderr 0 字节（除一批故意触发的 `E_CONFIRM_PHRASE` 请求日志）。
- `verify-host-contract --token=… http://127.0.0.1:18185`：**6/6 PASS**（GET / 200 · 51752 B、boot data 含包名、`/favicon.svg` 200、`/state` 200、state 契约字段 `v0.3.37`、projection `foreignVersion 0, malformed 0, absent 0`）。
- `verify-host-mount --host=test/.tmp/host034/node_modules/@deepseek-ai/dsh`：**2/2 PASS**（激活无 `did not activate`；`/state` 200）。
- `verify-host-api --host=test/.tmp/host034`：**22/22 PASS**（见第 3 节）。

### 5.2 夹具

`test/.tmp/home034` 隔离 home；脚本写 5 个合成会话（cwd = `test/.tmp/demo-ws`，slug 由 cwd 按 Host 规则生成），统一挂到 `workspace.json` 的 `tables.workspaces["11111111-…"]`：

- 日志 `sessions/--…demo-ws--/<id>/session.v4.jsonl.zstd`：第一个 zstd 帧仅 header（`type:session, version:4, id, createdAt, cwd, isSeeded:false, delegationDepth:0, agentPreset:ptc`），第二帧 5 个事件（`permission/preset`、`sandbox/mode`、`approval/policy`、`user/message`、`assistant/message`，seq 0..4）。
- 投影检查点 `storages/session_projcache/sessions/<id>.json`：`version:7, record.identity{formatVersion:4,…}, rows.title/sessionListMetadata`；A/B/D 有，C/E 没有。
- A `回收站软删测试对话`、B `硬删除测试对话`、C `无检查点对话`（无检查点，标题空）、D `保持不动对话`、E `合成消息会话`（无检查点，标题空）。

### 5.3 API 全生命周期（修复后复跑；37/37 PASS）

| 场景 | 结果 |
| --- | --- |
| `GET /sessions` + `/state` 诊断 | 5 行；A/B/D 标题来自 v7 检查点，C/E 为空；`total:5, absent:2, foreignVersion:0, malformed:0, unreadable:0` |
| 连续 3 次 `POST /preview` 无检查点 C | 诊断不变：`total:5, absent:2, foreignVersion:0, malformed:0`（0.3.37 修复在 rc.4 上有效） |
| A 软删（`includeMemory:true`，无记忆库） | 200；trash `mode=soft`、`status=trashed`、`daysLeft=30`、`capabilities.canRestore/canPurge=true`、`hasSessionLog:false`；日志留盘；workspace `archivedSessionIds` 含 A；`/sessions` A `archived:true`；memory adapters 原因 `no-memory-store`（无 ENOENT） |
| A 恢复 `POST /trash/restore` | 200；workspace 移除 A；`/sessions` A `archived:false`、标题保留 |
| B 硬删（`mode:hard`） | 200；`results[0].mode=hard`；活动会话目录消失；trash bundle 存在；trash 条目 `mode=hard, canPurge=true, hasSessionLog:true` |
| B `POST /trash/confirm {action:'purge'}` → `POST /trash/purge` | 200；`phrase:"DELETE"`；purge 后 B 的 v7 检查点移除、trash 清空 |
| 批删 C+E（软） | preview `phrase:'2'`；错句 `'1'` → 400 `E_CONFIRM_PHRASE`；正确句 `'2'` → 200、2 条 results；workspace 收录 C/E；逐条 `/trash/restore` 200；workspace 移除 C/E |
| 审计 `GET /audit?limit=50` | 8 条记录：`delete/soft/web-ui`、`restore/web-ui`、`delete/hard/web-ui`、`purge/web-ui`、2×`delete/soft`、2×`restore`；`malformed:0`；source 均为 `web-ui` |
| 运行中空白会话（UI 打开后 `live:true`）软删/恢复 | preview `events:3, sizeBytes:354, live:true, policy.warnings:["This is an empty conversation."]`；删除 200；restore 200 |
| 未触碰的 D / 恢复后的 A | 日志在位、未归档 |

### 5.4 真实灵枢记忆库级联（10/10 PASS）

在隔离 home 写入 `.dsh-memory/data/mdcg`：`_index.json`（schema 2）含 n1/n2（session=E，可删）、n3（E，`protected:true`）、n4（session=C，`depends_on:['n1']`），并写对应 `contextual/*.md` 内容文件与 `_index_log/` 目录。

- `GET /state`：`lingshu` 适配器 `available:true, reason:null`。
- `POST /preview {includeMemory:true}` E：`memory.total=2, protected=1`；适配器 `count:2, protected:1`。
- 带记忆硬删 E：200，`results[0].memory=2`；live `_index.json` 仅剩 `n3,n4`，`n4.depends_on=[]`（悬空引用被剥离）；`contextual/n1.md`、`n2.md` 从 live store 移出，`n3.md` 保留；trash 条目 `memory:2`、`memoryAdapters[0]` 有 `bundlePath`。
- `POST /trash/restore`：200；`_index.json` 恢复 `n1,n2,n3,n4`，`n1.md`/`n2.md` 内容文件还原，`n4.depends_on=['n1']` 还原。

### 5.5 DOM 级（headless Edge 159.0.4402.72 + CDP）

1. 首启「预览版说明 → 继续」「开始使用 → 关闭」后：侧栏工作区 `demo-ws`，`[data-row-key="session:…"]` 行可见（含 A/B/C/D/E 与页面自动创建的空白会话）。
2. 真实指针悬停 A 行 → 行内按钮 `会话“回收站软删测试对话”的操作` / `归档会话` / `置顶会话` 出现；点操作按钮 → `role="menuitem"` 菜单含 Host 自带项（置顶、重命名、标为未读、分叉、复制 Session ID、在应用中打开、归档）与插件注入的 **`删除对话…`**。
3. 点 `删除对话…` → `role="dialog"` 面板：`删除这个对话？` / `「回收站软删测试对话」将从会话列表中移除。` / `— 条日志记录 · 560 B` / `移入回收站（推荐）` / `彻底删除` / `同时删除该对话的关联记忆` / 记忆保留说明（`宿主配置为保留记忆（deleteMode = keep）。`） / `记忆存储不可用：未检测到与对话关联的记忆存储。` / `刷新` `取消` `删除`。
4. 点面板 `删除` → `已删除 1 个对话；移入回收站的记忆条目 0 条。关闭本对话框后会刷新会话列表。` → 关闭后侧栏行消失；`/trash` 出现 `回收站软删测试对话`（`mode:soft, origin:user`）；审计最新 `delete/soft/web-ui`。
5. **会话头部入口**：点击 D 行打开会话后，header 出现 `button[aria-label="删除对话"]`（约 424,25）；点开同一面板（标题 `保持不动对话`、`560 B` → 实际 `550 B`、`— 条日志记录`）；点 `取消` 后 dialog 关闭。
6. **设置入口**：账号菜单 → `设置` → 侧栏页签 `对话删除`：`回收站、批量删除与审计留痕。`、`会话被归档时 / 尚未选择——目前不会移动任何会话。`、`新功能：归档的会话可被自动清理` 卡片与 `开启，走回收站 / 不开启，保持原样`、`记忆适配器` 两项均显示 `不可用 — 未检测到与对话关联的记忆存储。`（无原始 ENOENT）、`本分钟已删除 1/20`、回收站条目 `回收站软删测试对话 · 删除于 … · 软删除 · 1 个对话 · 0 条记忆 · 30 天后自动清理` 与 `恢复 / 彻底删除` 按钮。
7. **自动归档钩子**：`POST /archive-auto/ack {decision:'on'}` → `/state.autoArchive`：`state:on, effective:on, reason:user-enabled, hookAvailable:true, promptPending:false`；真实点击 D 行的 `归档会话` → `/trash` 出现 `{sessionId:D, title:'保持不动对话', mode:'soft', origin:'auto-archive', hold:'auto-archive', daysLeft:null, status:'trashed'}`；审计 `delete/soft, origin:auto-archive, actor:system:archive-auto, source:auto-archive`；`/sessions` D `archived:true`、侧栏 D 行消失；`POST /trash/restore` 200 后 D `archived:false`、侧栏行回归。
8. **半透明 overlay 主题回归（issue #1）**：对话框打开时 `.dc-backdrop` 计算样式 `backdrop-filter: blur(6px)`（含 `-webkit-`），底色 `rgba(0,0,0,0.38)`；在 `.dc-dialog` 上覆写 `--dsw-alias-bg-overlay: rgba(255,255,255,0.25)`、`--dsw-alias-bg-layer-1: rgb(250,250,250)` 后计算样式 `backgroundColor: rgb(250, 250, 250)`、`backgroundImage: linear-gradient(rgba(255,255,255,0.25), rgba(255,255,255,0.25))`，仍为不透明底 + 叠色。
9. 控制台：CDP 收集 `Runtime.consoleAPICalled`（error/warning）、`Runtime.exceptionThrown`、`Log.entryAdded`（error/warning），全程 **0 条**插件相关错误或警告。

### 5.6 未复现 / 记为观察项

- 合成会话 E 点击行后未变为 `live:true`（`/sessions` 仍 `live:false`）：属合成夹具与 Host 会话装载的交互，不是插件行为；随后对 E 的硬删/恢复、记忆级联均按非 live 路径通过。运行中会话的软删路径已在页面自动创建的空白会话（`live:true`）上单独验证通过。
- 无 `MaxListenersExceededWarning` 或其他 Host 侧异常 stderr。

## 6. 本轮发现（均为验收工具缺陷，不是插件运行时缺陷）

### B1（中 / 验收工具，网页端）`verify-host-api` 读不懂 npm/hoisted 网页 Host 树

- 现象（rc.4 npm 安装树）：
  - `--host=test/.tmp/host034`（npm 安装根）→ `PASS host package.json is readable — host034 (test/.tmp/host034)`、`WARN host host034 is outside the regression-tested 0.2 / 0.3 line(s)`、`SKIP plugin engines.dsh admits the installed host — no engines.dsh or host version`；其余 20 条 PASS。
  - `--host=test/.tmp/host034/node_modules/@deepseek-ai/dsh`（包目录）或 `.../@deepseek-ai`（scope 目录）→ **10 FAIL `package missing`**：`dsh-host-webserver`、`connection`、`dsh-client-modules`、4 个 Slot、`dsh-workspace`、`dsh-session-persistence-jsonl`、`host null vs plugin 7`。
- 根因：`main()` 用 `host.readFirst(['dsh/package.json','package.json'])` 取 Host 清单，npm 安装根只有私有 `package.json`（`{name:'host034'}`），Host 清单在 `node_modules/@deepseek-ai/dsh/package.json`；`hostPkg()` 固定按 `<所选目录>/node_modules/@deepseek-ai/<包>` 找兄弟包，而 npm 把它们 hoist 在安装根，传包目录/scope 目录时找不到。
- 影响：`npm run check:host-api` 只对桌面 asar 布局可靠；按 README「`--host` 指向 dsh 包目录」去校验网页端 npm 安装时假红 10 条，指安装根则引擎断言被静默 SKIP —— 发布前的网页端静态契约门禁实际上没有生效。本轮插件本身在 rc.4 上无新缺陷，但这条工具缺陷让它无法被网页端静态门禁证明。
- 修复（0.3.38）：新增 `scripts/host-layout.mjs`（`normalizeHostArg`、`HOST_MANIFEST_CANDIDATES`、`isHostManifest`），`verify-host-api` 的 `probeHost`/`openHost`/`main` 接入；三种 `--host` 写法都归一化到安装根，清单只认包名 `@deepseek-ai/dsh` / `dsh-desktop` / `dsh-desktop-runtime`。
- 复验：三种写法均 `PASS host package.json is readable — @deepseek-ai/dsh 0.3.0-rc.4`、`PASS plugin engines.dsh admits the installed host — 0.3.0-rc.4 vs >=0.2.1-rc.2 <0.4.0-0`、`Host API contract holds.`（22/22）；桌面默认调用 22/22 不变。

### B2（低 / 元数据）`host-contract.snapshot.json#hostVersion` 仍是 `0.3.0-rc.3`

- 修复：`node scripts/verify-host-api.mjs --write-snapshot=host-contract.snapshot.json` 在 rc.4 桌面宿主上刷新为 `0.3.0-rc.4`（22 个断言名不变）；`--snapshot=host-contract.snapshot.json` 自校验 PASS。

## 7. 修复记录（0.3.38，2026-12-21）

- 新增 `scripts/host-layout.mjs`；`scripts/verify-host-api.mjs` 接入 `normalizeHostArg` / `readHostManifest` 并更新 `--host` 说明。
- `test/host-probe.test.mjs` 新增 2 例（npm/hoisted 布局解析；探针接线防回归）：317 → **319** 例。
- `host-contract.snapshot.json`：`hostVersion` `0.3.0-rc.3 → 0.3.0-rc.4`。
- 版本：`package.json` / `lib/version.js` `0.3.37 → 0.3.38`；`README.md` 用例数 317 → 319、新增 `--host` npm 写法说明；`CHANGELOG.md` 记录本版；`AUDIT-INDEX.md` 追加本轮快照与口径。
- 未执行 `git commit` / `git push`（用户未要求）。

## 8. 本轮未验证

- **桌面端带 cookie 的 E2E 与桌面窗口 DOM**：用户长期约束禁止重启 DSH；桌面壳 launch URL / authority cookie 不对外泄漏，未取到。桌面证据为 `app.asar` 静态契约 22/22、桌面转发器源码核对、真实端口 401/404 前缀探测、与 npm rc.4 关键 Host 包字节级一致性；客户端逻辑证据来自同一 `client.js` 在 rc.4 网页端的 DOM 实测。
- **真实壁纸/玻璃主题的像素级截图**：issue #1 只用计算样式和 token 覆写验证，未在真实壁纸主题里采样。
- **双 Host 共享 `DSH_HOME` 并发写、低磁盘 / 杀软占用下的 purge 事务恢复**：仍属静态推断/未验证。
- **桌面端真实壁纸主题插件与 0.3.0-rc.4 的叠加**：未验。
