# AUDIT 2026-12-17 — 桌面端 / 网页端（双方均为 0.3.0-rc.3）

> 快照：2026-12-17。取证期间插件从远端同步为 `0.3.36`，修复后为 `0.3.37`（见第 8 节）。
> 历史 AUDIT 是当时快照，不是当前检查清单。`AUDIT-*.md` 不进发布 tarball（`package.json#files` 自 0.3.36 起排除）。

## 1. 源码同步（先取远端最新，再审计）

- `git fetch origin` 失败：本机到 `github.com:443` 的 git 协议连接超时（`Failed to connect ... after 21076 ms`）；
  `api.github.com`、`codeload.github.com`、`raw.githubusercontent.com` 均可达。因此改用 GitHub API 定位 + codeload 下载 tarball。
- GitHub API 读到的分支：`master = 4184058`（0.3.35，与本地 HEAD 一致）、`main = 08ee66f`（0.3.33）、
  **`release/0.3.36 = 22becec`**、`trae/agent-b18ce36ea29f0c7b = 22becec`。
- `compare/master...release/0.3.36`：`diverged, ahead_by=3, behind_by=2`，远端新提交：
  `24380ec feat: update workspace`（2026-12-14）、`937a224 chore(release): 0.3.36 — 投影缺失不计 malformed、外部写入按 size 检测`、
  `22becec chore(release): 0.3.36 — AUDIT 快照移出发布清单并加回归用例`（2026-12-15）。
- 下载 `https://codeload.github.com/HERO476/dsh-conversation-recycle-bin/tar.gz/refs/heads/release/0.3.36`（489028 B）解压到临时目录，
  按 SHA-256 逐文件比对工作区：15 个文件不同、2 个新文件（`scripts/verify-host-mount.mjs`、`test/mount-smoke.test.mjs`）、无本地独有文件；
  把远端最新内容同步进工作区。自此工作区基线 = 远端 `release/0.3.36`（之后本轮的修复叠加在其上）。
- 未执行 `git commit` / `git push`（用户未要求提交）。

## 2. 版本基线（本轮重新确认）

| 载体 | 版本 | 依据 | 备注 |
| --- | --- | --- | --- |
| 官方桌面端（DeepSeek Harness） | `@deepseek-ai/dsh-desktop 0.3.0-rc.3`，内置 `@deepseek-ai/dsh-desktop-runtime 0.3.0-rc.3` | 解析 `resources/app.asar` 内 `package.json` 与 `dsh/package.json` | 内置 **Cordis 4.2.1**；Host 端口 `127.0.0.1:5622`；进程 22:31 启动 |
| 官方 stable feed | `0.3.0-rc.3`（`releaseDate: 2026-12-16T08:01:24Z`） | `download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml` | 桌面端 auto-update 目标 |
| npm dist-tags | **`latest=0.3.0-rc.3`、`next=0.3.0-rc.3`**、`alpha=0.3.0-alpha.1` | `npm view @deepseek-ai/dsh dist-tags --json` | 上一轮的 latest/next 分裂已收拢 |
| 网页端最新 | `0.3.0-rc.3` | `npm install @deepseek-ai/dsh@0.3.0-rc.3` 到 `test/.tmp/host033`（663 包，`dsh-web-app` 同为 `0.3.0-rc.3`）；Node v24.22.3 满足 `^24.22.3` | 隔离 `DSH_HOME=test/.tmp/home033`，`dsh web --no-open --port 18184` |
| 插件（取证基线 → 修复后） | `0.3.36` → **`0.3.37`** | `package.json`、`lib/version.js` | 桌面 profile 与隔离 web profile 都以 junction 指向工作区 |

0.3.0-rc.3 与 rc.1 的关键 Host 包抽样对比（`npm pack` rc.1 对照已装 rc.3）：`dsh-host-webserver`、`dsh-session-persistence-jsonl`、`dsh-session-query(-sqlite)`、
`dsh-api-workspace-controller`、`dsh-client-ui-workspace`、`dsh-client-ui-conversation` 的代码字节一致，差异只在 `package.json` 版本/依赖与 README；
`dsh-workspace` 仅 README/package.json；`dsh-session-projection`、`dsh-session-projection-cache` 只改了注释里的路径（proposed → implemented）；
`dsh-api-session-controller` 只改了 `.map` 与一处注释；`dsh-client-ui-settings-general` 只改了内嵌版本串。结论：rc.3 相对 rc.1 没有触及插件依赖面，
但本轮仍按真机运行态逐项复验，而不是只凭 diff 推断。

## 3. 静态门禁

| 命令 | 0.3.36 同步后（修复前） | 0.3.37（修复后） |
| --- | --- | --- |
| `npm run check` | 30 文件语法 + manifest **10/10** | 同左 |
| `npm test` | 15 文件 / **314 例**（313 pass + 1 按需 SKIP） | 15 文件 / **317 例**（316 pass + 1 SKIP） |
| `npm run check:host-api`（默认 = 桌面 `app.asar` 的 rc.3） | **22/22 PASS**，root 断言读到 `cordis 4.2.1` | 同左 |
| `verify-host-api --snapshot=…` | 22 断言名单一致；`hostVersion` 仍是 `0.3.0-rc.1` | `hostVersion` 刷新为 **`0.3.0-rc.3`**，自校验通过 |
| `check:host-mount`（真实 rc.3 网页 Host） | 2/2 PASS，`v0.3.36 connectionFence=true` | 2/2 PASS，`v0.3.37 connectionFence=true` |

## 4. 桌面端取证（0.3.0-rc.3，未重启应用）

- 进程：`DeepSeek Harness.exe` × 多进程，`127.0.0.1:5622/5972/9230` 由其监听；本会话的 GUI 即 `http://127.0.0.1:5622`。
- 未认证探测：`GET /conversation-recycle-bin/api/state` → **401**、`/conversation-recycle-bin/api/nope` → **401**、`/definitely-not-a-route-xyz` → **404**、`/` → 401。
  未知路径 404 而插件前缀下任意路径 401 ⇒ 前缀由 Host 注册并被认证层挡住，不是「路由不存在」。
- 静态契约 22/22 直接读自 `resources/app.asar`（不是 npm 副本）：`dsh-desktop-runtime 0.3.0-rc.3`、Cordis 4.2.1、`WebRoute.handler(req,res,peer?)`、connection 准入、
  `__ModuleLoader__`、四个 Slot、归档事件、projection 版本 7 全部成立。
- `%APPDATA%\@deepseek-ai\dsh-desktop\logs` 最新文件仍是 12-13 的崩溃日志，12-16 启动未产生新的 host 崩溃日志。
- **边界**：按用户长期约束「禁止重启 DSH」，没有重启桌面应用。运行中的桌面 Host 进程仍是 22:31 启动时加载的 0.3.35 模块；
  0.3.36 同步与 0.3.37 修复在桌面端只由「同一 runtime 源码的静态契约 + 桌面真实端口挂载探测」覆盖，桌面端带 cookie 的 E2E 仍未执行。
- 仍未取得桌面窗口 DOM：CUA 在前几轮对 Electron 窗口超时，进程无 `--remote-debugging-port`，加它必须重启。

## 5. 网页端运行态（隔离 rc.3 网页 Host）

### 5.1 启动与契约

- 启动日志：`[conversation-recycle-bin] API registered at /conversation-recycle-bin/api (… home033, mode=soft, memory=on …)`、`archive hook subscribed (archive → recycle bin)`，`dsh web: http://127.0.0.1:18184/?token=…`；stderr 为空（无 `did not activate`）。
- `verify-host-contract --launch=<boot URL>`：**6/6 PASS**（GET / 200 · 51789 B、boot data 含包名、`/favicon.svg` 200、`/state` 200、state 契约字段 `v0.3.37`、projection `malformed 0`）。
- `verify-host-mount --host=test/.tmp/host033/.../@deepseek-ai/dsh`：2/2 PASS（真实 Host 激活 + `/state` 200 `v0.3.37`）。

### 5.2 夹具与数据面

隔离 home 内用脚本写入 4 个合成会话（统一挂在 `test/.tmp/demo-ws` 工作区）：A/B/D 有 v7 检查点、C 故意无检查点；随后 UI 又自动创建了空白会话 `session-2fef…`。
夹具日志按 rc.3 物理格式写：**第一个 zstd 帧只含 header 行**（`assertZstdHeaderFrame` 要求），后续事件在后续帧。
- rc.3 的 `SessionController.list()` 走 `sessionQuery.listSessions`，能列出夹具（4 条）；Host 在页面打开 A 后用真实投影重写检查点（空白 `blank:true`、title 空），插件随即读取新值——证明插件消费了 rc.3 实写的 v7 检查点，而不只是合成 JSON。
- `readSessionLogCwd` 对 rc.3 多帧 `.v4.jsonl.zstd` 4/4 返回正确 `cwd`（软删/硬删后的崩溃恢复前置）。
- 诊断读数：`total: 4, absent: 2, foreignVersion: 0, malformed: 0, unreadable: 0, legacyTitles: 'absent'`；`absent` 只落在真正无检查点的 C 与 E（合成消息会话）上。

### 5.3 API 全生命周期（修复后复跑；修复前同样通过）

| 步骤 | 结果 |
| --- | --- |
| `GET /state` / `GET /sessions` | 200，`v0.3.37`，`connectionFence=true`；D 标题「保持不动对话」、A 标题「回收站软删测试对话」来自 per-session v7 检查点 |
| A：`POST /preview {mode:'soft'}` → `POST /delete` | 200，`results[0].trashId=mxqb6s6j-1nf7wsess`；`/trash` 条目 `mode=soft, status=trashed, daysLeft=30, capabilities.canRestore=true, canPurge=true`；workspace.json `archivedSessionIds` 增加 A；软删按设计**保留磁盘日志**，`/sessions` 仍列出该行并带 `archived:true`（由侧栏隐藏） |
| A：`POST /trash/restore` | 200 `memoryLeftOnDisk=false`；`archivedSessionIds` 移除 A；`/sessions` 中 A 恢复 `archived:false` 与标题 |
| B：`POST /preview {mode:'hard'}` → `POST /delete` | 200 `mode=hard`；磁盘上 B 的会话目录消失、磁盘大小 `sizeBytes=340` 来自 rc.3 `sessionPersistence.stat()` |
| B：`POST /trash/confirm {action:'purge'}` → `POST /trash/purge {confirmPhrase:'DELETE'}` | 200；`/trash` 清空、trash 目录空、B 的 projection 检查点移除；未触碰的 D 仍在 |
| `GET /audit` | 200，`records` 含 `delete / restore / delete / purge`，`malformed:0`，`source` 均为 `web-ui`（npm 载体） |
| 批删 C+E：`preview → delete` | 预览 `confirmation.phrase='2'`、token；携带 `confirmPhrase:'2'` 后 200，`results` 两条各自 `trashId`；随后逐个 `/trash/restore` 均 200 |
| 运行中会话：对 `live:true` 的空白会话 `2fef…`（`/sessions` 给出 `live:true, blank:true`）软删 | 200，`events:4, sizeBytes:435`，trash 入站；无异常日志 |
| 运行中会话：对 `live:true` 的 A 硬删 | 200 `mode=hard`，会话目录被移出活动存储；无异常日志 |
| 自动归档：`POST /archive-auto/ack {decision:'on'}` → UI 点「归档会话」 | state `autoArchive.effective='on', hookAvailable=true`；Host 原生归档 D 后插件归档钩子在 rc.3 上触发：`/trash` 出现 `origin:'auto-archive', mode:'soft'` 条目，审计 `actor:'system:archive-auto', source:'auto-archive'`；`/trash/restore` 后 D 的 `archived` 回到 false |

### 5.4 DOM 级（headless Edge 159.0.4402.55 + CDP，`--remote-debugging-port=9333`）

1. 首启弹层「预览版说明 → 继续」「开始使用 → 关闭」关闭后：侧栏工作区 `demo-ws`，会话行 `[data-row-key="session:…"]`；真实指针悬停（`Input.dispatchMouseEvent mouseMoved`）后行内出现 `会话"回收站软删测试对话"的操作` / `归档会话` / `置顶会话`。
2. 点「的操作」→ 菜单 `role="menuitem"` 含 Host 自带项（置顶、重命名、标为未读、分叉、复制 Session ID、在应用中打开、归档）与插件注入的 **`删除对话…`**。点它 → `role="dialog"` 面板：`删除这个对话？` / `「回收站软删测试对话」将从会话列表中移除。` / `— 条日志记录 · 340 B` / `移入回收站（推荐）` / `彻底删除` / `同时删除该对话的关联记忆`。
3. 点面板 `删除` → 文案 `已删除 1 个对话；移入回收站的记忆条目 0 条。关闭本对话框后会刷新会话列表。`；侧栏行消失；回读 `/trash` 出现一条 `mode=soft`、`title=回收站软删测试对话`，审计 `delete source=web-ui`。
4. **会话头部入口**：打开一个会话页后，header 中出现插件按钮 `删除对话`（坐标约 399,25），点击打开同一 `role="dialog"` 面板（标题回退显示 session id 属预期；夹具 C/E 无标题）。
5. **设置入口**：账号菜单 → 设置 → 侧栏出现插件页签 `对话删除`；页内可见 `回收站、批量删除与审计留痕。`、`刷新`、`会话被归档时：已开启——归档的会话会进入回收站。`、`开启 / 关闭`、`自 … 起生效`、记忆适配器列表、限制 `本分钟已删除 0/20`、回收站条目 `保持不动对话 · 由归档自动登记 · 保留到你手动删除` 与 `恢复 / 彻底删除` 按钮。
6. 控制台：一次完整 reload + 对 3 个会话行做「悬停→菜单→打开插件面板→取消」后 `Runtime.consoleAPICalled`/`exceptionThrown`/`Log.entryAdded` 收集到 **0 条**插件相关错误或警告。（Host 自身的 `[connection] connection lost, retry` 只在隔离 Host 被重启时出现，重连后恢复。）

## 6. 发现的问题（均在 rc.3 上复现，均已在 0.3.37 修复）

### B1（低 / 运行时诊断正确性）`inspect()` 把单会话读计入列表诊断，`absent` 可以超过 `total`

- 现象：隔离 rc.3 Host 上 `GET /sessions` 后 `diagnostics = {total:5, absent:2}`（或 3，取决于此前 preview 次数）；对无检查点的 C 连续 `POST /preview`，每调一次 `absent` +1：
  `total:5, absent:3 → 4 → 5 → 6`。健康 Host 的 `/state` 报出「5 行里 6 行缺失」。
- 根因：`lib/host/gateway.js` 的 `readSessionProjection()` 对 `absent / foreignVersion / malformed / unreadable` 无条件自增；它同时被 `buildList()`（列表构建，会重置 `projectionStats` 并设定 `total`）与 `inspect()`（`/preview`、`/delete` 的逐会话预检）调用。后者的读落在统计窗口之外，却改了同一对象。`gateway.js` 文件头注释明言「These counters are reset per list build」。
- 影响：不阻断操作；`/state.diagnostics.projection` 是给用户/探针判断宿主投影格式是否健康的读数，`absent > total` 会掩盖真正的漂移。`check:host-runtime` 只断言 `foreignVersion=0 && malformed=0`，不检查 `absent` 与 `total` 的关系，所以体检仍绿。
- 修复：`readSessionProjection(sessionId, { count = true } = {})`，所有计数自增（含 `unreadable` 的 catch 分支与 `foreignVersion`）加 `count` 条件；`inspect()` 改调 `readSessionProjection(sessionId, { count: false })`。
- 回归：`test/contract.test.mjs` 新增 `gateway: inspecting one session does not inflate the list diagnostics`（覆盖 `absent` 与 `foreignVersion` 两条路径，断言 `diagnostics()` 前后深相等）。
- 复验：修复后隔离 Host `GET /sessions` → `total:4, absent:2`；连续 3 次 preview C 后仍为 `total:4, absent:2`。

### B2（低 / 双载体 UX + 信息暴露；GitHub issue #2 仍复现）未安装记忆库时显示原始 ENOENT 与绝对路径

- 现象：默认隔离 Host 没有 `.dsh-memory`。修复前：
  - `/state.memory.adapters[0]` = `{id:'lingshu', available:false, reason:"ENOENT: no such file or directory, open '_index.json'"}`；
  - 删除对话框与设置页显示 `记忆存储不可用：ENOENT: no such file or directory, open '_index.json'`，本地化文案「未检测到与对话关联的记忆存储。」从不出现。
- 根因：`lib/core/memory/json-index-adapter.js` 的 `probe()` 把 `readIndex()` 的错误 `message` 原样作为 `reason`；默认适配器顺序 `[lingshu, generic-json, none]` 里 lingshu 的索引文件在未安装时抛原生 ENOENT；`none` 适配器的稳定键 `no-memory-store` 永远排不到第一位，Client 的 `adapterReason()` 只能把稳定键翻成中文/英文，其余原样显示。issue #2 描述与代码现状一致（0.3.28 报告，至 0.3.36 未修）。
- 修复：`probe()` 捕获 `error.code === 'ENOENT'` 时返回 `{ available:false, reason:'no-memory-store', storePath }`；非 ENOENT（JSON 损坏、schema 不支持、EACCES 等）仍返回真实错误消息并走既有 `redactDetails()`。lingshu 与 generic-json 共用工厂，两者同时修复。`none` 适配器本就是 `no-memory-store`。
- 回归：`test/memory.test.mjs` 新增 `memory adapters: a missing index is a stable no-memory-store reason, not a raw ENOENT (issue #2)`（lingshu + generic-json 两个预设）；`test/api.test.mjs` 的 `state` 用例断言 `reason === 'no-memory-store'`；`preview` 脱敏用例改用「存在但 JSON 损坏」的索引继续验证带路径消息被脱敏（`Memory index is not valid JSON: nodes.json`，不含用户名/目录）。
- 复验：rc.3 网页端 `/state.memory.adapters[].reason` 全部为 `no-memory-store`；无头 Edge 的删除对话框文本 `记忆存储不可用：未检测到与对话关联的记忆存储。`，`hasRawEnoent=false`，设置页记忆适配器同样显示本地化文案。

### B3（中低 / 桌面玻璃·壁纸主题；GitHub issue #1 仍复现）半透明 overlay 主题下删除对话框透出正文

- 现象（issue #1）：`.dc-dialog` 唯一底色为 `background:var(--dsw-alias-bg-overlay,#fff)`，`.dc-backdrop` 无模糊；当主题（wallpaper-engine「liquid glass」等）把 `--dsw-alias-bg-overlay` 设为约 62% 白时，对话正文透过对话框与自身标题/正文叠在一起，不可读。issue #1 对 0.3.28 的代码定位与当前 `client.js` 现状逐字吻合。
- 修复（`client.js` CSS，当前行号 2483/2487/2489）：
  - `.dc-backdrop` 增加 `-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)`（模糊只放遮罩，不放对话框，避免子元素成为新 backdrop root 后采样为空）；
  - `.dc-dialog` 改为 `background-color:var(--dsw-alias-bg-layer-1,#fff)` 不透明打底 + `background-image:linear-gradient(var(--dsw-alias-bg-overlay,#fff),var(--dsw-alias-bg-overlay,#fff))` 仅叠色：token 不透明时观感不变，半透明时只当 tint；
  - `.dc-inline-dialog .dc-backdrop` 复位 `-webkit-backdrop-filter:none;backdrop-filter:none`，无 overlay 席位的宿主（内联形态）不模糊所在页面。
- 回归：`test/client-module.test.mjs` 新增 `client: the dialog stays opaque over translucent overlay themes (issue #1)`，钉住遮罩 blur、内联复位、对话框不透明底 + 叠色、禁止仅用 overlay token 作为唯一 paint。
- 复验：rc.3 网页端无头 Edge 中打开对话框后计算样式：`backdropFilter: "blur(6px)"`；在 dialog 上将 `--dsw-alias-bg-overlay` 覆写为 `rgba(255,255,255,0.25)`、`--dsw-alias-bg-layer-1` 设为 `rgb(250,250,250)` 后，`backgroundColor: "rgb(250, 250, 250)"`（不透明）、`backgroundImage: "linear-gradient(rgba(255, 255, 255, 0.25), rgba(255, 255, 255, 0.25))"`。未在真实壁纸主题中做像素采样（见第 9 节）。

## 7. 排查后判定「不是缺陷」的现象

- 软删后会话日志仍在 `sessions/`、`/trash` 条目的 `hasSessionLog:false`、`/sessions` 仍含该行 `archived:true`：这是插件的软删语义（归档，不移动日志），恢复只需清归档标记；审计初版脚本把「软删」当「搬走日志」才误报 3 条 FAIL，纠正断言后 26 项实质检查全过。
- `/trash` 行上 `canRestore/canPurge` 位于 `entry.capabilities` 下而非行顶层：初版脚本读错层级导致的假 FAIL。
- 合成空白会话在页面打开后标题从合成值变为空、`blank:false→true`：Host 用真实投影重写了检查点；插件读到了 Host 的新值，属 Host 权威语义。
- 隔离 Host 长时间运行时 stderr 出现过一次 `MaxListenersExceededWarning ... 11 close listeners added to [Socket]`：重启后在全新日志上做 25 次插件 GET、25 次插件 POST `/preview`、25 次普通 GET `/favicon.svg` 均未复现（stderr 0 字节）；无法归因到插件路由，不计入本轮发现，仅记录为 Host/调试连接层观察项。

## 8. 修复记录（0.3.37，2026-12-17）

- `lib/host/gateway.js`：`readSessionProjection(sessionId, { count = true } = {})`；`inspect()` 用 `{ count: false }`。
- `lib/core/memory/json-index-adapter.js`：`probe()` 对 ENOENT 返回 `reason:'no-memory-store'`。
- `client.js`：`.dc-backdrop` 模糊、`.dc-dialog` 不透明底 + overlay 叠色、`.dc-inline-dialog .dc-backdrop` 复位。
- 测试：`test/contract.test.mjs` +1、`test/memory.test.mjs` +1、`test/client-module.test.mjs` +1、`test/api.test.mjs` 改写 2 条脱敏用例（state / preview）。合计 314 → **317**（15 文件）。
- 发布元数据：`package.json` / `lib/version.js` → `0.3.37`；`host-contract.snapshot.json` 的 `hostVersion` 用 `--write-snapshot` 刷新为 `0.3.0-rc.3`（22 个断言名不变）；`README.md` 三处用例数 314 → 317；`CHANGELOG.md` 记录本版；本文件加入仓库（不进 tarball）。
- 同步自远端的 `0.3.36` 改动（保留）：`lib/host/catalog.js`（外部写入按 mtime 或总字节数任一变化判定）、`lib/host/gateway.js`（缺失检查点计 `absent` 而非 `malformed`；缺省 `session_projcache.json` 记 `legacyTitles:'absent'`）、`scripts/verify-host-api.mjs`（root 符号访问 + 4 个新自检）、`scripts/verify-host-mount.mjs`、`scripts/verify-host-contract.mjs`、`test/*` 同步、`package.json`（AUDIT 快照移出 `files`、新增 `check:host-mount` 脚本）。
- 修复后复验：`npm run check` 30 文件语法 + manifest 10/10；`npm test` 15/15 文件、317 例（316 pass、1 按需 SKIP）；`verify-host-api` 22/22；`--snapshot` 通过；`verify-host-mount`（rc.3）2/2（`v0.3.37`）；隔离 rc.3 网页 Host `verify-host-contract` 全绿、生命周期与 DOM 复核通过；桌面 5622 前缀探测仍为 401/404。

## 9. 本轮未验证

- **桌面端带 cookie 的 E2E 与三处 UI 入口的真实窗口渲染**：未重启应用（用户约束），桌面壳 launch URL 不对外泄漏凭据；桌面侧证据为静态契约 22/22（直接读 `app.asar`）、快照自校验、真实端口挂载探测与无新崩溃日志。运行中的桌面 Host 仍是启动时加载的旧模块，0.3.37 要在桌面端运行需下一次正常重启后生效。
- **真实壁纸/玻璃主题的像素级截图**：B3 只用计算样式与 token 覆写验证，未在安装 wallpaper-engine 的桌面里截图采样。
- **rc.3 上 `includeMemory:true` 的导出/回滚真实写操作**：隔离 home 无灵枢库（`no-memory-store`）；该路径只在 fake store 单测中覆盖。`/state`、`/preview`、面板对缺失库的本地化结果已实测。
- **`0.2.3-alpha.*` 载体**：本轮只验 stable/npm `latest` = `0.3.0-rc.3`，未回到 alpha 线。
- purge 中途 kill 的事务恢复、低磁盘、杀软占用、双 Host 共享 `DSH_HOME` 并发写入仍属静态推断/未验。
