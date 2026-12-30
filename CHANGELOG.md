# Changelog

All notable changes to `dsh-conversation-recycle-bin` are documented here.
The format follows Keep a Changelog; the project uses Semantic Versioning.

## [0.3.41] — 2026-12-30

面向 DSH **0.4.0-rc.2** 的兼容修复。0.3.40 已把 `engines.dsh` 放宽到 `<0.5.0-0`，但插件仍直接读取 0.4 已移除的 `Workspace.path`。典型会话凭 `sessionIds` 仍能删除，因此此前的生命周期验收没有暴露它；但 `/sessions` 与 `/preview` 的工作区路径为空，按 cwd 判定归属的回退永远不命中，`allowedWorkspaceRoots` 在会话缺 cwd 时也失去工作区目录兜底。

### Fixed

- **DSH 0.4 工作区目录解析（兼容阻断）**：`lib/host/gateway.js` 新增 `workspaceDirectory(registry, workspace)`：优先通过 `workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)` 读取默认环境主目录（DSH 0.4 的公开替代接口），0.2/0.3 宿主回退到旧 `workspace.path`。列表行的 `workspace.path` / `workspacePath`、`inspect()`、按 cwd 的归属回退以及 `allowedWorkspaceRoots` 所用路径统一走该入口。环境记录缺失或损坏时只把目录降级为 `null`，`sessionIds` 的归属不受影响。
- **挂载冒烟在 Windows Desktop `app.asar` 布局下无法启动（验收工具）**：`scripts/verify-host-mount.mjs` 用实时的进程 `cwd` 启动 `app.asar` 内的 Host（Windows 不允许把 ASAR 内路径作为子进程工作目录）；npm/普通目录布局保持原行为。
- **`host-contract.snapshot.json#hostVersion`** 刷新为 `0.4.0-rc.2`（22 个断言名不变）。
- 版本：`package.json` / `lib/version.js` `0.3.40 → 0.3.41`；README 状态与用例数同步。

### Tests

- `test/contract.test.mjs` 新增 3 例 DSH 0.4 工作区形态（无 `Workspace.path`，仅 `defaultEnvironmentId` + `environments.mainDirectory`）：列表/详情解析、cwd 归属回退、环境不可解析时的降级。
- 15 个测试文件 / **323 例**（322 pass + 1 按需 SKIP）。

### Verified on 0.4.0-rc.2

- 全部插件测试通过；`verify-host-api --host=<installed @deepseek-ai/dsh>` **22/22**；隔离真实 Host 的挂载冒烟 **2/2**（插件激活，`/state` 200，`v0.3.41`，`connectionFence=true`）。
- 当前桌面 profile 中以本地 link 安装修复版：`list_bundles` 无 `incompatible-version`，`list_plugins` 的 `include:conversation-recycle-bin` 为 `active`；会话菜单（order 500）、详情头部（order 100）、设置页（order 1300）、全局 overlay 四个 Client 槽位均为 `active`。

## [0.3.40] — 2026-12-27

针对**最新版桌面端 / 网页端**（本机桌面 `resources/app.asar`、Windows stable feed、npm `next` 均为 **0.4.0-rc.1**，12-26 发布；npm `latest` 仍为 0.3.0-rc.5，`alpha=0.4.0-alpha.3`）的复查落地。本轮发现并修复 1 个**阻断级**缺陷：`engines.dsh` 上界是 `<0.4.0-0`，0.4.0-rc.1 的 Host 据此**跳过加载整个插件**（`skipping profile bundle "dsh-conversation-recycle-bin" … incompatible`），桌面端与网页端的所有插件路由 404、UI 入口消失。放宽上界后，在隔离的 0.4.0-rc.1 网页 Host 上完成全部运行态验收（Host 契约 22/22、真实挂载 2/2、运行态契约 6/6、API 全生命周期 28 项、运行中会话软删/恢复与硬删/purge、真实灵枢记忆库级联 13/13、DOM 菜单/面板/头部入口/设置区/自动归档），桌面端 `app.asar` 静态契约 22/22。

### Fixed

- **`engines.dsh` 不包含 0.4 线，导致 0.4.0-rc.1 的 Host 跳过加载插件（阻断，桌面端 + 网页端）**：`package.json#engines.dsh` 为 `>=0.2.1-rc.2 <0.4.0-0`。在 0.4.0-rc.1 上，Host 打印 `skipping profile bundle "dsh-conversation-recycle-bin": Error: Plugin dsh-conversation-recycle-bin@0.3.39 is incompatible with dsh 0.4.0-rc.1: requirements {"engines.dsh":">=0.2.1-rc.2 <0.4.0-0"}`，不加载该 bundle；结果桌面端真实端口 `/conversation-recycle-bin/api/state` 404（与未知路由同码）、隔离网页端 `verify-host-mount` 激活通过但 `/state` 404、`/sessions` 0 行、所有删除入口消失。修复：上界放宽为 `<0.5.0-0`（`0.2.x` / `0.3.x` / `0.4.x` 三条线已回归）。修复前实测的隔离网页端「5 行会话 → 0 行」与 428 确认失败都是该缺陷的下游表现；修复后全部通过。
- **`verify-host-api` 的回归测试线还停在 `0.2` / `0.3`（低，验收工具）**：`REGRESSION_TESTED_HOST_LINES` 加入 `'0.4'`；`test/host-probe.test.mjs` 新增 1 例回归（`0.4` 在测试线内、上界为 `<0.5.0-0` 且旧的 `<0.4.0-0` 已移除）。
- **`host-contract.snapshot.json#hostVersion` 刷新为 `0.4.0-rc.1`（低，元数据）**：`verify-host-api --write-snapshot` 在 0.4.0-rc.1 桌面宿主上重写，22 个断言名不变；`--snapshot` 自校验通过。
- 版本：`package.json` / `lib/version.js` `0.3.39 → 0.3.40`；README 的 `engines.dsh` 说明、测试用例数（319 → 320）与「已知限制」第 1/17 条更新；`AUDIT-INDEX.md` 与新增的 `AUDIT-2026-12-27-desktop-web.md` 记录本轮 0.4.0-rc.1 快照。

### Verified on 0.4.0-rc.1

- 版本基线（2026-12-27）：桌面 `app.asar` 内 `@deepseek-ai/dsh-desktop-runtime 0.4.0-rc.1`（内置 Cordis **4.3.0**，Host 进程 pid 19944，端口 **7556**，12-26 更新）；Windows stable feed `0.4.0-rc.1`（releaseDate `2026-12-26T16:15:14.778Z`）；npm `next=0.4.0-rc.1`、`latest=0.3.0-rc.5`、`alpha=0.4.0-alpha.3`。网页端用 `npm install @deepseek-ai/dsh@0.4.0-rc.1`（666 包）到 `test/.tmp/host040`，隔离 `DSH_HOME=test/.tmp/home040`，`dsh web --no-open --port 18187`。
- 0.3.0-rc.5 → 0.4.0-rc.1 是大改版（391 包，395 个包有差异）：`dsh-session-persistence-jsonl` 引入格式目录（v0..v4 迁移）与删除预留/写租约，`dsh-workspace` 新增 `deleteSession`（永久删除并级联子代理/旁路会话），`dsh-base` / `dsh-web-app` 新增 `session-search-sqlite`、`session-environment`、`auxiliary-model` 等，`cordis` 4.2.1 → **4.3.0**，客户端大量包改版。**插件依赖的公开契约面仍兼容**：`verify-host-api` 22/22（唯一失败项是 engines，放宽后全绿），四个 Slot 仍被贡献，`webServer` 前缀路由与 `handler(req,res,peer?)` 不变，`connection.admit` 不变，archive 事件仍发布，projection 版本仍为 7。
- 0.4 物理格式观察：zstd 会话日志要求**首帧只含一行 header**（`assertZstdHeaderFrame`），后续事件另起帧；单帧整文件会被 Host 当作损坏日志过滤（夹具需两帧写入，插件恢复时是原样搬移日志，不受影响）。0.4 Host 自带 `workspaceRegistry.deleteSession`，但 stock Web/桌面 UI 没有调用方，插件仍走自己的可逆移动式删除，实测无冲突。
- 桌面端：`npm run check` 10/10；`npm test` 15 文件 / **320 例**（319 pass + 1 按需 SKIP）；`npm run check:host-api` **22/22**（app.asar 直接读取，0.4.0-rc.1 / Cordis 4.3.0）；`--snapshot` 自校验通过。**未重启桌面应用**（用户长期约束）。
- 桌面端就地生效（未重启应用）：修复 `engines.dsh` 后 `plugin_manager list_bundles` 中本插件 0.3.40 无 `incompatible-version` 错误；调用 `plugin_manager set_bundle { target: 'dsh-conversation-recycle-bin', enabled: true }` 返回 `application:"applied"`、`changed:false`（HMR `reconcileProfile` 就地重算），随后 `list_plugins` 出现 `include:conversation-recycle-bin` `enabled:true, fiberPhase:"active"`（316 → 318，同批 `include:turn-recovery` 也恢复 active）；7556 端口 `/conversation-recycle-bin/api/state` 由 404 变为 401（已挂载、被认证层挡住），未知路径仍 404、`/` 401。
- 隔离网页端：放宽 engines 后 `verify-host-mount` 2/2（`v0.3.40 connectionFence=true`）、`verify-host-contract --token` 6/6（`foreignVersion 0, malformed 0`）、`verify-host-api --host=<npm 根|dsh 包目录>` 均 22/22。启动无 `did not activate`、无 `session list unavailable`。
- API 全生命周期 28/28：5 个合成会话（v4 两帧 zstd 日志 + v7 检查点）`/sessions` 5 行、A/B/D 标题来自投影、C/E 无检查点 `absent:2 malformed:0`；A 软删（日志留盘、`archived:true`、trash `mode:soft daysLeft:30`）→恢复；B 硬删→confirm→`DELETE` purge（目录+检查点清除）；C+E 批删（`phrase:'2'`，错句 400，正确 200，逐条恢复）；审计 8 条 `malformed:0`；D 未动。
- 运行中会话（0.4 写租约下）：启动页创建的空白会话 `live:true`，软删 18ms → 回收站 → 恢复；硬删 27ms → 目录移走 → confirm + purge 清空，宿主无报错，插件日志无异常。
- 真实灵枢记忆库级联 13/13：schema 2 `_index.json`（n1/n2 属 E、n3 protected、n4 属 C 且 `depends_on:['n1']`）；preview `total=2 protected=1`；带记忆硬删后 live 索引只剩 n3/n4、n4 引用被剥离、n1/n2 内容文件移出、n3 保留；trash `memory:2`；恢复后 4 节点、内容与引用完整还原。
- DOM 级（headless Edge 159.0.4402.78 + CDP）三轮：侧栏渲染 5 行（A/D 标题正确）；真实悬停 A → 行内「会话“…的操作”」→ 菜单含 `删除对话…` → 对话框显示标题/大小/两种模式/记忆开关与记忆状态；取消关闭；头部 `aria-label="删除对话"` 按钮出现；设置 → `对话删除` 面板完整渲染（自动归档状态、记忆适配器本地化、限制与回收站空态）；ack(on) 后点原生 `归档会话` → 自动入站 `origin:auto-archive, hold:auto-archive, daysLeft:null`，恢复后取消归档；控制台 0 错误。
- 未重启桌面端导致的验证边界：桌面 Host 已就地加载并经 `list_plugins` active + 端口 404→401 确认，但桌面侧无带 cookie E2E / 窗口 DOM；0.5.x 未验证；真实壁纸/玻璃主题像素截图、双 Host 共享 `DSH_HOME` 并发写继承上一轮「未验证」。

## [0.3.39] — 2026-12-24

针对**最新版桌面端 / 网页端**（本机桌面 `resources/app.asar`、Windows stable feed、npm `next` 均为 **0.3.0-rc.5**；npm `latest` 仍为 0.3.0-rc.4）的复查落地。**插件运行时在 rc.5 上未发现新缺陷**：Host 契约 22/22、真实挂载 2/2、运行态契约 6/6、隔离 rc.5 网页端 API 全生命周期、运行中会话软删/恢复、真实灵枢记忆库级联 10/10、DOM 级菜单/面板/头部入口/设置页/自动归档钩子全部通过，插件控制台 0 错误。本版只做 **rc.5 基线登记**（快照刷新与文档落地），不改插件运行时代码。

### Changed

- **`host-contract.snapshot.json#hostVersion` 刷新为 `0.3.0-rc.5`（低，元数据）**：用 `node scripts/verify-host-api.mjs --write-snapshot=host-contract.snapshot.json` 在 rc.5 桌面宿主上重写，22 个断言名不变；`--snapshot=host-contract.snapshot.json` 自校验通过。此前停留在 `0.3.0-rc.4`，只影响“上次在哪个宿主上证明过”的披露，不影响断言执行。
- 版本：`package.json` / `lib/version.js` `0.3.38 → 0.3.39`；`AUDIT-INDEX.md` 与新增的 `AUDIT-2026-12-24-desktop-web.md` 记录本轮 rc.5 快照。

### Verified on 0.3.0-rc.5

- 版本基线（2026-12-24）：桌面 `app.asar` 内 `@deepseek-ai/dsh-desktop-runtime 0.3.0-rc.5`（Cordis 4.2.1，进程 44944，端口 9988，12-23 更新）；Windows stable feed `0.3.0-rc.5`（releaseDate 2026-12-23T08:50:19Z）；npm `next=0.3.0-rc.5`、`latest=0.3.0-rc.4`；GitHub `master=3cb0462`（v0.3.38）= 本地 HEAD = npm latest，无新提交。
- rc.4 → rc.5 逐文件哈希对比（npm 树 388 包）：插件依赖的关键 Host 包（`dsh-host-webserver`、`dsh-session-persistence-jsonl`、`dsh-session-query-sqlite`、`dsh-session-projection`/`-cache`、`dsh-workspace`、`dsh-api-session-controller`、`dsh-api-workspace-controller`、`dsh-client-modules` 的模块系统）内容一致，只有版本字符串；实际改动仅 `dsh-tool-pwsh`（`description` 可选）、`dsh-client-ui-tool`（shell 状态行）、`dsh-cua-windows` 原生二进制及构建戳，未触及插件依赖面。桌面 `app.asar` rc.5 与 npm rc.5 的关键 Host 包 lib 字节一致。
- 桌面端：`npm run check` 通过（语法 + manifest 10/10）；`npm run check:host-api` **22/22**（默认读 app.asar 的 rc.5）；`--snapshot` 自校验通过；9988 真实端口 `/conversation-recycle-bin/api/state` 401、未知路径 404、`/` 401。**未重启桌面应用**（用户长期约束），桌面侧无带 cookie 的 E2E 与窗口 DOM。
- 网页端：`npm i @deepseek-ai/dsh@0.3.0-rc.5` 隔离安装，`DSH_HOME=test/.tmp/home035`，`dsh web --no-open --port 18186`；启动有 `API registered` + `archive hook subscribed`，stderr 无插件异常；`verify-host-mount` 2/2；`verify-host-contract --token` 6/6；`verify-host-api --host=<npm 根>` 22/22。
- API 全生命周期：5 个合成会话（v7 检查点 + 无检查点）列表与诊断 `total=5 absent=2 foreignVersion=0 malformed=0`；3 次 preview 无检查点会话不推高 `absent`；A 软删（日志留盘、workspace 归档、回收站 `daysLeft:30`）→恢复；B 硬删→trash confirm→`DELETE` purge→检查点清理；C+E 批删（`phrase:'2'`，错句 400，正确句 200，逐条恢复）；审计 10 条、`malformed:0`；运行中空白会话软删/恢复 4/4；D 未动。
- 真实灵枢记忆库级联（10/10）：schema 2 的 `.dsh-memory/data/mdcg`（2 可删 + 1 protected + 1 引用节点）；preview `total=2 protected=1`；带记忆硬删后 live 索引仅剩 protected 与引用节点、引用被剥离、内容文件移出；trash 记录 `memory:2`；恢复后节点/内容/引用完整还原。
- DOM 级（headless Edge 159.0.4402.78 + CDP）：关闭首启弹层后真实悬停行 → 行内「会话“…的操作”」→ 菜单含 `删除对话…` → 面板显示标题/大小/两种模式/记忆开关与「未检测到与对话关联的记忆存储。」；点删除 → `已删除 1 个对话；移入回收站的记忆条目 0 条。` → 行消失、`/trash` 有 `mode:soft` 条目、审计 `delete/soft/web-ui`；头部 `删除对话` 按钮打开同一面板；设置页 `对话删除` 显示归档自动清理状态、记忆适配器本地化（无 ENOENT）、限流与回收站条目；自动归档 ack(on) 后点 `归档会话` → 自动入站 `origin:auto-archive, hold:auto-archive, daysLeft:null`，恢复后归档标记清除；控制台 0 条插件错误/警告。
- 半透明主题回归（issue #1）：`.dc-backdrop` 计算样式 `blur(6px)`；overlay token 覆写为 25% 白后对话框底色仍为不透明 `rgb(250,250,250)`，渐变层仅叠色。

### Not verified in this release

- 桌面端带 cookie 的 E2E / 桌面窗口 DOM（未重启应用；桌面壳 launch URL 不对外泄漏凭据）。
- 真实壁纸/玻璃主题的像素级截图（issue #1 仍只是计算样式与 token 覆写验证）。
- 双 Host 共享 `DSH_HOME` 并发写、低磁盘/杀软占用下的 purge 事务恢复。

## [0.3.38] — 2026-12-21

针对**最新版桌面端 / 网页端**（`@deepseek-ai/dsh-desktop` / `dsh-desktop-runtime`、本机桌面 `resources/app.asar`、Windows stable feed、npm `latest`/`next` 均为 **0.3.0-rc.4**）的复查落地。**插件运行时在两端的 rc.4 上未发现新缺陷**：静态契约 22/22、真实挂载 2/2、运行态契约 6/6、隔离 rc.4 网页端 API 全生命周期 37/37、DOM 级入口与自动归档、运行中会话软删、真实灵枢记忆库级联 10/10 全部通过。本版修的是复查中在**网页端 npm 安装树**上复现的两处**自检验收工具缺陷**。

### Fixed

- **`verify-host-api` 读不懂 npm/hoisted 网页端宿主树（中，验收工具；网页端）**：`npm i @deepseek-ai/dsh@0.3.0-rc.4` 的目录结构是「安装根 `package.json`（profile 私有清单）+ `node_modules/@deepseek-ai/dsh/package.json`（Host 清单）+ 同层 hoisted 的其余 `@deepseek-ai/*` 包」。旧探针只按 `dsh/package.json` 或安装根 `package.json` 取 Host 版本，并按相对于所选目录的 `node_modules/@deepseek-ai/<包>` 找兄弟包：
  - `--host=<npm 安装根>`：把根目录的 `package.json`（例如 `{"name":"host034"}`）当成 Host 清单，打印 `WARN host host034 is outside the regression-tested 0.2 / 0.3 line(s)` 并 **SKIP `plugin engines.dsh admits the installed host`**，22 条断言里 2 条没有真正执行；
  - `--host=<.../node_modules/@deepseek-ai/dsh>` 或 `--host=<.../node_modules/@deepseek-ai>`：兄弟包在 hoisted 根而不在所选目录下，**10 条断言假红为 `package missing`**（含 `plugin projection version matches the Host checkpoint spec — host null vs plugin 7`）。
  新增 `scripts/host-layout.mjs`：`normalizeHostArg()` 接受 npm 安装根、`@deepseek-ai` scope 目录、`@deepseek-ai/dsh` 包目录，统一归一化到含 `node_modules/@deepseek-ai/dsh-host-webserver` 的 hoisted 根；`HOST_MANIFEST_CANDIDATES` / `isHostManifest()` 只接受包名为 `@deepseek-ai/dsh` / `dsh-desktop` / `dsh-desktop-runtime` 的清单。`verify-host-api` 的 `probeHost()` / `openHost()` / `main()` 全部改用共享解析；三种 `--host` 写法现在都打印 `@deepseek-ai/dsh 0.3.0-rc.4` 并 22/22 全过。桌面 asar / `resources/app` 的默认行为不变（`dsh/package.json` 仍最先读取）。
- **`host-contract.snapshot.json` 的 `hostVersion` 停留在 `0.3.0-rc.3`（低，元数据）**：用 `--write-snapshot` 在 rc.4 桌面宿主上刷新为 `0.3.0-rc.4`（22 个断言名不变），自校验通过。

### Tests

- 新增 `probe: an npm-installed web Host tree resolves through its hoisted scope`（`test/host-probe.test.mjs`）：真实临时目录构造 npm 布局，断言三种 `--host` 写法都归一到安装根、`isHostManifest` 拒绝安装根的私有 `package.json`、独立桌面包目录保持不变。
- 新增 `probe: verify-host-api reads the Host manifest, not the install-root package.json`：钉住探针对 `host-layout.mjs` 的接线，防止回流到只读 `dsh/package.json` + `package.json`。
- 合计 317 → **319 例**（15 个测试文件）。

### Verified on 0.3.0-rc.4

- 版本基线（2026-12-21）：桌面 `resources/app.asar` 内 `@deepseek-ai/dsh-desktop-runtime 0.3.0-rc.4`（Cordis 4.2.1，进程 31288，端口 12530）；Windows stable feed 与 npm `latest`/`next` 均为 `0.3.0-rc.4`；GitHub `master = abf5150`（v0.3.37，npm latest 0.3.37）无更新。与 rc.3 的 npm 树逐文件哈希对比：Host 侧关键包（webserver / session-persistence-jsonl / session-query-sqlite / session-projection(-cache) / workspace / api-session-controller / api-workspace-controller）内容一致，只有版本号字符串变化；客户端包的实际改动只有构建版本字符串与 `dsh-client-ui-tool`/`dsh-tool-bash` 的 bash `description` 可选处理，未触及插件依赖面。
- 桌面端：`npm run check` 通过（语法 + manifest 10/10）；`npm run check:host-api` **22/22**（默认读 app.asar 的 rc.4）；`check:host-api --snapshot=host-contract.snapshot.json` 通过；桌面 12530 真实端口 `/conversation-recycle-bin/api/state` 与未知插件路径均 401（前缀已注册、被认证层挡住），未知路径 404。**未重启桌面应用**（用户长期约束）；桌面侧未做带 cookie 的 E2E 与 DOM，客户端证据来自同一 `client.js` 在 rc.4 网页端的 DOM 实测；另外逐文件核对桌面 app.asar 与 npm rc.4：Host 侧关键包 lib 字节一致（客户端仅 CSS module 哈希与构建戳不同）。
- 网页端：`npm i @deepseek-ai/dsh@0.3.0-rc.4` 隔离安装，`DSH_HOME=test/.tmp/home034`，`dsh web --no-open --port 18185`。启动日志有 `API registered` + `archive hook subscribed`，stderr 0 字节（仅一批错误确认请求留下的 `E_CONFIRM_PHRASE` 日志）；`verify-host-mount` 2/2；`verify-host-contract --token` 6/6；`verify-host-api --host=<npm 根>` 22/22。
- API 全生命周期（37/37）：5 个合成会话（A/B/D 有 v7 检查点，C/E 无检查点）列表与诊断 `total=5 absent=2 foreignVersion=0 malformed=0`；连续 3 次 preview C 不推高 `absent`；A 软删→回收站（`daysLeft:30`、canRestore/canPurge、日志留盘、workspace archived）→恢复；B 硬删→会话目录移出→trash confirm→`DELETE` purge→检查点清理；C+E 批删（`phrase='2'`，错句 400 E_CONFIRM_PHRASE，正确句 200，逐条恢复）；审计 8 条 `malformed:0`、source `web-ui`；D 未动。另：运行中空白会话软删/恢复通过（预览 events:3, 354 B）。
- 真实灵枢记忆库级联（10/10）：在隔离 home 写入 schema 2 的 `.dsh-memory/data/mdcg`（2 个可删节点 + 1 个 protected + 1 个引用节点）；preview 计数 2 / protected 1；带记忆硬删后 live 索引仅剩 protected 与引用节点（引用被剥离）、内容文件移出；trash 记录 memory 2；恢复后节点、内容与引用完整还原。
- DOM 级（headless Edge 159.0.4402.72 + CDP）：关闭首启弹层后真实悬停会话行 → 行内出现「会话“…的操作”」→ 菜单含插件 `删除对话…` → 面板显示标题/大小/模式/记忆开关与本地化「未检测到与对话关联的记忆存储。」；点删除 → `已删除 1 个对话；移入回收站的记忆条目 0 条。` → 侧栏行消失、`/trash` 条目出现、审计 `delete/soft/web-ui`；会话头部 `删除对话` 按钮打开同一面板并可取消；设置页侧栏 `对话删除` 区块显示归档自动清理选择、记忆适配器本地化原因（无原始 ENOENT）、限流 1/20 与回收站条目/恢复/彻底删除；自动归档 ack(on) 后点 Host 的「归档会话」→ 自动入站 `origin:auto-archive, mode:soft, hold:auto-archive, daysLeft:null`、审计 actor `system:archive-auto`，恢复后归档标记清除、侧栏行回归；全程控制台 0 条错误/警告。
- 面板样式复核（issue #1 回归）：`.dc-backdrop` 计算样式 `backdrop-filter: blur(6px)`；`--dsw-alias-bg-overlay` 覆写为 `rgba(255,255,255,0.25)`、`--dsw-alias-bg-layer-1` 为 `rgb(250,250,250)` 后对话框底色仍为不透明 `rgb(250,250,250)`，渐变层仅为 25% 白叠色。

### Not verified in this release

- 桌面端带 cookie 的 E2E / 桌面窗口 DOM（未重启应用；桌面壳 launch URL 不对外泄漏凭据）。
- 真实壁纸/玻璃主题的像素级截图（issue #1 仍只是计算样式与 token 覆写验证）。
- 0.3.0-rc.4 上双 Host 共享 `DSH_HOME` 并发写、低磁盘/杀软占用下的 purge 事务恢复。

## [0.3.37] — 2026-12-17

对**最新版桌面端 / 网页端**（`@deepseek-ai/dsh-desktop` 与 `@deepseek-ai/dsh` 均为 **0.3.0-rc.3**，Windows stable feed 与 npm `latest`/`next` 一致，内置 Cordis 4.2.1）的复查落地。源码取自 GitHub `release/0.3.36`（远端最新，master 之后 3 个提交）并与工作区同步。0.3.0-rc.3 的 Host 契约 **22/22**、隔离网页 Host 全生命周期与 DOM 级入口全部通过；本版修的是复查中仍能在 rc.3 上复现的**三个插件缺陷**（其中两个是仓库里仍开着的 issue）。基线：`npm test` 15 文件 / **317 例**（+3）、`npm run check` 通过、`npm run check:host-api` **22/22**（0.3.0-rc.3）、`check:host-mount` 通过。

### Fixed

- **单会话 `inspect()` 会推高列表诊断计数（低，诊断正确性；双载体，0.3.36 的 `absent` 计数器引入后显形）**：`gateway.diagnostics()` 的契约是「描述最后一次列表构建」。但 `inspect()`（`/preview`、`/delete` 的逐个预检都会调它）也调用 `readSessionProjection()`，而该函数对 `absent` / `foreignVersion` / `malformed` / `unreadable` 一律自增。实测隔离 rc.3 Host：`total: 5` 时对一个无检查点的空白会话连续 preview，`absent` 从 2 涨到 3、4、5、6——健康 Host 的 `/state` 报出「5 个会话里 6 个没有检查点」。现在 `readSessionProjection(sessionId, { count = true } = {})` 只在列表构建时计数，`inspect()` 传 `count: false`；4 个计数器同一规则。实测修复后 `total: 4 / absent: 2` 在连续 3 次 preview 后保持不变。
- **未安装记忆库时对话框与设置页吐出原始 ENOENT 与绝对路径，本地化文案不可达（低，双载体；GitHub #2，0.3.28 起仍在）**：`json-index-adapter.js` 的 `probe()` 把 `readIndex()` 抛出的原始错误 `message` 原样作为 `reason`，默认的 lingshu 适配器在从未安装 dsh-memory 的正常配置上因此返回 `ENOENT: no such file or directory, open '<home>/.dsh-memory/.../_index.json'`，Client 的 `adapter.reason.no-memory-store` 字典项永远轮不到。现在 `ENOENT`（索引不存在）被当作「存储不存在」，返回稳定键 `no-memory-store`；其他错误（JSON 损坏、schema 不支持、EACCES 等）仍保留真实消息并走既有脱敏。lingshu 与 generic-json 共用该工厂，一并生效。rc.3 网页端 DOM 实测删除对话框显示 `记忆存储不可用：未检测到与对话关联的记忆存储。`，`/state.memory.adapters[].reason` 为 `no-memory-store`。
- **半透明 overlay 主题下删除对话框透出正文（中低，桌面壁纸 / 玻璃主题；GitHub #1，0.3.28 起仍在）**：`.dc-dialog` 唯一底色是 `--dsw-alias-bg-overlay`，而该主题把此 token 设为半透明；遮罩 `.dc-backdrop` 也没有模糊。现在遮罩加 `backdrop-filter:blur(6px)`（含 `-webkit-` 前缀），对话框改为不透明 `background-color:var(--dsw-alias-bg-layer-1,#fff)` 打底、`background-image:linear-gradient(var(--dsw-alias-bg-overlay,#fff),var(--dsw-alias-bg-overlay,#fff))` 只做叠色；内联形态（无 overlay 席位的宿主）复位 `backdrop-filter:none`，不模糊页面。无头 Edge DOM 计算样式实测：遮罩 `backdrop-filter: blur(6px)`；把 dialog 上的 overlay token 覆写为 `rgba(255,255,255,0.25)` 后底色仍为不透明的 `rgb(250, 250, 250)`，渐变层才是 25% 白叠色。

### Tests

- 新增 `gateway: inspecting one session does not inflate the list diagnostics`（`test/contract.test.mjs`）：覆盖 `absent` 与 `foreignVersion` 两条路径，断言 `inspect()` 前后 `diagnostics()` 完全不变。
- 新增 `memory adapters: a missing index is a stable no-memory-store reason, not a raw ENOENT (issue #2)`（`test/memory.test.mjs`）：lingshu 与 generic-json 两个预设对缺失索引都返回稳定键且不携带路径。
- 新增 `client: the dialog stays opaque over translucent overlay themes (issue #1)`（`test/client-module.test.mjs`）：钉住遮罩模糊、内联复位、对话框不透明底 + 叠色、不得只画 overlay token。
- 改写两条脱敏用例：`state` 现在断言缺失库返回稳定键 `no-memory-store`；`preview` 的脱敏素材从「缺失库的 ENOENT」换成「存在但 JSON 损坏的库」，继续验证带路径的错误消息（保留 `nodes.json`、不泄漏用户名）。
- 合计 311 → **314 → 317** 例（+3），15 个测试文件。

### Verified on 0.3.0-rc.3

- 桌面端（`resources/app.asar`：`@deepseek-ai/dsh-desktop 0.3.0-rc.3` / `dsh-desktop-runtime 0.3.0-rc.3`）：`check:host-api` **22/22**（新增的 root 访问断言读到 Cordis **4.2.1**）；`host-contract.snapshot.json` 的 `hostVersion` 刷新为 `0.3.0-rc.3` 且 `--snapshot` 自校验通过；桌面 Host 上 `/conversation-recycle-bin/api/state` 与未知插件路径均 401（前缀已注册、被认证层挡住），未知路径 404。**未重启桌面应用**（用户长期约束），运行中的桌面 Host 仍是 22:31 启动时加载的旧模块；0.3.37 的修复通过同一 runtime 源码的 npm 载体与静态门禁验证。
- 网页端（`npm i @deepseek-ai/dsh@0.3.0-rc.3` 到隔离目录，独立 `DSH_HOME`，`dsh web --no-open --port 18184`）：`verify-host-mount` 2/2（真实 Host 激活 + `/state` 200 `v0.3.37`）；`verify-host-contract --launch` 全绿（`v0.3.37`）；API 全生命周期 26 项实质断言通过（软删 → 回收站 → 恢复 → `/sessions` 回归、硬删 → confirm → purge、批删 2 条、运行中空白会话的软删与硬删、原生归档触发 auto-archive 入站与恢复、审计 `delete/restore/purge/auto-archive-decision`、`malformed 0`）；purge 后会话目录/检查点/回收站清空。
- **网页端 DOM 级（headless Edge 159 + CDP）**：会话行真实指针悬停 → 「会话"…"的操作」→ 菜单出现插件 `删除对话…` → 面板渲染（含记忆开关与本地化提示）→ 点「删除」→ `已删除 1 个对话；…`，`/trash` 出现条目；会话头部 `删除对话` 按钮出现并打开同一面板；设置页侧栏出现 `对话删除`，区块、回收站条目与 `恢复` 按钮可见；修复后对话框文案/计算样式复核见上。浏览器控制台无插件错误或警告。
- 0.3.36 新增能力在 rc.3 上复验：`readSessionLogCwd` 能读 rc.3 新物理格式（首帧仅 header、后续事件各自成帧的 `.v4.jsonl.zstd`）；Host 实写的 v7 检查点（2 个字段 `rows.title/sessionListMetadata`）被正确读取；`absent` 只计真实缺失的检查点。

### Not verified in this release

- **桌面端带 cookie 的 E2E 与 UI DOM 未驱动**：桌面壳的 launch URL 不外泄凭据，本轮未重启应用；桌面证据是静态契约 22/22、快照自校验与真实端口的前缀挂载探测，客户端行为沿用同一份 `client.js` 在网页端（同 rc.3 runtime）的 DOM 证据。
- **真实壁纸/玻璃主题的像素级截图**：issue #1 的修复只通过无头浏览器的计算样式与 token 覆写验证，没有在真实壁纸主题里采样像素。
- **rc.3 上的记忆级联写操作**：隔离 `DSH_HOME` 没有灵枢库，`includeMemory:true` 的导出/回滚只在单元测试（fake store）中覆盖。

## [0.3.36] — 2026-12-14

在 registry 上已有 `0.3.34` / `0.3.35` 的前提下发布的增量版：本版**以 `0.3.35` 为基线**，只补它没有的两类运行时缺陷（投影诊断、外部写入检测），以及一条能发现 Cordis 4.2 `ctx.root` 问题的静态门禁；`0.3.34` 的 root 修复、宿主契约工具修复、`0.3.35` 的打包清单修复全部保留，不回退。基线：`npm test` 15 文件 / **314 例**（+3）、`npm run check` 通过、`npm run check:host-api` **22/22**（0.3.0-rc.1）、`npm run check:host-mount` 通过、`check:host-runtime` **7/7**（0.3.0-rc.1）。

### Fixed

- **没有投影检查点的会话被记成 `malformed`（中低，双载体，0.3.33 遗留）**：`readJsonFile()` 对 ENOENT 返回 `undefined`，而 `readSessionProjection()` 只把「抛出的 ENOENT」当作缺失，于是新建/导入/缓存已清空的会话每发生一次 list 重建就让 `projection.malformed` +1；`/state` 报「格式损坏」，`check:host-runtime` 第 7 项在健康 Host 上变红，真正的格式漂移被噪声掩盖。现在先判 `document === undefined` 并计入新增的 `projection.absent`；`readTitles()` 同样把缺失的 `session_projcache.json` 记为 `legacyTitles: 'absent'` 而不是 `no-version`。实测一个无检查点的会话得到 `absent 1 / malformed 0 / legacyTitles absent`，运行态 7/7。
- **外部写入检测只认 mtime 严格递增（低，数据安全边界；双载体）**：`assertNoForeignWriter()` 用 `second > first` 判断另一个 Host 是否仍在写日志。FAT、部分网络盘与 virtiofs 的时间戳粒度可达 2 s / 4 ms，同一刻度内的真实追加会被漏检并把正在写的日志搬走。现在 `latestWrite()` 返回 `{ mtimeMs, bytes }`，**mtime 前进或总字节数变化**任一成立即拒绝移动；错误详情仍带 `lastWriteAt`。测试用 `utimes` 把 mtime 钉回原值后写入，专门验证 size 信号，消除了在粗粒度文件系统上的抖动。
- **静态门禁看不到 `ctx.root`（中，验收工具）**：`0.3.34` 已把运行时 `rootOf()` 改为优先读 `Symbol.for('cordis.root')` 并兜底 `ctx.root`，但 `verify-host-api` 没有任何断言覆盖这条路径——同一个回归再出现仍会全绿。新增 `plugin root access matches the Host cordis generation`：当 Host 的 Cordis ≥ 4.2 时，要求插件源码存在真实的 `ctx[Symbol.for('cordis.root')]` 访问，且每一处 `ctx.root` 读取都在 `try/catch` 内；注释与字符串里的 `ctx.root` 不计入（带掩码扫描），并用「helper 存在但调用点裸读」的样本自证会变红。断言数 21 → 22，`host-contract.snapshot.json` 同步。
- **真实 Host 挂载没有自动化冒烟（中，验收工具）**：新增 `scripts/verify-host-mount.mjs` 与 `test/mount-smoke.test.mjs`：临时写 web profile、把插件挂成 bundle、隔离 `DSH_HOME`、`--no-open --port 0` 启动真实 Host，断言启动日志没有 “did not activate” 且 `/conversation-recycle-bin/api/state` 返回 200。它不进默认 CI（需要安装 Host，0.3.0 还要求 Node ^24.22.3），通过 `npm run check:host-mount -- --host=<dsh 包目录>` 或 `DSH_MOUNT_HOST` / `DSH_MOUNT_NODE` 启用。把 `slotFor` 改回裸 `ctx.root` 后该冒烟会红（`1 entry did not activate` + `/state` 404），证明它确实能抓住 0.3.32 那类回归。
- **测试清理在 virtiofs 上偶发 EAGAIN（低，仅测试）**：`fs.rm` 的 `maxRetries` 只覆盖 EBUSY/ENOTEMPTY/EPERM 等，容器文件系统会把 `rmdir` 的瞬时 `EAGAIN` 直接抛出，导致 `api.test.mjs` 偶发红。`makeTempHome().cleanup()` 现在对 `EAGAIN` 做最多 8 次退避重试。

### Packaging

- **`AUDIT-*.md` 从发布包中排除（低，发布物；信息泄露面）**：`AUDIT-*.md` 是历史快照，正文含本机绝对路径（`D:\Users\…`）、账号名与端口，此前被 `files` 白名单一并打进 tarball。现在 `files` 中移除 `AUDIT-*.md`（仓库没有 `.npmignore`，`files` 就是权威 allowlist），`npm pack` 后 AUDIT 文件数为 0；仓库内仍保留这些快照。新增用例 `manifest: AUDIT snapshots stay out of the published tarball`，把 `coveredBy()` 抽成可复用判定，防止有人把它加回清单。

### Tests

- 新增 1 例：`gateway: a session without a projection checkpoint is absent, not malformed`；扩写 1 例（v7 标题用例增加 `legacyTitles/absent/malformed` 断言）。
- 新增 1 例：`manifest: AUDIT snapshots stay out of the published tarball`（发布清单不得覆盖 `AUDIT-*.md`）。
- 新增 `test/mount-smoke.test.mjs`（1 例，默认 SKIP，真实 Host 下执行）；测试文件 14 → 15，用例 311 → 314。

### Verified on 0.3.0-rc.1

- `npm run check:host-api --host=<dsh 0.3.0-rc.1> --snapshot=host-contract.snapshot.json`：22/22，`plugin root access` 读到 `cordis 4.2.0` 并通过；把调用点改回裸 `ctx.root` 后该项变红。
- `npm run check:host-mount --host=<dsh 0.3.0-rc.1> --node=<node 24.22.3>`：激活与 `/state` 两项通过。
- 隔离网页 Host（同一 0.3.0-rc.1）：`check:host-runtime` 7/7（`absent 1`）；软删 → 回收站 → 恢复 → 回列表、硬删 → 回收站 → 彻底删除 → 回收站清空，12/12 步通过。
- `npm test` 连续 3 次 15/15 文件通过。

### Not verified in this release

- 桌面端 Electron 真机 E2E 未执行（沙箱为 Linux）；桌面正式版同为 `0.3.0-rc.1`、同一 Cordis 4.2 与 Host 运行时，P0 的运行时修复已在 `0.3.34` 发布并被本版保留，但本版新增的挂载冒烟只在 npm 网页 Host 上跑过。
- 双 Host 共享 `DSH_HOME` 的并发写入仍属静态推断；本版只把检测信号从 mtime 扩到 size，未新增并发载体实测。

## [0.3.35] — 2026-12-13

修 `0.3.34` 的**发布物缺陷**：安装后的包跑不了 `npm test`。

### Fixed

- **`host-contract.snapshot.json` 没有进 tarball（中，发布物）**：`0.3.34` 新增的 `test/host-probe.test.mjs` 会读这个快照（断言「快照的 Host 线在 `REGRESSION_TESTED_HOST_LINES` 内」），但 `package.json#files` 从来没列过它——本地仓库里有、`npm pack` 出去就没有。后果是从 registry 装下来后 `node test/host-probe.test.mjs` 直接 `ENOENT`，进而 `npm test` 红，而本地全绿，属于「发布物与仓库不一致」这一类最难自查的缺陷。已把 `host-contract.snapshot.json` 加进 `files`，并在解包后的 tarball 里跑完整套件验证。

### Not verified in this release

- 上一版 `0.3.34` 的代码内容没有问题（release 说明、CHANGELOG、AUDIT 与 `0.3.34` 的可执行部分全部有效），缺的只是发布清单里的一行；`0.3.34` 仍在 registry 上，未撤回。

## [0.3.34] — 2026-12-13

对**最新版桌面端 / 网页端**（`@deepseek-ai/dsh-desktop` 与 `@deepseek-ai/dsh` 均为 **0.3.0-rc.1**，Windows stable feed 与 npm `next` 一致）复查后的落地。基线：`npm test` **14 文件 / 311 例**（+10）、`npm run check` 30 文件语法 + manifest 9/9、`npm run check:host-api` **21/21**（0.3.0-rc.1）。

0.3.0-rc.1 对插件是**兼容**的：Host 契约 21 项全绿，隔离网页 Host 上 `preview → 软删 → 回收站 → 恢复`、`硬删 → confirm → purge`、审计、`/sessions` 与 v7 projection checkpoint 的标题解析全部实测通过，客户端组合 bundle 在 Host 上返回 200（3.8 MB）；headless Edge + CDP 的真实 DOM 里，会话行菜单确实渲染出 `删除对话…`，面板与确认删除也走通。本版修的是**复查工具自己**的假红，以及一处只在下一版 Host 才会显形的真实缺陷。

### Fixed

- **Cordis ≥ 4 的 root Context 只在符号上，读 `ctx.root` 会抛（高，阻断；0.3.0-rc.1 上必炸）**：`slotFor()` 用 `ctx?.root` 给路由槽/归档钩子槽分主。Cordis **4.2.0**（0.3.0-rc.1 内置）的 Context Proxy 对任何未 `inject` 的普通属性抛 `cannot get property "root" without inject`，而 `apply()` 在 `ctx.effect()` 里调它——异常发生在 `webServer.register()` **之前**，插件报「registered」都没机会打，表现为「装了但没有任何路由」。现在 `rootOf(ctx)` 先读 `Symbol.for('cordis.root')`（Cordis ≥4 的公开位置），再把旧 Host 的 `ctx.root` 作为兜底，两次读取都在 `try` 里，未知形状退化为 process-wide 槽而不是让 `apply` 失败。新增 1 例（`boot: a cordis >= 4 context publishes its root behind a symbol, not \`ctx.root\``）用带 guard 的 Proxy 复现该 trap：先断言 fixture 本身会抛 `without inject`，再断言两个 app 各自注册路由、A 的清理不影响 B。**这条改动在本轮审计开始前已在工作区**，本轮确认它就是 0.3.0-rc.1 上「插件能挂载」的原因，并随本版一起发布。
- **`verify-host-api` 把 0.3.0 的 WebSocket-upgrade handler 当成 HTTP 契约漂移（中，验收工具；双载体）**：0.3.0 新增 `WebUpgradeRoute.handler(req, socket, head, peer?)`——**四**个参数，与 `WebRoute.handler(req, res, peer?)` 同文件声明。抽取器扫全文件，于是健康的 0.3.0 被判 `FAIL webServer handler keeps the (req, res, peer?) signature`，21 项里红 1 项、退出码 1。现在断言**限定在 `WebRoute` 声明体内**（新增 `handlerParameterListsInType()`，带花括号配平，能穿透成员里的嵌套字面量），只有找不到该声明时才回退全文扫描，并在回退时用 `isUpgradeSignature()` 按形状（第二参 `socket` + 第三参 `head`）排除 upgrade 路由。新增 `handlerTypeScopeSelfTest()` 用「升级路由在后」「成员嵌套花括号」两种样本自证，并断言类型不存在时返回空。
- **`verify-host-api` 不认 `admit` 的方法简写声明（中，验收工具；双载体）**：0.3.0 的 `RpcHost.admit(request: ConnectionTrustRequest): PeerAdmission {` 既没有点号也没有冒号，而旧正则 `admit\s*[:(]\s*(?:async\s+)?\(` 让 `[:(]` 先吃掉 `(`、再要求第二个 `(`——与 0.3.33 修掉的 handler 抽取器是同一个缺陷。现在谓词抽成 `connectionAdmissionProbe()`，接受 `admit(` / `admit: (` / `.admit(` / `requestRejection(` / `requestRejection:`，并用 `(?<![\w$.])` 保持「注释里的 prose 不算证据」这一约束；新增 `connectionAdmissionSelfTest()` 以 7 个样本（含 prose、含 `readmission(`）自证。
- **回归测试线被写死成 `0.2`（低，诊断信息；双载体）**：`engines.dsh` 是开区间（写死上界会让 Host 直接抛错不加载），而警告逻辑硬编码 `hostLine !== '0.2'`，于是刚验过的 0.3.0-rc.1 被通报成「不在回归测试线内」——真出现漂移时反而看不出差别。改为 `REGRESSION_TESTED_HOST_LINES = ['0.2', '0.3']`：加线就是一次关于测试的声明，必须和产生它的那次运行一起加。
- **`host-contract.snapshot.json` 的 `hostVersion` 停在 `0.2.2-rc.5`（低，验收工具）**：快照里记的是两版之前的 Host。已用 `--write-snapshot` 重新生成，21 条断言名单不变、`hostVersion` 为 `0.3.0-rc.1`，`--snapshot` 自校验通过。
- **`readSessionLogCwd` 把日志世代写死成 `v4`（中，双载体；本轮不显形，下一版显形）**：排序谓词是 `name.includes('v4') ? 0 : name.endsWith('.zstd') ? 1 : 2`。会话目录里同时留着迁移前旧代 `.vN` 日志是 Host 格式迁移的正常产物，而崩溃恢复正是靠这个首行 `cwd` 决定日志该搬回哪个目录——一旦 Host 升到 `.v5`，旧 `.v4` 会排在它前面，恢复会把对话放回**旧目录**且不报错。现在按 `session.v<N>.jsonl` 解析出的**数字**降序，同代再让 `.zstd` 优先。

### Tests

- 新增 `test/session-log-generation.test.mjs`（4 例）：高世代压过旧世代、世代优先于压缩后缀、无版本号排最后、`cwd` 缺失的 header 被跳过。
- 新增 `test/host-probe.test.mjs`（5 例）：静态断言探测脚本声明了 `REGRESSION_TESTED_HOST_LINES`、快照的 Host 线在该列表内、警告键在该列表上而不是字面量、handler 断言限定 `WebRoute`、admission 谓词接受裸声明站点。
- 新增 `test/api.test.mjs` 的 Cordis 4 root-symbol 用例（1 例，见上）。
- 合计 301 → **311** 例（+10），14 个测试文件。

### Verified on 0.3.0-rc.1

- 桌面端（`resources/app.asar`，`@deepseek-ai/dsh-desktop-runtime 0.3.0-rc.1`）：`check:host-api` 21/21；插件在 `profiles/desktop` 仍以 junction 挂载，Host 端口上 `/conversation-recycle-bin/api/*` 返回 401（已注册，被认证层挡住）、未知路径 404。
- 网页端（隔离 `DSH_HOME` + `dsh web --port 18183`，同一 0.3.0-rc.1）：`verify-host-contract` 6/6；软删/恢复/硬删/purge 全链路 200，审计写入 `delete/restore/delete`；`/sessions` 正确解出 v7 checkpoint 里的中文标题「申请收录dsh指令记忆插件」；v4 `.jsonl.zstd` 首行 `cwd` 可读；客户端 bundle 200。
- **网页端 DOM 级（headless Edge 159 + CDP，本轮补齐）**：首启引导 → 展开工作区 → 真实指针悬停会话行 → 点 `会话"…"的操作` → 菜单里出现 `role="menuitem"` 的 **`删除对话…`** → 面板显示 `删除这个对话？`/`移入回收站（推荐）`/记忆开关 → 点 `删除` 后提示 `已删除 1 个对话；移入回收站的记忆条目 0 条。`，行消失，回读 `/trash` 与 `/audit`（`delete:web-ui`）一致。合成 `mouseover` 派发**不**触发行内按钮，必须用 `Input.dispatchMouseEvent`。

### Not verified in this release

- **桌面端带 cookie 的 E2E 与三处 UI 入口未驱动**：只证明了前缀已注册、Host 契约与运行态在同一 runtime 上成立；Electron 壳的 launch URL 不对外泄漏凭据。Tabbit CLI 报 `CLI_REGISTRATION_UNAVAILABLE`（需重启浏览器刷新注册），CUA 对 Electron 窗口的 `getWindows()` 两次各 60–120 s 未返回，进程命令行没有 `--remote-debugging-port`（加它须重启应用）。桌面端余下差异只有 Electron 壳的 cookie 注入与窗口渲染，客户端代码与 Host 与网页端同一份。
- **`0.2.3-alpha.*` 上的行为未重测**：`admit` 回退分支有 5 例单元测试（fake connection），缺的是真实 alpha 载体上的一次运行；0.3.0-rc.1 只给了 `connectionFence=true` 的运行态读数。

## [0.3.33] — 2026-12-11

对 v0.3.30 / v0.3.31 / v0.3.32 三版做桌面端 + 网页端复查后的落地。**复查结论：0.3.32 的修复本身引入了 1 条回归、留下 2 个洞、带来 3 处新风险**，本版收口。基线：`npm test` 12 文件 / **301 例**（+7）、`npm run check` 30 文件语法 + manifest 9/9、`npm run check:host-api` **21/21**（rc.5）。

新增的 8 条用例先在**未修改的 v0.3.32 worktree** 上跑过，全部变红（core 1 / api 5 / contract 2），再在修复后跑绿——不是事后补的断言。

### Fixed

- **`/sessions` 的归档标记变陈旧（中低，0.3.32 引入的真回归，双载体）**：`invalidateState()` 只丢 registry 快照，而 `buildList()` 把 `archived` 烘进了 list 行、list 缓存有 1.5 s TTL。归档/取消归档后侧栏会把它放在错的一侧。现在 `loadList()` 返回前用当前 registry 重新叠加 `archived`/`pinned`（一次 `readWorkspaceState()` + 每行 Set 查找，重建本身仍走缓存）。`known === false`（registry 读不到）时保留行内值——那是更早一次成功读的结果，比空集更准。
- **`pinned` 仍是 OR，与 `archived` 不对称（低，0.3.31 遗留）**：`inspect()` 的 `pinned` 改为与 `archived` 相同的 `known` 判定；`list()` 通过上面的叠加一并修正。
- **第三参只判键不判值（中，0.3.32 没修完）**：`admittedPeer` 曾只要含 `principal` 或 `peer` 键就放行，于是 `{ peer: { rejection: 401 } }`、`{ peer: undefined }`、`{ principal: null }` 全被当成「宿主已准入」，而同一 handler 的 owner 门对这些输入是 401。现在 `peer` 分支要求内层是对象且不含 `rejection`，`principal` 分支要求是对象。rc.5 只传两个实参，此路径当前不可达；alpha 未验证。
- **manifest 读不出来时 `/trash/confirm` 返回 500（中低，0.3.32 的新失败点）**：`trash.read()` 只把 ENOENT 归 `null`，其余 IO 错误直接抛（EACCES/EBUSY 来自索引器或杀软，EISDIR 来自损坏副本）。过去裸调用让这条路径变成 `500 E_INTERNAL`，而 `/trash` 正为同一目录渲染 Discard 按钮。现在读出异常一律按「读不出的残骸」处理：`purge` → 409 `E_TRASH_CONFLICT`，`discard` → 200。
- **令牌复用不续期（低）**：命中复用时返回原 `expiresAt`，在 TTL 尾部重试会拿到毫秒后过期的令牌，下一次 purge 报 `E_CONFIRM_EXPIRED` —— 而用户刚重新确认过。现在复用会滑动到 `now() + confirmTokenTtlMs`。
- **`/trash/confirm` 成了不限流的 fs 路由（低—中）**：0.3.32 让它从纯内存变成一次 `readFile` + 一次 `readdir`，却没接任何限流。现在它有独立窗口（120 次/分钟），**不**占用用户的删除配额——一次「彻底删除」是一次 confirm 加一次 purge，两个都收费会让正常操作减半。畸形 id 在限流之前就被 400 拒绝，不能用垃圾请求烧配额。
- **`shortPath` 的 home 判定区分大小写（低，隐私，双载体）**：`c:/users/34332`、`C:\users\34332`、`C:\Documents and Settings\bob`、`\\server\Users\bob` 都会吐出账户名。四个正则加 `i`，并补上遗留 profile 根与 UNC 两种形态。
- **配置降级对用户不可见（低）**：`requireOwnerPeer` + `retentionMode: 'purge'` 被强制降级为 `hold` 时，warning 只进 Host console，`/state` 不承载——设置页显示 `hold`，配置文件写 `purge`，无人解释。现在 `normalizeConfig` 的 warnings 传到 API 并通过 `GET /state.configWarnings` 下发。
- **`verify-host-api` 的 handler 抽取器会假红（低，验收工具）**：正则 `handler\s*[:(]` 的 `(` 分支是死代码（吃掉 `(` 后又要求一个 `(`），只有 `handler: (…) =>` 这一种声明能被解析；`const handler = (…) =>` 和方法简写 `handler(…) {}` 都是 NO MATCH，健康 Host 换个写法就被判「找不到参数表」。改为 `[=:]` + 前向否定锁（排除 `responder.handler(req, res)` 这类调用点），并新增 `handlerExtractorSelfTest()` 用六种形状自证——此前只有 `isHandlerSignature` 的自测，抽取器本身从未被自测，这正是假红漏出去的原因。
- **schema 文档漂移（低）**：`requireSameOrigin` 仍写「`dsh-app://app` 被信任」，没跟上 0.3.32 改成 `connectionFencePresent()` 的收紧。补上「仅当 connection 服务实际挂载时」的限定。

### Tests

- 新增 7 例（294 → 301）：`trash: a manifest that cannot be READ is a stranded entry, not a 500`、`security: re-using a confirmation renews it instead of handing back a nearly expired one`、`security: the confirmation route is rate limited`、`state: a config the Host silently adjusted is explained on the wire`、`gateway: invalidateState leaves no stale archive flag on a list row`、`gateway: a row stays pinned only while the registry says so`、`connection: an admitted Peer in either shape still passes`。
- 扩写 2 例：`connection: a third argument that is not a Peer is not an admission`（非法形状 6 → 12 组）、`shortPath: …`（补小写盘符、`Documents and Settings`、UNC）。

### Not verified in this release

- **`0.2.3-alpha.3` 上的一切仍未实测**（本机只有 rc.5）。`admittedPeer` 的值校验只证明 rc.5（不传第三参）不受影响；alpha 若真的传 `{ peer: { rejection } }`，本版会正确回落到闸门，但「alpha 到底传什么」仍无证据。
- **网页端本机没有该载体**：`profiles/web` 的 `dependencies` 为空、没有独立 `dsh web` 进程；本轮 6272 是桌面端 Host。网页端结论全部来自「同一份 rc.5 代码面」的静态推断。
- 桌面端真机 E2E 未执行（未启动应用、未发起删除/归档请求）；`system:retention` 的落库效果需要真实定时器到点，未验证。
- 双 Host 共享 `DSH_HOME` 的并发（`E_LOCK_BUSY` / 双写 `auto-archive.json` / 审计交错 append）仍属静态推断。

## [0.3.32] — 2026-12-04

对 v0.3.29 / v0.3.30 / v0.3.31 三个版本做桌面端 + 网页端复查后的落地。基线：`npm test` 12 文件 / **294 例**（+5）、`npm run check` 30 文件语法 + manifest 9/9、`npm run check:host-api` **21/21**（rc.5）。

### Fixed

- **第三参「非 undefined 即放行」（中高，准入 fail-open，双载体）**：`connectionRejection` 只判 `hostPeer !== undefined`，于是 `null` / `0` / `''` / `false` / `{}` / `{ rejection }` 全被当成「宿主已准入」，直接跳过 connection 闸门；同文件 `ownerPeerVerdict` 对同样输入却是 fail-closed，两道门对同一输入结论相反。现在 `admittedPeer()` 要求「非 null、是对象、不是 `{ rejection }` 分支、且含 `principal` 或 `peer` 字段」；其余一律回退到 `requestRejection` / `admit()` / 503。rc.5（只传两个实参）行为不变。
- **`/trash/confirm` 的注释在撒谎（中，双载体）**：注释自 0.3.27 起写着「先读条目，未知 trashId 直接拒绝」，实现只校验「非空字符串」，任何字符串都能换到令牌。现在先做形状校验（`isTrashId` → 400），再做存在性校验：既无可读 manifest 又不是已知残骸目录 → 404；残骸目录（manifest 不可读）只允许 `discard`（它是唯一的回收路径），`purge` 返回 409。
- **令牌上限只淘汰、不防挤占（中低，双载体）**：触顶时淘汰「最早过期」的令牌，等于让任意客户端的刷取静默作废真实用户手里的令牌，下一次彻底删除报 `E_CONFIRM_INVALID`（「未知或已使用」，而它两者都不是）。现在同一 `(trashId, action)` 复用未过期令牌，触顶时**拒绝签发**（429 `E_RATE_LIMITED`）而不是淘汰。
- **桌面端审计归属的判据（文档级，双载体）**：`PROCESS_AUDIT_SOURCE` 本身正确（桌面 Host 子进程是 Electron 二进制以 `ELECTRON_RUN_AS_NODE=1` 运行，`process.versions.electron` 有值 → `desktop-ui`），错的是 README 仍写「按请求区分、客户端发 header」。已改为一律进程判定，并写明 header 只在 `/archive-auto/ack` 里作 `claimedSource` 附注、以及「浏览器标签页打桌面 Host 也记 desktop-ui」这条已知边界。
- **`retentionMode: 'purge'` 会被 owner 门漏判（中，双载体）**：自动归档路径 `runAutoArchive(sessionId, attempt)` 不带 principal，`requireOwnerPeer: true` 时非 owner peer 归档的会话仍会在 N 天后被清扫永久删除，而 sweep 的审计把它记成 `actor: 'local-user'`。现在 `normalizeConfig` 在 `requireOwnerPeer` 与 `purge` 同时开启时强制降级为 `hold` 并给出 warning；清扫的审计 actor 改为 `system:retention`。
- **`dsh-app://app` 信任绑的是配置而不是闸门（低）**：`trustAppShell: config.requireConnection !== false` 读的是意图，不是实测的 connection 服务存在性。改为 `connectionFencePresent()`。
- **每次归档都全量失效缓存（低，性能）**：`gateway.invalidate()` 连 list 一起清，随后 `inspect()` 必须重建（`registry.list()` + 每会话一次 projection 读），而这段在跨进程 mutation 锁内。新增 `invalidateState()` 只丢 registry 快照；`inspect()` 的 `archived` 在 registry 可读时以它为准（`readWorkspaceState()` 新增 `known` 标志），不再被最多 1.5s 前的 list 快照以「OR」方式反超。
- **`globalThis` 槽位在同进程多 app 下夺权（低）**：路由与归档订阅的槽位改为按 `ctx.root` 分行（Cordis 每次 `apply` 给的是新的子 Context，按 ctx 本身分键会把一次 re-apply 认成两个 app），无 `root` 的环境回退到原来的进程级单行。
- **脱敏残余：以 home 结尾的路径吐出账户名（低）**：`shortPath('C:\Users\34332')` 曾返回 `34332`。现在这类路径返回 `<path>`；更深一层的项目路径仍保留末段（`cwd` 作副标题要用）。
- **中文文案漏出 Markdown 星号（低）**：`auto.explain` 的 `并**一直保留**` 在纯文本节点里原样显示。
- **`verify-host-api` 的门禁是子串匹配（中，验收工具）**：`/handler\(req[^)]*res[^)]*\)/` 对 `handler(req, res, peer, extraArg)` 同样 PASS，参数改名却 FAIL —— 0.3.31 的 alpha 兼容因此没有任何门禁保护。现在解析每个 `handler(...)` 的参数表并按「2 参或 3 参且第三参是 peer」判定，≥4 参直接 FAIL，并内建三段合成样本自测证明它**能**红；`connection` 断言也从「出现过 admit 这个词」改为「有成员调用或声明点」。
- **schema / README 与实现不符（低）**：`requireOwnerPeer` 的描述只列 4 条破坏性路由（实现是 5 条，含 `/archive-auto/ack`），也没有说明默认 `false`、以及 `purge` 组合会被降级；README 的用例数停在 284、`audit.source` 与 `hold` 的表述过时。

### Tests

- 新增 5 例（289 → 294）：`connection: a third argument that is not a Peer is not an admission`（6 组非法形状参数化）、`trash: a confirmation is refused up front for an entry that does not exist`（404 + 残骸目录 purge 409 / discard 200）、`boot: two app instances keep their own route slot`、`normalizeConfig: purge is downgraded to hold when the owner gate is on`、`shortPath: a path that ends at a home directory hides the account name`。
- 改写 3 例到新语义：`permanent-deletion tokens stay bounded and are never evicted`（同一 `(trashId, action)` 复用、触顶 429、首令牌不被淘汰）、`a malformed id is a 400 before any path is built`（confirm 自身 400，不再先发令牌）、`errors: …` （`E_TRASH_NOT_FOUND` 在 confirm 阶段）。

### Not verified in this release

- **`0.2.3-alpha.3` 上的一切仍未实测**（本机只有 rc.5）。0.3.31 与 0.3.32 的 alpha 收益依赖「WebServer 在调用 handler 前完成准入并传含 `principal` 的 Peer」这一前提；`verify-host-api` 现在能发现形参漂移，但仍不能证明运行时行为。
- 桌面端真机 E2E、双 Host 共享 `DSH_HOME` 的并发（`E_LOCK_BUSY` / 双写 `auto-archive.json` / 审计交错 append）仍是静态推断。
- 归档路径的缓存收益未量化（没有构造大 N 的计时用例），只保证 `invalidateState()` 不再连带丢弃 list。

## [0.3.31] — 2026-12-02

针对 **`@deepseek-ai/dsh-desktop 0.2.2-rc.5` + 隔离 rc.5 网页 Host + 最新预发布 `0.2.3-alpha.3`** 的复查修复。基线：`npm test` 12 文件 / **289 例**、`npm run check` 30 文件语法 + manifest 9/9、`npm run check:host-api` **21/21**（rc.5 / alpha.3）。

### Fixed

- **0.2.3-alpha.2/3 上除 `/state` 外全部 401（高，阻断）**：Host 的 connection 层移除了 `requestRejection`，改用 `admit()` 返回 `{ peer } | { rejection }`（官方升级指南 `connection-page-peer`）。插件的准入探测只认旧方法，于是把“有连接层”误判成“没有”，默认 `requireConnection` 直接拒绝所有会话列表/预览/删除/回收站请求。现在 `connectionFencePresent()` 同时接受 `requestRejection` 与 `admit`；alpha 的 WebServer 会在调用 handler 前完成准入并把 Peer 作为第三参数传入，插件优先使用该 Peer（在插件自己的 Context 里再调 `admit()` 会抛 `cannot get property "connection.authentication" without inject`），仅在拿不到 Peer 时回退到 `admit()`，拒绝状态映射 401/403/其他，无法识别的准入结果一律 503（fail-closed）。rc.5 路径保持不变。
- **`verify-host-api` 在 alpha 上假红（中，验收）**：WebServer 的 handler 增加了可选第三个 `peer` 参数，旧正则只认 `(req, res)`，健康 Host 被判成契约漂移。正则改为接受 `(req, res, peer?)`；同时新增断言：connection 包仍暴露 `requestRejection` 或 `admit`。

### Tests

- 新增 4 例（`api.test.mjs` 114 → 118，总 285 → 289）：仅 `admit` 的 Host 放行 `/state` 与 `/sessions`；`admit` 的 401/403/503/空对象/null 映射；`admit` 抛错 fail-closed 503；Host 已传入 Peer 时不再调用 `admit()`。
- 在真实 `0.2.3-alpha.3` 网页 Host 上复验：`check:host-api` 21/21；`/state` 200 且 `connectionFence=true`；`/sessions` 200；`preview → 软删除 → 回收站 → 恢复` 全通过，审计记录 `delete:success:web-ui` / `restore:success:web-ui`。
- rc.5 隔离网页 Host 回归同一生命周期通过，`verify-host-contract` 7/7。

## [0.3.30] — 2026-11-30

针对 **`@deepseek-ai/dsh-desktop 0.2.2-rc.5`（内含 `dsh-desktop-runtime 0.2.2-rc.5`）+ 本机隔离的 rc.5 网页 Host** 复查之后的三处修复。基线：`npm test` 12 文件 / **285 例**、`npm run check` 9/9、`npm run check:host-api` 20/20。

### Fixed

- **`/preview` 的记忆诊断把绝对路径发给客户端（中，隐私）**：记忆 store 缺失/不可用时，`memory.adapters[].reason` 与 `memory.stores[].reason` 是原始 `ENOENT: … open 'D:\…\.dsh-memory\data\mdcg\_index.json'`；`/state` 已只给 `_index.json`，`/preview` 作为成功响应却漏过了脱敏器，而客户端会把 `reason` 直接渲染到对话框/设置页。现在整个 `preview.memory` 走 `redactDetails`，只保留文件名。
- **`verify-host-contract --token` 把健康 Host 判成未验证（中，验收）**：Node 的 `fetch` 没有 cookie jar，跟随 token URL 的 303 后不会回送刚收到的 `set-cookie`，最终 `/` 必然 401 → `MOUNTED-BUT-UNVERIFIED`。现在 token 交换改成 `redirect: 'manual'`，先记 cookie，再请求 `/`。
- **自检把第三方 `/dsh-memes-api` 当控制路由（中，验收）**：该前缀只有装了 `dsh-memes` 才有；干净的官方 Web 组合上必然 404，把“控制插件没装”误报成插件失败。现在改用 stock Web dist 必带的 `/favicon.svg` 作为控制资产。

### Tests

- 新增 `/preview` 记忆 reason 脱敏用例（`api.test.mjs` 113 → 114，总 284 → 285）。
- 在真实 rc.5 网页 Host 上复验：`--token` 7/7 通过，`/favicon.svg` 200，`/preview` reason 只剩 `_index.json`。

## [0.3.29] — 2026-11-25

对 **桌面端 `@deepseek-ai/dsh-desktop 0.2.2-rc.5`（内含 `dsh-desktop-runtime 0.2.2-rc.5`）+ 插件 `v0.3.28`** 做的三方评审（架构 / 安全 / 验收）落地。基线：`npm test` 12 文件 / **284 例**、`npm run check` 9/9、`npm run check:host-api` 20/20。

两个载体在**同一个 Host 进程**里（8468 由桌面端 `dsh-desktop-host` 自己监听，本机没有独立 `dsh web`），所以下面的缺陷对桌面端与浏览器入口**同时**成立；独立双 Host 的并发面仍未实测。

### Fixed

- **连续归档时第二个会话被静默丢弃（高）**：`runAutoArchive` 用 `gateway.inspect()` 判 `archived`，而 workspace 状态是 **1.5 秒 TTL 缓存**，这条路径**从不 invalidate**。归档 A 后 1.5 秒内归档 B，B 读到的是"归档"之前的世界 → `skipped: 'not-archived'`，只留一行 `info` 日志：**没有条目、没有报错、审计无痕**。同一文件的保留期清扫在 inspect 前**有** `gateway.invalidate()`，自动路径是漏掉的那一半。现在在 `inspect` 之前无条件 invalidate（纯内存操作，不违反"监听器不得 await I/O"的契约）。
- **`trashConfirmations` 无上限、无过期清理（中）**：`cleanupConfirmations()` 清的是 DELETE 计划那份 Map，永久删除令牌这份**从不清**。`POST /trash/confirm` 对任意字符串都发 token，于是一个永远不花掉 token 的已认证客户端可以让 Host 内存单调增长（无日志、无 UI 症状，长跑的桌面端只会越来越卡）。现在有 TTL 清理 + 512 上限，且裁剪发生在插入之后，新发的 token 永不会被淘汰。
- **自动入站的"跳过"不可审计（中）**：限流（120/h）、未找到、未归档、不可读，过去都只写 `logger.info`。宿主不重放事件，所以"我归档了它，回收站里没有"事后无据可查。现在这些分支统一写 `action: 'auto-archive-skip'` 的审计记录（`actor: 'system:archive-auto'`、`title: null`）。

### Changed

- **`/archive-auto/ack` 纳入 owner-only 门禁（中）**：它不删任何东西，但它是"归档→回收站"这条自动通道的**使能开关**——开了它，之后每个被归档的会话都会从侧栏消失并挂进回收站。谁能删就必须谁能开，否则非 owner 的已认证 peer 删不了东西却能制造同样效果。
- **审计 `source` 与 `auto-archive.json` 的 `decidedBy` 不再取自客户端 header（中）**：`x-conversation-recycle-bin-surface` 是**声明**不是证明，任何已认证调用方都能从浏览器标签页发 `surface: desktop`，把每一条记录的归属改掉——而"是谁删的"正是审计存在的理由。现在一律用进程判定值，客户端的声明只作为 `claimedSource` 附记，不参与任何判断。
- **`dsh-app://app` 只在 connection 闸门存在时才被信任（低–中）**：它是一行 header，任何本机进程都能发。默认部署还有 connection cookie 兜底，但 `requireConnection: false` 的降级组合里，同源栅栏是**唯一**一道，那时再信任这个字符串等于一行 header 就能过。
- **归档订阅加了 `globalThis` 槽位与 disposer 身份守卫（低）**：与路由同款。重复 `apply` 过去会挂两份监听器（幂等能挡住重复条目，但每次归档多一次全量 `scanAll()`，且两个 attempt 互相竞争）；现在一个槽位只留一份，且被替换过的 fiber 不会拆掉别人的订阅。
- **设置页文案按保留策略分支（低，但是"文案撒谎"类）**：`hold` 模式下卡片还在承诺「{days} 天后彻底删除」，而清扫永远不会做这件事。现在默认文案改为「一直保留，只有你手动彻底删除」，只有 `retentionMode: 'purge'` 才显示带天数的版本（`auto.explainPurge` / `auto.promptBodyPurge`）。测试同时断言：purge 文案必须含 `{days}`，hold 文案必须不含。

### Added

- **`autoArchive.retentionMode`：`hold`（默认）| `purge`**。`hold` 是 0.3.25 起的语义——归档条目**永不按定时销毁**，只能手动彻底删除，UI 显示"保留"而不是倒计时（因为宿主的归档语义是"隐藏但保留日志"，把整理动作变成 N 天后的数据丢失不是一个该默认给人的行为）。`purge` 是 0.3.24 的原始承诺：按 `trashRetentionDays` 清扫，倒计时恢复真实。两种模式都**不碰会话记忆**。
- 测试 +6 例（113 in `api.test.mjs`）：陈旧缓存下连续归档、跳过可审计、令牌上限、ack 的 owner 门禁、`purge` 模式的真实倒计时与清扫、`dsh-app://app` 的双条件信任。

### 已知限制（未变）

- 实际销毁（含 `purge` 模式）仍是 `trashRetentionDays + ⌈n/20⌉×6h`（单轮 20 条、间隔 6h），文案写"约"。
- 关闭自动开关只挡**新增**，已在册条目按既定策略走完。
- **独立 `dsh web` 双 Host 并发仍未实测**（本机只有桌面端一个 Host）：`E_LOCK_BUSY`、双写 `auto-archive.json`、双 sweep 全部只能静态推断。
- 桌面端跑在本机 `dshpurge` 改造后的**解包形态**（`app.asar` 不存在），"桌面端专属症状"因此不可归因；插件依赖面（`webServer` + 两个 ctx 事件 + DSH_HOME 布局）与该形态无关。

## [0.3.28] — 2026-11-21

0.3.27 的发布物与其 CI 之间还有一处不一致：`test/api.test.mjs` 里的 foreign-writer 用例是时间竞争的，而 `npm` 的 tarball 带着它（`files` 含 `test/*.mjs`）。本版只修这一点，不改运行时行为。

### Fixed

- **`hard delete: a log being written by another instance is not moved` 是竞态**：`assertNoForeignWriter` 在 `age >= grace` 时直接 return，根本不看第二次写入；用例只给 120 ms 窗口，于是本地通过、在最慢的 runner（node 24 + windows-latest）上用 seed 好的日志早已超窗而短路——复查没跑、移动成功、`assert.rejects` 失效。自 0.3.26 的 CI run 14 起，这条一直是红的。窗口放大到 5 s（注入的 `delay` 是瞬时实现，不增加耗时），并加一条正向断言：`logger.warn` 必须出现 `waiting`，证明复查真的跑了。将来把窗口改小会在任何机器上立刻红，而不是只在慢机器上偶发。

### Verified

CI 全绿：`node 22.15 / 24.x` × `ubuntu-latest / windows-latest` 四个 job 全部 success（此前只有 `node 24.x on windows-latest` 因上述竞态失败）。本地 `npm test` 12 文件全过。

## [0.3.27] — 2026-11-20

桌面端 + 网页端审计（架构 / AppSec / 验收 三方独立评审）的落地。评审的结论是**功能面没找到跑不通的 bug，拦住发布的是验收链失效与两条声明不实**：宣称能验桌面宿主的两级门禁，一个在默认调用下指向了错的宿主（CLI 的 0.2.2-alpha.2），一个未认证就 exit 0。

### Fixed — 验收链（这两条是本次的发布阻断项）

- **`check:host-api` 默认解析读错了宿主**（`scripts/verify-host-api.mjs`）：候选只找 `resources/app.asar`，而本机该文件已被第三方工具改名成 `app.asar.dshpurge-disabled`，于是回落到 `~/.dsh/profiles/node_modules/@deepseek-ai/dsh`（CLI `0.2.2-alpha.2`），输出 9 条假漂移、exit 1；同时 `openDirectory` 的包前缀硬编码成 asar 布局的 `dsh/node_modules/...`，目录模式下必然「package missing」。现在候选顺序是 `resources/app`（解包树，Electron 实际运行的那棵）→ `app.asar` → `app.asar.dshpurge-disabled`，包前缀按实际布局探测，命中行会打印选中宿主与版本。默认调用从 9 条 FAIL 变为 **20/20 PASS**。
- **`check:host-runtime` 未认证即 exit 0**：7 条检查只跑了「已挂载」1 条，而 `ci.yml` 里根本没有这一步。现在该结果 exit **3（MOUNTED-BUT-UNVERIFIED）** 并逐条列出没跑的 6 项；确实只关心挂载时显式传 `--mounted-only` 才返回 0；CI 新增该步，用 `--allow-unreachable` 在无宿主 runner 上打印 SKIP 清单而不是假装通过。
- **快照比对是死代码**：它写在 `host === null` 的 `return 0` 之后，CI 永远走不到。现在三向校验（`missing` / `declared but never ran` / `stale`），无宿主时用脚本内的固定断言清单比对，删断言必然变红。

### Fixed — 声明与实现不符

- **`/trash` 回传原始 fs 错误**：失败条目的 `error.cause` 带着 `EPERM: … rename 'D:\…\session.jsonl' -> 'D:\…\trash\x\session'` 两条绝对路径与账号名，而客户端只渲染 `error.message`（且只对 `unreadable` 行）——零产品价值、纯泄漏。现在白名单成 `{failedStep, rolledBack}`。
- **`/sessions` 与 `/preview` 回传绝对 `cwd`**：两者都与 `/state`、`/audit` 的「宿主路径不出网」自相矛盾，`cwd` 本来就在脱敏器的 `PATH_KEYS` 里，只是这两条路由没走它。现在保留字段（选择器用它当副标题）但收敛成最后一段。
- **脱敏器在空格处截断**：`C:\Program Files\DeepSeek Harness\…` 被截成 `Program Files\…`（去头，尾巴全露）。路径规则改为允许内部空格，并用 `trimToLastSegment` 把贪婪匹配吞进去的散文还回去。
- **`requireOwnerPeer` 覆盖了读路由**：与 schema 的「destructive routes」不符，非 owner 连 `/state` 都 403，把降权变成空白面板。现在门禁只作用于 `/delete`、`/trash/restore|purge|discard`；`POST /preview` 是读，不拦。
- **`requireOwnerPeer` 在 rc.5 上是结构性无效门禁**：宿主 `connection.admit()` 只会产出 `{ principal: { kind: 'owner' } }`（`dsh-typert-protocol` 的 `PrincipalMap` 只有 `owner`），所以拿浏览器 cookie 的第二个人在插件眼里就是 owner。新增 `trustProxiedDeployment`（默认 false）：宿主报告 `allowsRemoteAuthorities` 时破坏性路由直接 403，而不是继续宣称做不到的隔离。schema、`cordis.patch.yml`、README §4.4.1 同步改写。
- **`/trash/purge`、`/trash/discard` 只有常量短语**：无单次令牌、不占限流，清空回收站等于 N 次免额请求。新增 `POST /trash/confirm` 发放绑定 `(trashId, action)` 的单次令牌（TTL 同 `confirmTokenTtlMs`），purge/discard 必须携带并计入 `maxDeletesPerMinute`。
- **auto-archive「30 天自动清理」文案与实现相反**（0.3.25 起自动条目永不随保留期清理）：`cordis.patch.yml`、`lib/core/auto-archive.js` 改写，0.3.24 的 CHANGELOG 段加取代注记。

### Fixed — 两端一致性与可观测性

- **`audit.source` 是进程常量**：桌面壳与浏览器访问同一个 Host 时都记 `desktop-ui`，「谁删的」不可答。client 现在发送 `x-conversation-recycle-bin-surface`，Host 按请求判定，缺失时退回进程级判断。
- **`activeRouteDispose` 是模块级单例**：模块被求值两次（双 fiber / 双配置根 / ESM 缓存未命中）时各自持有 `null`，第二份 `register` 会因重复路径抛错并连带杀掉归档钩子与保留期定时器。守卫挪到 `globalThis` 的进程级槽位。
- **`/state.retention.deferred` 无消费者**：回收站页现在按它渲染一条解释（自动归档条目为何还在），否则文案承诺「N 天后清理」而列表持续增长。
- **桌面更新锁的 503 被解释成「插件被禁用」**：更新安装期间 `connection/request` 回 503 无正文，现在文案包含「或正在安装桌面更新」。

### Added

- `test/crash-recovery.test.mjs`：**真实跨进程**锁语义——持锁子进程被 `SIGKILL` 后死 pid 立刻可破；活着的持锁者不被年龄破锁。此前所有「跨进程锁」用例都是同进程写字模拟。
- 六条审计回归用例（`test/api.test.mjs` 末尾）：`admit()` rejection 透传 401/403（此前整段删掉 269 用例仍全绿）、四条读路由的私有 header 门禁、失败条目的 `cause` 不出网、`cwd` 不含绝对路径、purge 令牌必须单次且绑定条目、discard 令牌不能 purge。每条都用变异验证过会红。
- `README §4.4.1`：桌面壳与网页的围栏差异表（转发器删 `origin`/`sec-fetch-site` → 桌面侧 `requireSameOrigin` 不可达），以及「私有 header 是 CSRF 围栏不是认证」、owner-only 在 rc.5 的真实边界。

### Not verified in this release

**桌面真机 E2E 仍未执行**：预览→删除→回收站→恢复→彻底删除、三处 UI 入口可见性、两个 Host 共用 `DSH_HOME` 的并发删除、kill 中断 purge 的恢复（`test/crash-recovery.test.mjs` 只覆盖锁语义，不是 purge 事务本身）、低磁盘/杀软占用。补这些需要 2717 的会话凭据（`--cookie` / `--launch`）与一只隔离的 `DSH_HOME`。

环境事实更正：本机 `resources/app.asar` **不存在**，实际运行的是解包树 `resources/app`（`app.asar.dshpurge-disabled` 209,083,008 B）；`dsh-purge` 1.7.20 于 2026-11-20T12:50:39Z 重新 apply 过，`main.js` 相对 `.dshpurge.bak` 有 5 个 hunk（+19/−6，含关闭 host 崩溃上报与接管 win32 更新交接）。0.3.26 里「宿主 asar 是 stock rc.5、reapply-failed 目录存在」的注记与磁盘现状不符——该目录已不存在。

## [0.3.26] — 2026-11-19

宿主升到 **0.2.2-rc.5**（`dshBuildCommit 3f85d88`），三方复审判定：**rc.3→rc.5 没有与插件相关的破坏性变更**，授权主链完好（`requireOwnerPeer` 在 rc.5 的真实 `PeerAdmission` 上实测 200）、插件在 3080 上真实挂载（`GET /api/state` 返回插件自有 JSON 信封）。

这一版修的是 **0.3.25 自己没收口的边缘**——其中三条是那一轮的修法带来的新问题，一条是门禁变成了假门禁。

### Fixed

- **陈旧 cleanup 会删掉在册路由（0.3.25 幂等修法的副作用）**：宿主 `webServer.register` 返回的 disposer 是 `table.delete(route.path)`——**按路径删，不认句柄身份**。0.3.25 让第二次 `apply` 先释放旧句柄再注册，于是旧 fiber 稍后的 cleanup 会把**新**注册的路由删掉：整个 API 404、无任何异常日志，用户只看到空白面板。cleanup 现在先判身份（`activeRouteDispose !== dispose` 直接 return）。三方各自用假宿主精确复刻 rc.5 语义独立复现了同一序列（`apply`→`apply` 不抛 `routes=1` → 跑旧 cleanup `routes=0`）。
- **自动归档条目的倒计时是假承诺**：0.3.25 让清扫永不 retire `origin:'auto-archive'` 的条目（宿主的 archive 语义是「隐藏但保留日志」），但 `serializeEntry` 仍在发 `daysLeft/expiresAt`，客户端照旧渲染「N 天后自动清理」。现在这类条目返回 `daysLeft:null, expiresAt:null, hold:'auto-archive'`，客户端渲染「保留到你手动删除（归档条目不会自动过期）」。方向与 0.3.24 修过的「倒计时撒谎」相反，落在隐私承诺上。
- **`/sessions`、`/trash`、`/audit` 也要求私有 header**：0.3.25 只补了 `/state`。在 `requireConnection:false` 的组合里，本机任意进程原本可读到会话标题、被删标题、审计尾部。校验现在提到 GET 分派之前统一执行。
- **`verify-host-contract` 的两处请求补上私有 header**：0.3.25 的 `/state` 门禁把它自己的认证路径打死了——带 cookie 时拿 403 并 `exit≠0`，于是「升级后自检可用」这个卖点只在无凭据路径成立。
- **僵死锁用例不可能失败**：0.3.25 把阈值从 10 个窗口降到 1 个（20 分钟 → 2 分钟），用例却还回拨 21 分钟——无论阈值改回多少它都通过。改成两段式：回拨 48s 必须 `E_LOCK_BUSY`（守住「活 pid 不因年龄被抢」），回拨 3 分钟必须抢到（守住修复本身）。`file-lock.js` 顶部注释同步。
- **灵枢回读只单向**：`assertNodesAbsent` 只证明「我们删的节点没了」。本适配器是整文件 rename 覆盖，若另一位写入方（`md_cg`）在窗口内 append 了节点，那次写入会被静默吞掉——而删除检查照样通过。现在写前记录非目标节点集合，写完断言「一个都没少」，否则 `E_MEMORY_CONFLICT`（可重试）。
- **`admit()` 的 rejection 被误标成 503**：会话可能在 `requestRejection` 与 `ownerPeerVerdict` 之间失效，此时 `admit` 返回 `{rejection}`，被兜底成「无法核实身份」。现在透传 401/403。

### Added

- **宿主契约快照**：`host-contract.snapshot.json` 记录本机在 **0.2.2-rc.5** 上跑过的 20 条断言；`--snapshot=` 在 CI 里校验「记录的断言一条都没被删掉/改名」，`--write-snapshot=` 刷新。CI 步骤现在会打印 `SKIP  20 host-API assertion(s) were NOT executed (last proven on 0.2.2-rc.5)`，而不是一句含糊的绿。
- **`npm run check:host-api:strict`**（`--require-host`）：发布清单用，没有宿主即失败，杜绝「本机跑不到就跳过」。
- **slot 挂载可观测**：`slots.inject` 的四处注册包了 try/catch，并用 5s 超时把「slot 一直没出现」写成一条 warn；`exports.__slotState()` 暴露 `pending/waiting/mounted/failed`。宿主对未声明 slot 是静默等待、对抛错的 callback 是**永久退役该注入**——两者在界面上都只表现为「入口不见了」。
- **`/state.retention.deferred`**：被清扫刻意延后的自动条目数量，配合 `hold` 让「为什么 30 天后还在」有据可查。

### Changed

- **自动归档有了自己的有界预算**（每小时 120 条）。0.3.25 为修「自动归档吃用户配额」把 reservation 设成 `Infinity`，等于取消节流；现在独立、宽松、有界，失败会退还名额，用户配额仍不受影响。
- **投影版本门禁不再自指**：原来只 grep 插件自己的 `PROJECTION_VERSION = 7`，宿主升到 8 它也绿。现在读宿主 `dsh-session-projection-cache` 的 spec 比对（当前 `host 7 vs plugin 7`）。

### Not verified

真机 E2E（桌面 + 网页，预览→删除→回收站→恢复→彻底删除）、浏览器里 UI 三处入口的可见性、两 Host 共用 `DSH_HOME` 的并发删除、kill 进程中断 purge 的恢复、低磁盘/杀软占用。

环境注脚：本机 `resources\app.reapply-failed-20261119`（rc.5 解包备份，reapply 失败）与 `.dsh/dsh-purge/unpacked-asar.json` 的过期记账表明第三方 purge 工具链在该版本上 reapply 失败过；宿主 asar 本身是 stock rc.5（asar 内 `.dshpurge.bak` 计数为 0），故本轮结论按 stock rc.5 判定，但**干净安装复验仍然值得做一次**。
## [0.3.25] — 2026-11-18

一轮三方评审（架构 / AppSec / 验收）对 v0.3.24 @ DSH 0.2.2-rc.3 的完整复盘的落地。评审确认了点：宿主没换（`0.2.2-rc.3` 三处一致），真正的增量在插件侧；插件在 6108 上真实挂载（`GET /state` 返回**插件自己的** JSON 信封，而宿主的 401 是纯文本）。

最重的两条：`requireOwnerPeer` 在真实宿主上**恒 503**（连 owner 也被拒），而它自己的用例用了宿主根本不返回的 `PeerAdmission` 形状，所以这条缺陷永远绿灯；以及「归档自动入站」把宿主「隐藏但保留日志」的归档语义接到了「30 天后无人值守永久删除」上。

### Fixed

- **`requireOwnerPeer` 恒拒所有人（blocker，限对外/反代部署）**：`ownerPeerVerdict` 读的是 `admission.principal`，而宿主的 `PeerAdmission` 是 `{ peer: PeerScope } | { rejection }`，principal 在下一层。现在按 `peer.peer.principal ?? peer.principal ?? peer` 解包，两种形状都接受；`test/api.test.mjs` 的四处夹具同步换成真形状，并新增「双形状都得 200」的回归用例——原来那条是用错误契约证明功能可用。
- **归档自动入站的条目不再被保留期清理**：`sweepExpiredTrash()` 对 `origin:"auto-archive"` 的条目一律 `deferred`（返回里可见，不静默跳过），只能由用户在回收站显式彻底删除。宿主的归档语义是可逆的整理动作，本机归档集合实测可达三四百条量级，「30 天后真删」等于把整理变成数据丢失。用户自己删的条目不受影响。
- **脱敏器把 URL 打碎**：`/(?:[A-Za-z]:[\\/]|\\\\)…/` 把 `http://` 里的 `p:/` 当成盘符，`details.origin` 实际返回 `httevil.example`、诊断链接变 `httpb`。现在网络 scheme（http/https/ws/wss/ftp）先做占位保护再跑路径规则；`file:///C:/…` 仍按路径脱敏。顺带补了正斜杠 UNC（`//server/share/…`）与盘符负向后行断言。
- **`apply` 不再因为重复注册而丢后续 effect**：宿主可能不 dispose 就重跑模块（`loaded without registering` 的恢复路径），而 Web 服务器对重复 `(kind, path)` 是**抛错**。原来一抛错，归档钩子与保留期定时器两个 effect 根本不会注册——插件看起来装好了，却永不清扫、永不自动入站。现在注册前先释放陈旧句柄。
- **自动归档不再消耗用户的删除配额**：`limiter.take(1)` 与 `/delete` 共用预算，一轮批量归档就能把当分钟额度吃满，让用户为一次自己没发起的删除吃 429。自动路径改用独立 reservation（它本来就被宿主的归档事件频率约束，且审计里单独归因）。
- **`/preview` 不再回传绝对 `workspace.path`**：这是 SUCCESS 响应，不经过 `redactDetails`，绝对路径会直接落到浏览器；而客户端只按 `id/title` 分组，`path` 是纯冗余泄露面。
- **跨插件写灵枢索引会报冲突而不是假成功**（`lib/core/memory/json-index-adapter.js`）：写完 `_index.json` 后**读回校验**被摘掉的节点确实不在；另一个写入方（`md_cg` 回放自己的 snapshot+log）把节点写回来时，删除以 `E_MEMORY_CONFLICT`（`retryable:true`）失败而不是宣称完成。新增错误码与两语言文案。
- **`GET /state` 也要私有 header**：它可以在没有 `connection` 层的组合里被读，原先等于把限额、adapter 可用性、自动归档开关开放给本机任意进程。客户端本来就每个请求都带该 header。
- **僵死文件锁的容忍从 20 分钟降到 1 个 stale 窗口**：活 pid 的锁原来要 `staleMs * 10` 才打破，等于二十分钟里每次删除/恢复/purge 都答 `E_LOCK_BUSY`（用户感受与卡死无异）。心跳是 5s，`staleMs` 已容忍两打以上漏跳。
- **`dsh.client.inject` 收敛到 1 项**：原来列了 6 个包，而 `client.js` 只经 `ctx.slots`（由 `ui-renderer` 提供）拿能力。inject 边是「等目标就绪」，多列只会在某个 profile 禁用（如 `ui-settings`）时让整条 fiber 长期 pending、菜单项静默消失。`manifest.test.mjs` 改成断言**不许**再把这 5 个加回来。
- **横幅文案不再把「30 天」说成准时**（中英双语）：积压时按每轮 20 条、每 6 小时分批清扫，最多顺延 6 小时以上。
- **`tests: api.test.mjs` 的固定 300ms flush 改成谓词轮询**：那一步要拿跨进程锁再写 manifest，耗时取决于 I/O 而不是 tick 数，负载高的机器上会随机报 `0 !== 1`（本次评审首次复跑就命中）。
- **测试名与行为相反的用例改名**：`…purged by the next listing` → `…purged by a sweep, never by a listing`（`GET /trash` 无副作用是现行契约）。
- **`archive hook: handler returned a promise` 从日志升级为可断言**：`registerArchiveHook` 现在返回 `violations`（并可配 `DSH_CONVERSATION_RECYCLE_BIN_STRICT_ARCHIVE=1` 升为 error）。这条违约本身就是 registry 自锁，靠一行 warn 兜底不够。

### Added

- **CI 真的执行宿主契约门禁**：`.github/workflows/ci.yml` 原来只有 `check`/`test`/`pack`，而 CHANGELOG 把 `check:host-api` 称作「上线前硬断言」——没有任何东西跑它。现在加了一步；runner 上没有桌面宿主时用 `--allow-missing-host` **打印 SKIP**（不是静默绿），在有宿主的机器/发布机上则是真门禁。
- **数据布局黄金向量**（`scripts/verify-host-api.mjs`）：断言宿主的 `projectKey` 251 上限与 `~XXXX` 转义仍在，且插件自己的 `projectKey('D:\\Work') === '--D-Work--'`、`encodeSessionSegment('a/b') === 'a~002Fb'`、`PROJECTION_VERSION` 仍为 7。这些是宿主私有格式，改一个字符就会把会话还原到错误目录或让所有标题变空。
- **`check:host-runtime` 在默认安装上可用了**：401 时再读一次响应体，若是插件自己的错误信封就判「已挂载、栅栏生效」并 exit 0（宿主的 404 不可能产生那个信封）。原先它在默认安装上恒 exit 2，等于「升级后到底挂没挂」这个唯一检查从没被执行。
- **真实 `http.ServerResponse` 的 smoke 用例**：夹具的 `res` 只有 `statusCode/end`，header 类回归测不出来；新增一条经 `node:http` 回环的 `/state` + `/preview` 请求。

### Changed

- `engines.dsh` 上界 `<0.3.0-0` → `<0.4.0-0`。旧值会让 0.3.0 的宿主在 `profile.ts` 直接**抛错拒载**。代价是区间覆盖了本版本未回归的宿主线，因此 `check:host-api` 在非 0.2.x 宿主上打印 `WARN`。
- README §4.5/§8 补齐：自动条目需手动彻底删除、限流是进程内的、桌面端 `requireSameOrigin` 不构成防护（边界只有 `connection` 层）、`E_MEMORY_CONFLICT` 的语义。

### Not verified in this release

评审无法执行的部分仍然是计划而非结论：桌面端与网页端的真机 E2E（预览→删除→回收站→恢复→彻底删除，需 launch URL 或 cookie）、两个 Host 共用一个 `DSH_HOME` 的并发删除、kill 进程中断 purge 后的恢复、低磁盘/杀软占用。本机宿主树还被第三方工具动过（`app.asar.rename-pending` + 一份 `phase:"failed"` 的 purge handoff），建议在干净安装上复验一次。
## [0.3.24] — 2026-11-14

> **本节的「30 天自动清理」表述已被 0.3.25 取代。** 自动归档条目现在永远不会被保留期清理（sweepExpiredTrash() 一律 deferred），只能由用户在回收站手动彻底删除；trashRetentionDays 只作用于用户自己删的条目。本节保留原文以记录当时的发布内容，行为以实现与 README 为准。

新功能：**归档 → 回收站**。被归档的会话自动登记进回收站，再由既有保留期清扫在 `trashRetentionDays`（默认 30）天后彻底删除，**关联记忆永不被这条路径触碰**。设置页可关闭，默认在升级后一次性询问。

实现前先做了一轮三方评审（架构 / 安全 / 验收），结论里最重的一条直接决定了实现形状：归档事件是在 `workspaceRegistry.archiveSession()` 的 `enqueueOperation` 内部被 `await ctx.parallel(...)` 派发的，所以监听器里**任何** await 的 registry 写都会让该队列等自己 → registry 永久自锁。因此监听器只同步 `schedule()`，真正的工作在 `setImmediate` 里走既有的 `serialize()` 跨进程锁。

### Added

- **`lib/core/auto-archive.js`（纯函数）**：三态策略。`unasked | on | off`，生效值 `config.enabled && autoArchive.enabled && state==='on'`。`unasked` 永不执行——「默认开启」只体现为提示里预选「开启」，不替用户启动不可逆计时。另含幂等判定 `findActiveEntryForSession`（`pending/trashed/restoring/purging` 占用，`failed`/`restored` 不占用）与 `shouldPromptForDecision`（只问一次）。
- **`lib/host/auto-archive-store.js`**：`<dataDir>/auto-archive.json` 原子写（tmp + rename），损坏/未知 schema 一律回落 `unasked`。配置在激活期只读且没有写配置路由，所以设置页的选择必须有自己的落盘位置。
- **`lib/host/archive-hook.js`**：订阅 `workspace/session-archived` / `workspace/session-unarchiving`（官方既有范式，`dsh-experimental-worktree` 用同一对）。两个 handler 同步、全包 try/catch——`session-unarchiving` 的 rejection 会让宿主**保留归档态**，即用户再也无法取消归档。
- **入口约束**：`performSessionDelete` 新增 `origin`。`auto-archive` 来源强制 `mode:'soft'`、`includeMemory:false`，并且**传 `includeMemory:true` 直接抛 `E_MEMORY_GUARD`**（而不是静默忽略），否则"不删记忆"会变成调用方自觉。
- **`POST /archive-auto/ack`**：记录一次性回答。`enabled:false` 时与 `/feedback` 一样仍可达（否则问题永远答不了），但它只写状态文件。
- **`/state.autoArchive`**：`configured / state / effective / reason / promptPending / hookAvailable / baseArchivedAt / retentionDays`。`hookAvailable:false` 时设置页明说"当前宿主不提供归档事件"，不假装承诺 30 天清理。
- **`scripts/verify-host-api.mjs`**：新增两条断言，`dsh-workspace` 必须仍发布这两个事件。`ctx.on` 对未声明事件是**静默接受**的，所以宿主改名不会抛错，只会让功能永不触发而 UI 继续承诺清理。

### Fixed

- **归档来源条目的「恢复」等于没恢复**（`lib/host/catalog.js`）：该类条目的快照是 `archived:true`，`restore` 的两个分支都不走，结果是"恢复成功 + 条目消失 + 会话仍隐藏"。`restore(snapshot, {unarchive})` 现在对该来源强制取消归档。
- **soft 删除对已归档会话的重复 `archiveSession` 调用**（`lib/host/catalog.js`）：宿主对已归档 id 会提前返回，但**仍然入队**。自动入站路径正是从归档事件里触发的，这个嵌套入队会死锁。现在已归档就跳过（行为与宿主一致：`stopActivity` 本来也不会执行）。
- **归档条目在保留期内被取消归档后，倒计时撒谎**（`lib/host/api.js`）：清扫会永久 `E_SESSION_ALIVE`，界面却一直显示"还剩 N 天"。`/trash` 现在对自动来源的条目复查一次归档态，取消归档后 `revived:true`、`daysLeft/expiresAt` 为 `null`。
- **30 天判定完全依赖墙钟**（`lib/host/api.js`）：同进程内两次清扫间隔 > 24h 视为时钟跳变（NTP 纠偏、快照恢复、手改时间），本轮只推进高水位、不销毁，下一轮恢复。首次启动不设护栏——机器确实没运行，条目确实更旧。
- **自动路径绕过归属策略**（`lib/host/api.js`）：归属只在 HTTP 路由执行，自动路径不经过路由。现在逐会话跑 `evaluateSessionPolicy`，拒绝时写 `auto-archive-skip` 审计。
- **审计把无人值守行为记成用户操作**：自动路径现在 `actor:"system:archive-auto"`、`source:"auto-archive"`、`title:null`，事后可区分"用户点删除"与"归档自动登记"。

### Changed

- 新增配置段 `autoArchive: { enabled: true, askOnUpgrade: true }`（`config.schema.json` / `config.js` / `cordis.patch.yml` / README §4.4 四处同步；`manifest.test.mjs` 的 schema ⇄ DEFAULTS 断言是闸门）。`enabled` 是运营方否决位，也是提示的预选答案。
- 回收站 manifest 新增 `origin`（`"user"` / `"auto-archive"`）与 `archivedAt`。旧 manifest 无 `origin`，按用户删除处理。
- 设置页新增「会话被归档时」卡片：一次性升级询问 + 后续开关 + 当前生效状态；回收站行对自动条目显示「由归档自动登记」「已取消归档——不会自动删除」。
- 测试：新增 `test/auto-archive.test.mjs`（9 例）与 `api.test.mjs` 的 15 例集成用例；夹具补 `ctx.on` + `registerArchiveHook` 接线（否则写出来的"事件已覆盖"是假通过）。10 个文件 / 233 例 → **11 个文件 / 258 例**，全绿。

### Known limitations

- `trashRetentionDays` 无上限截断：单轮最多清 20 条、间隔 6h，所以积压多时实际销毁是 `30 天 + ⌈n/20⌉×6h`，文案写"约 30 天后"而不是"第 30 天准时消失"。
- 关闭自动开关只挡**新增**，已在册的自动条目仍按 30 天走完（否则"关开关"= 数据永驻）；设置页会明示这一点。
- 归档事件在 `engines.dsh` 下限 `0.2.1-rc.2` 是否存在未验证；本机 `0.2.2-rc.3` 已核实，`check:host-api` 会把这条变成上线前的硬断言。

## [0.3.23] — 2026-11-14

对**桌面端 `@deepseek-ai/dsh-desktop 0.2.2-rc.3`（内含 `dsh-desktop-runtime 0.2.2-rc.3`）+ 插件 `v0.3.22`** 的实测复查之后的修复。结论是「宿主契约没有硬断裂」：全部套件 10/10 通过（`api.test.mjs` 75/75）、语法全绿，`prefix` 路由、`handler(req,res)`、`__ModuleLoader__.load`、`<id>/client.js`、四个 Slot、23 个配置键与 `0.2.2-rc.3` 逐项对得上。本版闭合的是**验证链条**上的四个缺口——它们不会让功能当场坏掉，但会让下一次宿上升级只能靠肉眼判断。

### Fixed

- **测试夹具把 `req` 当裸 `EventEmitter`，让「读 body 前有 `await`」的路由永久挂起**（`test/helpers.mjs`）：真实 `IncomingMessage` 是 **paused stream**，没人监听时数据留在缓冲里；裸 `EventEmitter` 直接丢弃。于是 `requireOwnerPeer: true` 下的 POST（闸门里 `await connection.admit(req)` 先于读 body）在夹具里死等 `end`，而真实 Host 完全正常——这条差异会让**任何**给路由前置一个 `await` 的改动看起来像死锁。现在已发生的事件会向晚注册的监听器重放，恢复 paused-stream 语义。
- **`verify-host-contract.mjs` 在桌面载体上恒为 401**（`scripts/verify-host-contract.mjs`）：它只认 `--token`，而桌面壳根本不发 token —— `authenticateWebHost()` 在 Electron 主进程内用启动 URL 换一个 authority 绑定的 cookie 并注入转发请求。结果就是「升级后插件是否真的挂载」这条唯一关键检查，在桌面端从来跑不出结论。现在支持 `--launch=<启动URL>`（取 303 的 `set-cookie`）、`--cookie=…`、`--cookie-file=…`，以及对应的 `DSH_LAUNCH_URL` / `DSH_COOKIE` / `DSH_COOKIE_FILE`；401 时的提示也改成四条可选入口，不再只报「没 token」。

### Added

- **`scripts/verify-host-api.mjs` + `npm run check:host-api`**：不联网、不需要会话的**静态契约快照**。直接读本机所装的宿主（Windows 桌面自动从 `app.asar` 读，其次 `$DSH_HOST_DIR`，再次 profile 的 `node_modules`），断言六件事：`engines.dsh` 是否放行该宿主版本、`webServer` 仍支持 `kind:'prefix'`、`handler` 仍是 `(req,res)`、`__ModuleLoader__.load` 仍在、客户端资源仍是 `<id>/client.js`、四个 Slot 仍由宿主包贡献，以及 `client.js` 的注册 id 是否等于包名（不等会直接中断 web boot）。宿主升级后先跑它，比人肉比对 `AUDIT-*.md` 可靠。
- **`AUDIT-INDEX.md`**：说明 `AUDIT-*.md` 全是历史快照、不能当检查清单用；给出当前状态的判定顺序（`check` → `test` → `check:host-api` → `check:host-runtime`），并把 9 份快照列成归档表。`r2.log` 里那条既有的 `state: adapter diagnostics …` 失败在本轮重跑已通过，需要这样的索引才不会被误当成未修项。
- **`npm run check:host-runtime`**：`verify-host-contract.mjs` 的显式入口（此前只能手敲路径）。

### Tests

新增 3 条用例，并把一条既有行为固定下来：

- `api.test.mjs` — `desktop shell: the forwarder header set (no Origin) still reaches the route`：按 `forwardWebRequest()` 的**真实头集合**发请求（`host`/`origin`/`cookie`/`sec-fetch-site` 被删、`Host` 由 target 重设、注入 `dsh-auth-*`），断言三件事同时成立：无 `Origin` 时放行、`requireOwnerPeer` 仍能把非 owner 挡在 403 `E_FORBIDDEN_PRINCIPAL`、缺插件私有头仍是 403。此前只测过「`Origin` 存在且为 `dsh-app://app`」，转发器删头这一路径没有任何覆盖。
- `client-module.test.mjs` — `the bundle only uses \`require\` through the factory argument`：`dsh-desktop 0.2.2-rc.1` 期间 renderer 报过 `Uncaught ReferenceError: require is not defined`（combo bundle 里含本插件，当时未能归因）。判定不了就让它不可能发生：`require(` 出现在 factory 之外、或出现 `process.env` / `require('node:…')` 即失败，两类载体（浏览器与 `dsh-app://app`）都没有这些全局。
- `client-module.test.mjs` — `the registered module id equals the package name the boot graph keys on`：id 与包名不一致会被宿主机报成 "loaded without registering" 再二次执行，最终中断整个 web boot。

## [0.3.22] — 2026-11-12

对**当前最新宿���**（`@deepseek-ai/dsh-desktop-runtime` **0.2.2-rc.1**，桌面端与 `dsh web` 共用）的三方只读评审（架构 / 安全 / 验收）之后的修复。评审结论是「宿主契约没有硬断裂，但有一处安装门禁错误、一处标题优先级倒置、一处脱敏缺口」；本版把这四项 P0 与两项 P1 全部闭合，并给出一条可复核的运行态探针。

### Fixed

- **`engines.dsh` 匹配不了当前宿主**（评审 H1）：按 semver 预发布规则，区间 `>=0.2.1-rc.2 <0.3.0-0` 的比较器元组是 0.2.1 与 0.3.0，而候选是 `0.2.2-rc.1` —— **没有任何 `0.2.2` 元组带预发布**，因此不满足，全新的 `npm i` 会被引擎门禁拒绝（本机只因 `link:` 安装而照跑）。range 现补上 `|| >=0.2.2-0 <0.3.0-0`。
- **标题来源优先级倒置**（评审 H2）：旧整表 `storages/session_projcache.json`（实测 `unit.version: 3`，宿主早已停写）被无条件当作标题源，权威 per-record 检查点只在「标题为空」时兜底。后果是**迁移之后改过名的会话永远显示迁移时的旧标题**。现在 per-record 是唯一权威（对每行都读），旧整表只填空缺，且受 `unit.version === 3` 版本钉约束（未知版本跳过并记诊断）。
- **`version !== 7` 的一刀切被换成能力探测**（评审 R1/T1）：宿主把投影版本从 7 提到 8、但字段形状不变时，旧逻辑让**每一行都丢掉标题**，而 `test/contract.test.mjs` 把「v8 → 空标题」断言成了期望行为，于是真漂移也不会红。现在按实际字段（`rows.title.val` / `rows.sessionListMetadata.val`）探测：形状对就照读并计入 `diagnostics.projection.foreignVersion`，形状不对才降级并计入 `malformed`。
- **`/state` 把 adapter 原始异常原样回传**（评审 S1）：`reason` 直接来自 `error.message`（ENOENT/EPERM 会带绝对路径），而 `/state` 是**成功响应**、从未过 `redactDetails`，且在没有 `connection` 服务时经 `isStateProbe` **免鉴权**返回 —— 与插件自述「路径不跨 HTTP 边界」直接冲突。现在整个 `/state` 载荷在出口过 `redactDetails`。
- **`verify-host-contract.mjs` 会假通过**（评审 M4）：判据是 HTML 里出现包名字符串，而包名本来就是 profile 依赖键；默认端口还写死 3082。现在判据改为 `state.version` + `state.limits` 形状，端口取自参数或 `$DSH_WEB_URL`，并新增一条投影格式诊断断言。

### Added

- **`requireOwnerPeer`（默认 false）**：`requestRejection` 只回答「认证与否」，而当前宿主还能认证**非 owner peer**（远程访问授权）。一旦为反向代理/隧道配置了 `allowedHosts`，这种 peer 就能删会话、purge 回收站。开启后插件向 connection 层索取 principal，非 owner 一律 403 `E_FORBIDDEN_PRINCIPAL`，拿不到 principal 也拒绝（`E_PEER_UNKNOWN`，fail-closed）；关闭时行为与 0.3.21 完全一致。
- **`/state.diagnostics`**：`{ projection: { total, foreignVersion, malformed, unreadable }, legacyTitles }`，让「标题为什么没了」变成可观测数据，而不是空白行。

### Docs

- README 安全声明补三条红线：`allowedHosts` 只用于**已知**代理且建议同时开 `requireOwnerPeer`；桌面端壳会替 renderer 注入 cookie 并转发任意路径，故 UI 内任意脚本（含第三方插件）与面板同权；`dsh-app://app` origin 豁免在当前宿主已不可达（桌面壳改用 `http://127.0.0.1:port`），保留分支纯属纵深防御。
- 评审记录：本版未因评审而改变的两个设计取舍 —— hard 模式批量删除不需要短语（既有文档化行为，soft 批量才需要）、`/sessions` 仍返回 `cwd`（Client 用于显示；仅在对外暴露时才有意义）。

### Tests

- 用例 221 → **229**：新增 v8-字段不变仍出标题、字段改名降级且计数、旧整表未知版本跳过、per-record 压过旧标题、旧表仍能为「无检查点」的行兜底、`/state` 路径脱敏 + diagnostics、`requireOwnerPeer` 四态（非 owner 403 / owner 200 / 无 principal 503 / 默认关不改变行为）。

## [0.3.21] — 2026-11-09

CI 第一次真正跑起来就抓到一条**只在中文机器上通过**的用例。0.3.20 发布后推送仓库，四个矩阵任务（ubuntu/windows × Node 22.15/24）全部在 `npm test` 阶段失败，失败点相同。

### Fixed

- **`client-module.test.mjs` 把中文写进了断言**（`the background-sweep notice carries how long ago it ran`）：`__formatAgo` 的「刚刚」被硬编码成字面量。`client.js` 的 `currentLocaleId()` 先读宿主的 `locale` 服务、读不到才回退 `navigator.language`，而这个用例没有安装 locale 服务，于是断言跟着**运行机器**的语言走——作者的中文 Windows 通过，所有英文 locale 的 CI 与贡献者机器都失败（`'just now' !== '刚刚'`）。这正是 0.3.17 修过的同一类缺陷：**测试没有锁定 locale，产品行为其实是对的**。
- 现在这条用例对 `en` 与 `zh-CN` **各跑一遍**，每次通过新加的 `loadClientWithLocale()` 显式安装 locale 服务，并逐段断言「刚刚 / 30 分钟前 / 3 小时前 / 2 天前」与英文文案，顺手把两套字典的相对时间文案一起钉住。

### Added

- **CI 把失败摘要发布成 workflow annotation**：失败任务的原始日志需要仓库凭据才能读，只看到 `exit code 1` 无法区分「locale 相关的断言断错」和「夹具缺失」。`test` 步骤现在捕获输出，失败时把失败用例的名称、`expected`/`actual` 与所在文件行号以 `::error::` 注释发出，无需凭据即可读（本条缺陷就是这样定位的）。

### Tests

- 用例总数不变（221），`client-module.test.mjs` 32/32。

## [0.3.20] — 2026-11-09

一次只改工程效率、不改删除语义的整理：把测试墙钟从 **60.5s 压到 4.6s**，堵住「跑过测试再打包」会把本机测试残留塞进 npm 包的路径，删掉三处零引用导出，并把两个确认前的**读**循环改成有界并发。生产路径的锁预算、超时与策略判定全部不变。

### Changed

- **`/delete` 的锁预算改为可注入、且与 `preview` 共用一份计算**（`PLAN_LOCK_BUDGET` + `planLockBudgetMs()`）：这两处过去是同一算式抄了两份（`preview` 发布 `limits.planTimeoutMs`，`/delete` 用它当跨进程锁超时），一处调参另一处很容易漏。生产默认值不变（15s 基数 + 每会话 16s + 每个 live 会话一个 drain 窗口，上限 900s）；测试可传 `planBudget` 把预算降到毫秒级。
- **`preview` / `deletePlan` 的预检改为有界并发（8）**：`inspect()` 只读（persistence stat + 投影 + 缓存列表），50 项批量过去要串行付 50 次往返。**执行**循环仍是严格串行——只有读并发。
- **`gateway.loadList()` 加单飞 + 代际号**：预检并发后，冷启动时多个 `inspect()` 会同时触发列表构建；现在只有第一个真正构建，其余复用同一个 Promise。`invalidate()` 会递增代际并丢弃在飞的构建结果，保证「1.5s 缓存窗口内 pin 后删除」的既有修复不因并发回退。
- **`/sessions` 去掉第二趟投影读**：`enrichTitles()` 会对「标题仍为空」的行再读一遍 `buildList()` 刚读过的同一批投影文件，且只补前 80 行。`createdAt` 现在由 `buildList()` 在唯一那次读里补齐，`enrichTitles()` 整个删除。
- **`files` 收紧为 `test/*.mjs`**：过去是整个 `test/` 目录，而 npm 的 `files` 白名单优先于 `.gitignore`，于是 `npm test` 之后 `npm pack` 会把 `test/.tmp/` 里的会话日志、记忆索引和 `mutation-busy-*.lock` 打进包——同一个 commit 打两次包 shasum 不同。新增 `scripts/clean-tmp.mjs`（`prepack` 钩子）作为第二道防线，失败只告警不阻断发布。
- **`config.schema.json` / 语义不变**：本版没有新增或改动任何配置键。

### Removed

| 符号 | 位置 | 状态 |
|---|---|---|
| `ok()` | `lib/core/errors.js` | 零引用（`toWireError` 才是失败态唯一出口） |
| `defaultConfig()` | `lib/core/config.js` | 零引用；连带删除只被它使用的 `clone()` |
| `writeJsonAtomic()` | `lib/host/paths.js` | 零引用；连带从 import 里去掉 `writeFile` |
| `enrichTitles()` | `lib/host/gateway.js` | 功能已并入 `buildList()`，见上 |

### Added

- **`.github/workflows/ci.yml`**：此前仓库没有任何 CI，所有审计都是手工 `npm test`。现在 push/PR 会在 ubuntu + windows × Node 22.15/24 上跑 `npm run check`、`npm test`，并额外断言打包产物不含 `test/.tmp`。包无任何依赖，因此没有安装步骤。

### Tests

- 用例总数不变（**221**，10 个文件），`api.test.mjs` 70/70 全过。
- **全量墙钟 60.5s → 4.6s；`api.test.mjs` 59.3s → 3.5s**，来自两处固定等待被消除：
  - 「busy cross-process lock」用例过去被 `/delete` 的 33s 预算卡住（用例自己注入的 60ms `timeoutMs` 被路由参数覆盖）→ 现在注入 `planBudget` + `liveDrainMs: 0`，压到毫秒级；
  - fixture 默认 `foreignWriterGraceMs: 0`，9 个 hard-delete 用例不再各付 1.5s 固定宽限。真正验证该窗口的两条用例仍直接构造 `createSessionLogOps({ foreignWriterGraceMs: 120/40, delay })`，语义未被稀释。
- README 的三处用例数（188 / 200 / 200）统一为实际的 **221**。

## [0.3.19] — 2026-11-05

平台审计（架构 / 安全 / 验收三方独立复审 v0.3.18）之后的修复。三方从不同角度撞到同一处：**记忆残留的条目在 UI/API 上没有任何出口**；另有一条把瞬时读失败当永久不可恢复。

### Fixed

- **失败导出的残留变成可恢复**（架构 P2 / 验收 R-21-01）：`bundle.json` 过去只在整个搬移循环结束后才写，若在此之前失败且补偿搬回也失败，目录只剩 `files/` 与 `ORPHANED.json` —— `readExported` 只认 bundle，restore 无物可读、discard 拒绝文件、force 又要求"日志不可读"，条目永久留盘。现在补偿决定保留时**同时写一份 rescue bundle**（用仍留在 `files/` 的条目重建），让恢复重新有路。
- **索引已有节点、内容仍在 bundle 时不再拒绝恢复**（同一根因的另一半）：失败导出会把索引还原成 pristine（节点还在），旧逻辑看到"节点已存在"就直接 `E_TRASH_CONFLICT`；现在若内容文件仍在 bundle 里，就把它搬回并视为已恢复。
- **`restored` 残留条目有了 purge 入口**（架构 ARCH-02 / 验收 R-21-02）：恢复成功但 `memory/` 仍有文件时，条目落在"未完成条目"面板，Restore/Discard/Force 全不可用，而 API 的 purge 其实允许。`IncompleteEntries` 现在对 `canPurge === true` 渲染 purge（沿用 `DELETE` 短语确认）。
- **瞬时读失败不再被当成永久不可恢复**（安全 S-01）：`recoverSessionLog`/`readSessionLogCwd` 过去把所有错误吞成 `null`，于是 EACCES/EBUSY（杀软、备份锁）也会让列表隐藏 Restore 并提供"强制清理（会丢弃记忆）"。现在只有 `ENOENT`/`ENOTDIR` 与解析失败算"确实读不出"，`EACCES`/`EPERM`/`EBUSY`/`EMFILE`/`ENFILE`/`EAGAIN` 一律按瞬时处理：能力位保持 `canRestore`、不给 force，恢复时提示"稍后重试"。
- **stranded 记忆成为第三种 force 场景**（架构 ARCH-01 的出口）：`entryCapabilities` 新增 `strandedMemory`，与"日志不可读"同级允许 `canForceDiscard`（仍需 `DELETE` 短语）。

### Changed

- **内联确认框改为订阅 seat 状态**：`overlaySeatMounted` 布尔换成 `overlaySeatStore`（订阅式），`DialogHost` 挂载即发布，面板同帧让位；不再依赖 250ms 轮询，消除了双渲染窗口（架构 ARCH-06 / 安全 S-03）。
- **`lastSweep` 显示相对时间**："Host 已在后台自动清理 N 条"补上 `{when}`（刚刚 / N 分钟前 / N 小时前 / N 天前），避免把 6 小时前的结果当成刚刚发生。
- `audit.append` 的文档补上契约：**调用方必须已持有跨进程 mutation 锁**（`serialize()` 只排本进程的顺序，补换行读末字节与另一 Host 的追加会交错）。

### Tests

- `test/cascade.test.mjs`（30 → 32）：stranded 记忆开启 force 出口 / 无 stranded 时不开启；force 在 stranded 下被接受、无 stranded 时拒绝且 `forceable` 不置位；瞬时 `EBUSY` 时 restore 提示重试、discard 不把 force 打开。
- `test/memory.test.mjs`（18 → 19）：导出失败 + 补偿搬回失败 → 留下可用的 rescue bundle，且 `restoreBundle` 能把内容搬回。
- `test/client-module.test.mjs`（29 → 31）：`canPurge` 时渲染 purge（无该能力时不渲染任何破坏性动作）；`formatAgo` 的相对时间文案。
- `test/api.test.mjs`（68 → 70）：Origin 栅栏矩阵（127/localhost 混用 403、缺 Host 403、`dsh-app://app` 豁免、跨站拒绝）；端到端验证 stranded 条目被列出为 `strandedMemory` 且 `force:true` 的 discard 被接受（不带 force 仍 409）。
- 合计 213 → **221**。

## [0.3.18] — 2026-11-04

一次针对「失败之后再失败」链路的修补，加上客户端与宿主队列预算的统一。0.3.17 的评审结论是正常路径可信、错误处理链路第二层未被同等对待；这一版把 4 条可能导致数据不可逆丢失的路径、8 条一致性/健壮性缺口和文档漂移全部闭合。

### Fixed

- **记忆 bundle 的补偿失败会删掉唯一副本（高）**：`exportSession` 失败时先尝试把已移入 `files/` 的正文搬回原位，但 `rename` 的失败被 `.catch(() => {})` 吞掉，紧接着无条件删除整个 bundle 目录——此时 bundle 里的副本是唯一一份，索引已还原成指向不存在的路径。现在逐个记录搬回结果：全部成功才删 bundle；任一失败就保留 bundle 并写 `ORPHANED.json`（记录 adapter、sessionId、失败映射），既不丢数据也不留无法解释的残留。
- **`restore` 从不写终态，审计一失败条目永久卡 `restoring`（中高）**：`'restored'` 只在 `PURGEABLE_STATUSES` 里出现过，没有任何写入点。恢复成功现在先提交 `status: 'restored'`（连同 `restoredAt`），再写审计；审计写失败不再把已完成的恢复报成失败，条目也不会再被重复 `catalog.restore`。内存仍有残留文件时保留条目，`memoryLeftOnDisk` 记入审计。
- **快照缓存被就地修改（中）**：`snapshotCache` 与工作副本同一引用，`exportSession` 直接 `delete nodes[...]` / `node[field] = kept`；中途失败后缓存仍是"已删空"的样子——预览显示 0 条记忆，重试删除则静默跳过真实存在的记忆。现在在私有克隆上修改，缓存始终描述磁盘上的真实内容。
- **三路全拒的死条目（中）**：日志头不可读且 memory 目录仍有文件时，restore 拒绝日志、discard 拒绝记忆、purge 拒绝状态，UI 没有任何按钮。`entryCapabilities` 新增 `canForceDiscard`，设置页对这类条目显示「强制清理（会丢弃记忆）」，仍要求输入 `DELETE`，审计记录 `discardedMemory: true`。`force` 只在这一种组合下被接受。
- **审计半行会连带吞掉下一条（中低）**：`append` 直接追加，崩溃留下的半行没有换行，下一条记录与它粘成一行坏 JSON。现在追加前检查末字节，缺换行先补一个。
- **记忆 bundle 路径没有围栏（中低）**：`restoreEntry` 直接按 manifest 的 `bundlePath` 读文件并 `rm -rf` 其目录；同 manifest 的 `from/to` 在 Host 侧是双向校验的。现在服务层接收 `bundleRoot`，越界即 `E_TRASH_CONFLICT`。
- **客户端 195s 永远短于宿主 240s（中）**：宿主的回收站操作预算 = 锁预算 180s + 队列宽限 60s，客户端却固定 195s，浏览器先 abort，UI 报超时而后台仍在跑。四类 `/trash/*` 现在读 `/state` 下发的 `limits.queueTimeoutMs`，常量只作冷启动兜底（并改为 245s）。
- **保留期清扫无视 `protectedSessionIds`（中）**：受保护会话过去只挡手动删除，定时清扫仍会把它的 hard 条目清掉。现在 hard/soft 都先判保护名单，命中记 `E_POLICY_PROTECTED` 并退避。
- **会话列表读失败让整个面板 500（中）**：`loadList` 对 `controller.list`/`persistence.list` 没有异常处理，一次 5s 超时会让 `/sessions`、preview、delete 预检全部失效。现在降级为空列表并 warn。
- **`preview` 透传记忆库绝对路径（低）**：`stores` 现在只保留 `id/label/available/reason`。
- **配置修正静默（低）**：`clampInt` 截断小数、`memory.adapters` 非数组回退，过去都不留 warning；现在都进 `/state.warnings`。
- **客户端细节**：补 `E_SESSION_ALIVE` 中英文案；回收站行 Restore/Purge/Discard 互斥，进行中的请求会禁用其它行内动作。

### Docs

- README 新增 §4.4 配置项全表（22 键、默认值与安全含义），补齐此前零提及的 9 个键。
- 统一 `allowNonLoopback` 的说法：打开它会跳过整段 Host 校验并使 `allowedHosts` 失效，暴露到 loopback 之外应只配 `allowedHosts`。
- 删除 README 中「`GET /trash` 会触发后台清扫」的过时描述（0.3.17 起 GET 已无副作用）。
- `config.schema.json` 的保留期描述、`paths.js` 的 Node 版本注释、README 的宿主版本（0.2.2-alpha.3）与 `CHANGELOG` 对齐。
- `package.json` 的 `files` 补入 `scripts/` 与 `test/`：README 与 INSTALL 指导用户运行 `npm test` 与 `node scripts/verify-host-contract.mjs`，此前从 npm 安装后两者都不存在。

### Tests

- `capabilities` 断言补 `canForceDiscard`；新增强制清理、restore 终态、审计半行、bundle 越界、`limits.queueTimeoutMs` 与错误码完整性用例。

## [0.3.17] — 2026-11-03

针对 **dsh 0.2.2-alpha.3** 的适配性评审（安全 / 架构 / 验收三方独立只读复审）后的修复。评审本身的结论是「接口层 0 阻断、运行态未装载、行为层零证据」；这一版把其中所有能在代码里闭合的项做完，**运行态装载与破坏性链路仍需一次重启后的实测**（见 `scripts/verify-host-contract.mjs`）。

### Fixed

- **路径围栏可被 `..` 绕过**（评审已复现）：`isPathInside()` 原来是字符串前缀比较，`/a/b/../../etc` 以 `/a/b` 开头于是判为「在内」。现在先做纯词法段折叠（新增 `collapsePathSegments`，不触碰文件系统、`..` 在根处截断）再按段比较。
- **裸根不可比较**：`normalizePathForCompare('/')` 曾被 trim 成空串，导致 `isPathInside('/', '/a') === false`；`c:/` 同理。根现在保持为根。
- **`GET /trash` 带破坏性副作用**：轮询、刷新或预取都可能触发保留期清扫并永久删除用户还想恢复的条目。GET 现在完全无副作用；保留期只由 `lib/index.js` 的定时器（启动后 60s 首扫，之后每 6h）与显式 purge 驱动。
- **soft 删除的回滚会丢置顶**：宿主 `archiveSession` 在同一写入里清除 pin，而插件 undo 只做 unarchive。回滚现在按快照补 `pinSession`（顺序必须 unarchive → pin，归档态 pin 会抛错）。
- **1.5s 缓存窗口内 pin 后删除，恢复后不置顶**：`deletePlan` 的 preflight 与 retention 清理都改为先 `gateway.invalidate()` 再读状态，避免用旧快照判定。
- **投影缓存没有格式断言**：`readSessionProjection` 直接取 `record.rows`，宿主把 version 从 7 提到 8 时会静默错读字段。现在 `document.version !== 7` 一律降级为「无投影」，不再猜字段含义。
- **宿主 0.2.2+ 已不写 `storages/session_projcache.json`**：批量标题读的正是这个 legacy 根文件，于是列表每行都没有标题。现在按 per-session 投影补齐（16 路并发），legacy 文件仅作旧布局的兼容回退。
- **`enabled: "false"`（字符串）曾被当成非法值回落到默认 `true`**：主开关改为 fail-closed——可识别的 `"true"/"false"` 正常解析，其余无法识别的值判为关闭，不再出现「用户想关却开着」。
- **`engines.dsh` 没有上界**：宿主升到 0.3.x 时兼容门仍会无条件放行。改为 `>=0.2.1-rc.2 <0.3.0-0`。
- **测试在 C locale 下必红，且会短路后续套件**：`client-module` 把中文 `无法删除` 硬编码进断言（`navigator.language` 在 `LANG=C.UTF-8` 下解析为 en-US），而 `npm test` 用 `&&` 串联，第一个文件失败后其余 8 个根本不跑。断言改为按当前 locale 解析，新增 `scripts/run-tests.mjs` 逐个跑完再汇总。

### Added

- `test/contract.test.mjs`：把网关依赖的磁盘形状钉成夹具——投影 v7 能读出标题、v8 降级为无标题、`workspace.json` 的 archived/pinned 两个集合原样读出。
- `scripts/verify-host-contract.mjs`：对**已启动**的宿主做运行时探针（boot 图是否含插件行、`/api/state` 是否返回 JSON），补上「测试全跑假宿主」这一空白。
- `AUDIT-*.md` 现在会进 npm 包（此前 `files` 白名单只带 10-17 一份，兼容性证据链随包丢失）。

### Docs

- README 补 4 条已知限制：词法围栏不解析符号链接、保留期清理最多延迟 6 小时、宿主不校验 Origin（鉴权由插件自做）、`manifestVersion`/`config.schema.json` 无消费方。

### Tests

- 新增 5 个用例（`core.test.mjs` 2 + `contract.test.mjs` 3）；`client-module` 两处 locale 断言改为走 `__t()`。
- `NODE`/`LANG=C.UTF-8` 与 `LANG=zh_CN.UTF-8` 双向各跑一次：10 个文件、**200 个用例全过**。

## [0.3.16] — 2026-11-03

一次针对源码本身的复查（逐模块读 Host 半边 + 记忆适配器、`client.js` 相关路径）。两条真缺陷、三处健壮性改进、两处文档不一致。

### Fixed

- **记忆节点的 `nodeId` 能决定文件落点（路径穿越，已复现）**：`nodeId` 是外部记忆库 JSON 的 key（md_cg 的 `_index.json`，或 `memory.generic.indexFile` 指向的任何 JSON），插件此前直接拼成 `${nodeId}.content` 当作回收站里的文件名。一个 `../../../../escaped-node` 的 key 会把内容文件移出 `trash/<id>/memory/<adapter>/files/`，落到磁盘任意可写目录（文件名后缀固定 `.content`）。现在普通 id 保持历史命名（旧 bundle 仍可恢复），任何不是「纯文件名字符集」的 id 改用 `sha256(id)` 前 32 位命名；恢复时 `entry.storedFile` 还必须满足 `basename(x) === x`，否则抛 `E_TRASH_CONFLICT`。
- **无 overlay 座位时「反馈」仍是死按钮**：0.3.15 的内联确认框把 `kind: 'feedback'` 排除了，而反馈横幅就在同一个设置面板里，于是在 dsh-go 原生界面上点「反馈」什么都不发生。现在内联渲染按 `kind` 分派 `FeedbackDialog` / `DeleteDialog`，两类对话框共用同一条降级路径。

### Changed

- **晚挂载的 overlay 不再导致两个对话框并存**：`useOverlaySeatPresent()` 从「500ms 后查一次」改成「250ms 轮询、最长 10s」，overlay 一旦挂载就让位给真正的宿主。
- **跨盘移动不再可能留下半个目标**：`moveDirectory()` 的 EXDEV 退路改为「先 `cp` 到目标旁的 `.partial-<pid>-<ts>`，再 `rename` 就位，最后删源」，崩溃时不会出现一个半写目录被后续恢复当成完整日志。
- **两处读取路径的头部预算统一**：纯文本日志首行从 64 KB 提到与 zstd 路径一致的 256 KB，且「填满预算还没换行」直接判为不可读，不再把一个截断行交给 `JSON.parse`。
- `writeJsonAtomic()` 改为模块顶部引入 `writeFile`（原来每次调用都 `await import`），rename 失败时清理临时文件。

### Docs

- `README.md` 的状态行从 `0.3.14` 更正到 `0.3.16`（0.3.15 发布时漏改，且已随 npm 包外发）。
- `cordis.patch.yml` 的默认层补上 `requireConnection: true`：该键此前只存在于 `config.schema.json` 与 `lib/core/config.js` 的 `DEFAULTS`，使「默认层 21 项 / schema 22 项」对不上。

### Tests

- `test/memory.test.mjs`（13 → 15）：恶意 `nodeId` 不能把内容文件搬出 bundle、且事后该文件确实在 `files/` 内；旧式 `<nodeId>.content` bundle 仍可恢复，而 `../../etc/passwd` 形式的 `storedFile` 被拒。
- `test/client-module.test.mjs`（28 → 29）：无 overlay 座位时反馈对话框走内联路径（挂的是 `FeedbackDialog`，不是 `DeleteDialog`）。
- 合计 192 → **195**。

## [0.3.15] — 2026-10-31

dsh-go（Android）适配性审计后的修复。审计结论：Host 半边开箱可用（手机里跑的是真 Node 24 + 原版 DSH 引擎），问题全在**前端座位**与**移动端输入**上。

### Fixed

- **原生界面里删除按钮全都没有反应**（dsh-go 侧 `shell.overlay` 是 opt-in 座位，确认框宿主不挂载）：新增 `useInlineDialogState()`，检测到 overlay 宿主没有挂载时，把**同一个确认框内联**渲染在设置页「批量删除」标签页里。桌面端/网页端有座位时行为不变（`overlaySeatMounted` 标记 + 500ms 宽限，避免闪一下内联副本）。
- **`DELETE` 短语在手机上永远对不上**：Android 输入法会把首字母大写，`purgePhrase.trim() !== 'DELETE'` 于是让按钮永久灰掉、没有任何提示。现在 Client 的 `phraseMatches()` 与 Host 的 `deletePlan`/`purgeEntry`/`discardEntry` 三处比对都**忽略大小写并去空格**；三个输入框补 `autoCapitalize`/`autoCorrect`/`spellCheck`（计数短语用 `inputMode: 'numeric'`）。
- **非 JSON 拒绝被报成「无法解析的响应」**：dsh-go 的 `route-guard.diff` 在插件路由之前返回 `text/plain` 401/503。新增 `httpFallbackError(response)`，按状态码映射成 `E_UNAUTHORIZED`/`E_DISABLED`/`E_BAD_RESPONSE`，并在响应头带 `x-dsh-go-guard: reject` 时把原因写进文案（"dsh-go route guard"）。
- **`E_LOCK_BUSY` 是死胡同**：错误信息补上锁文件路径与"持续出现就删掉它"的指引，`details.lockPath` 一并返回（手机被杀进程后残留锁最长阻塞 20 分钟，用户此前没有任何自救手段）。

### Changed

- 回收站横幅文案补充「清理只在 Host 运行时发生」：App 关闭期间清扫不执行，下次启动补扫。
- README 新增 §8.1「dsh-go（Android）适配」：网页模式/原生界面的差异、opt-in 座位导致的降级路径、市场默认隐藏 web-only 插件需点「显示网页版插件」、DSH Remote 无网页版。

### Tests

- `test/client-module.test.mjs`（25 → 28）：短语忽略大小写与空期望值；非 JSON 拒绝按状态码映射（含 `x-dsh-go-guard` 分支）；**没有 overlay 座位时设置页把同一个确认框内联渲染**（无 payload 时不渲染空壳，有 payload 时挂上真正的 `DeleteDialog` 并给出原因提示）。
- `test/api.test.mjs`（63 → 64）：`DELETE` 短语大小写不敏感（`Delete me` 仍 400 `E_CONFIRM_PHRASE`，`delete` 通过）。
- 合计 188 → **192**（干净树 `rm -rf test/.tmp` 后全绿）。

## [0.3.14] — 2026-10-30

第二轮独立审计（架构 / 安全 / 验收各跑 186 条、并做了变异测试与真实探针）之后的修复：一条会**删掉唯一副本**的读盘失败被当成「空目录」，一条会把用户**刚恢复的对话**再删一次，还有一类条目**三条出路全拒**却仍在 UI 上提供「恢复」按钮。

### Fixed

- **`hasFiles()` 不再把「读不到」当成「没有文件」**（`lib/host/api.js`）：`catch { return false }` 让 Windows 的 EPERM/EBUSY 读失败等价于「空目录」，`canDiscard` 因此为 true，丢弃该条目会连同唯一的 `memory/` bundle 一起删除。现在只有 `ENOENT`/`ENOTDIR` 才算空，其它错误抛出；`entryDisk()` 捕获后按 **「可能有文件」** 上报，`performDiscard()` 的 `hasFiles` 失败同样按「有文件」拒绝。
- **保留期清扫不再删除用户刚恢复的会话**（`lib/core/cascade.js`、`lib/host/api.js`）：`performPurge` 的 soft 分支只看 `session.live`，不看 `archived`；用户 unarchive 之后，1.5s 的 gateway 缓存窗口内执行清扫会 quiesce 并硬删这个**正在使用的**会话。现在 purge 先判 `archived === false` 并抛 `E_SESSION_ALIVE`（409，新增码），清扫在拿锁后先 `gateway.invalidate()` 再 inspect，被跳过的条目按 6 小时退避，不再每轮刷一次失败。
- **purge 的状态写入挪到判定之后**：`inspect()` 曾放在 `trash.update(status:'purging')` 之后且不在 try 内，一次 inspect 异常就把条目永久留在 `purging`（既不可恢复也不再被保留期清扫）。
- **头不可读的日志条目现在有出路**：日志在盘上但读不出 `cwd`（截断、编码不对、缺少 header）时，条目永远到不了终态，而「恢复」会答"没有可恢复的内容"、"丢弃"又说"还持有日志"、purge 因状态不可达 —— 三条路全拒，磁盘空间占着。现在：`entryCapabilities()` 接受 `payloadRecoverable: false`，`canRestore` 为 false、`canDiscard` 为 true；`performRestore` 明确报「日志读不出，请丢弃」；`performDiscard` 在重建路径失败时允许删除（仍要求输入确认短语）。
- **`ops.hasFiles` 的 `readdir` 结果只在目录存在时解释**，未捕获的非 ENOENT 错误不再被静默吞掉。

### Changed

- **`engines.node` 从 `>=20` 提高到 `>=22.15`**：代码用到 22.x 的 `readdir(..., { recursive: true })` 与 `AbortSignal` 行为，而 `>=20` 让 DSH 在 Node 20 上安装本插件后必然崩。
- 测试夹具 `makeTempHome()` 先 `mkdir test/.tmp`：干净检出上 `mkdtemp` 会 ENOENT，之前能过只是因为某个套件恰好先跑并顺手建了目录（干净树实测 160 pass / 26 fail）。

### Tests

- 新增 `session log stage: the mapping is persisted before the directory moves`（真实 `moveToTrash` + 真实文件系统，断言 `beforeMove` 时源目录仍在、目标尚不存在）。把 `catalog.js` 里 `moveDirectory` 与 `beforeMove` 调换后该用例失败——此前这处变异**全套 186 条仍绿**。
- 新增 `unrecoverable log: not restorable, and discard is the way out`（真实目录 + 头不可读 → `canRestore:false`、`canDiscard:true`、restore 报错文案、discard 成功）。
- `trash: a corrupt manifest is surfaced as unreadable and discardable once empty` 更新为符合新语义，并补一条「manifest 损坏但 `memory/` 有文件 → 仍拒绝丢弃」。
- 测试 186 → **188**；干净树（先删 `test/.tmp`）`node --test test/*.test.mjs` 全绿，不再依赖套件执行顺序。

## [0.3.13] — 2026-10-29

2026-10-29 桌面端 / 网页端 bug 复核报告（`AUDIT-2026-10-29-desktop-web.md`）中的 4 条功能缺陷与 1 条文档偏差，本版全部修掉。

### Fixed

- **默认 soft 条目的 30 天自动清理永远不会执行（高）**：清扫过去只要会话"仍可解析"就跳过（`E_SESSION_ALIVE`），而 soft 删除的定义就是保留日志、归档后仍可被 `sessionPersistence.stat` 解析——默认方式删除的条目因此 100% 逃过保留期。现在只有会话**已被用户复活（`archived === false`）或仍在运行**时才跳过；仍处于归档状态（`archived === true`）的 soft 条目会像 hard 条目一样被 `performPurge` 清理。归档状态读不到时继续保守跳过。
- **hard 删除在"日志已移动、manifest 未记录"的崩溃窗口里成为死条目（中）**：`messages` 步骤现在**先**把 `{from,to}` 写入 manifest，再执行目录移动；`session` 步骤也先落盘 catalog 快照再改工作区。即使进程在两步之间崩溃，两侧都可恢复（日志还在原位，或日志在回收站且目标已知）。
- **旧版遗留的死条目仍可恢复**：`performRestore` 发现 `sessionLog: null` 且 `<entry>/session` 存在时，会从日志首行的 `cwd` 重建原路径（按 DSH 的 `projectKey` / `encodeSegment` 规则），把日志移回后再走 catalog 恢复。`node:zlib` 的 zstd 解码在 Node 22.15+ 才存在，故按需加载；更老的 Node 上该恢复路径会明确失败而不是让插件导入失败。
- **`/trash` 的 capabilities 与路由不一致（低）**：`serializeEntry` 现在读取 `<entry>/session` 与 `<entry>/memory` 的磁盘载荷，并以此计算 `canRestore`（无任何载荷的 failed/pending 条目为 `false`）与 `canDiscard`（仍持有日志/记忆文件为 `false`）；无法读取 manifest 的目录也带同一套 capabilities。
- **只有记忆包的未完成条目在 UI 没有恢复入口（低）**：`IncompleteEntries` 改为按 Host 的 `capabilities.canRestore` / `canDiscard` 渲染按钮，不再只看 `hasSessionLog`；旧 Host 未下发 capabilities 时保留原判断作为兜底。
- **CHANGELOG 0.3.12 的 token 描述与实现不符（文档）**：实现只在**整批零失败**时作废 token（`failures.length === 0`）；部分或全部失败都保留 token，便于重试同一计划。0.3.12 条目已按实现更正，README 同步。

### Tests

- 新增 8 条：归档 soft 条目到期被清、复活 soft 条目被保留、日志映射在移动前落盘、崩溃窗口日志映射重建后可恢复、无载荷条目 `canRestore:false`、磁盘载荷阻止 discard、Client 按 capabilities 显示恢复/丢弃、zstd 日志头重建 `projectKey`。测试 178 → **186**。

## [0.3.12] — 2026-10-29

0.3.9 那一轮三方审计留下的 15 条，这次全部清掉。其中一条是**锁毒化**：一次删不掉的锁文件会让后续所有删除/恢复一直返回 `E_LOCK_BUSY`，直到重启进程。

### Fixed

- **锁毒化（P1）**：`release()` 删不掉锁文件时，过去只 `warn` 一句就走人 —— 残留锁的 `owner.pid` 是**自己这个活进程**，而 stale 判定对活 owner 永不放行，于是下一次 `acquire()` 必定失败，之后每一次 mutation 都是 409，只能重启。现在 release 失败会把锁体降级成 `{pid: null, at: 0}`（并把 mtime 拨到纪元），下一次 acquire 按"无主且超龄"立即破锁；实在写不进去才留 warn。
- **PID 复用**：心跳每 5 秒刷新一次 mtime，所以"十拍未刷新"（`staleMs * 10`）就按残留锁处理并告警，不再出现"这个 pid 恰好被别的进程复用、于是永远破不了锁"。
- **队列超时不再撒谎**：计时器过去从入队一直武装到结束，操作其实已经开跑时仍返回"没有执行"。现在操作一开始就 `clearTimeout`，只有真正还在排队时才报 `E_QUEUE_TIMEOUT`。
- **客户端预算不再比宿主早 60 秒**：`/preview` 与 `/state` 的 `limits` 新增 `queueTimeoutMs`（宿主实际使用的队列预算），客户端优先用它；过去客户端只按锁预算推算，宿主的队列预算比它多 60 秒，于是"还在跑"看起来像超时失败。（0.3.18 更正：当时只有 `/delete` 真正读取了该字段，四类 `/trash/*` 仍用固定 `195s`，比宿主 `240s` 预算短——见 0.3.18。）
- **`running` 不再被兜成 `false`**：`gateway.inspect()` 的 `running: fromList?.running ?? false` 让"宿主没说"和"已停止"无法区分，`lifecycle.js` 的 fail-closed 分支成了死代码。现在保留 `undefined`，并且 `probeRunning()` 能回答时以它为准（`agents.get(id)?.status === 'running'`）。
- **空闲会话又能删了**：硬删闸门过去看 `live`（"宿主还知道这个会话"），空闲会话也满足，于是 `stopLiveSessions: false` 时所有空闲对话都删不掉。现在看 `session.running`；宿主不报状态时才按严格读法（未知视为在跑）。
- **`capabilities` 不再是死字段**：回收站行的「恢复」/「彻底删除」按 `entry.capabilities.canRestore/canPurge` 置灰，不再让用户点了才知道会被拒。
- **新错误码有文案了**：`E_QUEUE_TIMEOUT`、`E_ABANDONED` 补上中英文案。
- **审计标题对称**：purge/discard 记录统一写 `title: null`（键保留），delete/restore 仍写真实标题，消费者不必按 action 分支解析。
- **`trash.update()` 不再写垃圾 manifest**：条目读不到时返回 `null`，而不是把 `null` 展开成 `{trashId: null, ...}` 写进目录 —— 那种目录永远列不出、恢复不了、也 discard 不掉。
- **manifest 的 `sessionId` 要过校验**：它会被 `join` 进 workspace 路径，手改 manifest 不能借 `..` 把清扫指到别处。
- **路径守卫 fail-closed**：`performRestore` 在组合没提供 `isInsideSessionsRoot`/`isInsideTrashDir` 时改为拒绝（过去默认放行，等于守卫可选）。
- **确认令牌不再被部分失败烧掉**：只有**整批零失败**时才作废 token；部分失败或全部失败都保留，可用同一个 token 重试剩余项（token 绑定 `(ids, mode, includeMemory)`，重放只会重跑同一计划）。
- **没有 connection 层时 `/state` 仍可读**：过去整站 401，面板只能显示"未授权"，用户无从得知该配 `requireConnection: false`。现在 `/state` 返回 200 并带 `connectionFence: false`，会话列表与回收站照旧 401。

### Tests

- 新增 8 条：锁降级后可再次获取、十拍未心跳破锁、`limits.queueTimeoutMs` 与 `TRASH_LOCK_BUDGET_MS + 60s` 一致、无 fence 时 `/state` 可读而其它端点 401、部分失败后 token 仍可用、`capabilities` 出现在条目上、越界 `sessionId` 的 manifest 不可读、缺路径守卫时拒绝恢复。测试 170 → **178**。

## [0.3.11] — 2026-10-27

0.3.10 的修漏。上一版把「30 天自动清理」接上了，但三位独立审计各自复现出同一批问题：**后端真的在删，前端一个字都没说**，而且插件被关掉之后它还在删。本版把 8 条全部修掉。

### Fixed

- **自动清理的提示根本不会显示**（高，必现）：`client.js` 读的是 `state.trashRetentionDays`，而 Host 把它放在 `state.limits.trashRetentionDays` —— 于是横幅与每行的"N 天后自动清理"永远不渲染，用户看到的只是条目某天凭空消失。现在统一走 `retentionInfo()`，从 `limits` 读，并优先使用 Host 下发的每条 `daysLeft`（浏览器时钟偏差不会再承诺一个 Host 不认的日期）。
- **`enabled: false` 拦不住后台清理**（高，数据销毁）：`sweepExpiredTrash()` 只看 `trashRetentionDays`，不看总开关；`lib/index.js` 的 60 秒/6 小时定时器也无条件注册 —— 用户关掉插件后 HTTP 全部 503（连回收站都打不开），后台却仍在按保留期永久删除条目和记忆包。现在清扫第一行就判 `config.enabled !== true`，禁用时定时器干脆不注册。读接口仍然可用（能看到箱子里有什么），只是不再自动删。
- **打开回收站会等写锁，甚至顺手删掉本次要列出的条目**（中）：`trashList()` 里是 `await sweepExpiredTrash()`，清扫要取跨进程 mutation 锁（预算 180 s，队列预算再加 60 s），而客户端 15 s 就超时 —— 一次 restore/purge 进行中打开回收站，看到的是空白页，重试还会复用同一个 in-flight 请求。现在列表只 `void sweep()`，清扫在后台跑，`GET` 不再有删除副作用。
- **无人值守时可能删掉"复活的会话"**（中）：`performPurge` 对 soft 条目会在会话又能被解析时 quiesce 并硬删。手动清理时这是对的，但 30 天后的定时器不该替用户做这个决定。现在清扫遇到 `mode: 'soft'` 且会话仍可解析的条目会跳过（记 `E_SESSION_ALIVE`，留给用户自己处理）。
- **清理不可见**（中）：`/trash` 现在带 `lastSweep: { at, purged, failed }`，面板会写明"Host 已在后台自动清理 N 条"；审计行也显示 `source`，自动清理与手动彻底删除不再长得一模一样。
- **失败重试无退避**（低）：单条失败从"每 5 分钟无脑重试"改为指数退避（5 min → 10 → 20 …，上限 6 h），并保留失败原因。
- **`daysUntilExpiry()` 是死代码**（低）：现在 Host 在 `serializeEntry()` 里真的用它，每条带 `daysLeft` 与 `expiresAt`；顺带修掉"已恢复的条目也显示倒计时"和"0 d"两种空头承诺。
- 单次清扫上限（20）不再在两处各写一遍常量，`retention.js` 导出 `DEFAULT_MAX_PER_RUN` 给 Host 复用。

### Tests

- `test/retention.test.mjs` 8 → 10 条（默认上限共用、永不清理的行不给倒计时）；`test/client-module.test.mjs` 新增 1 条，直接断言 `__retentionInfo()` 对**真实 Host 形状**（`limits.trashRetentionDays`）的解读；`test/api.test.mjs` 52 → 55 条（禁用不清理、列表不等锁、每条带倒计时）。测试 164 → **170**。

## [0.3.10] — 2026-10-27

回收站「30 天后自动清理」。这一版把一个**从 0.3.0 起就写在配置里、但从来没人读**的旋钮（`trashRetentionDays`）真正接上了逻辑。

### Added

- **`lib/core/retention.js`**：纯函数选期 —— `selectExpired(entries, { retentionDays, now, limit })` 只挑 `status: 'trashed'`、`deletedAt` 可解析且早于窗口的条目，最旧优先；`daysUntilExpiry()` 供 UI 显示剩余天数。任何"说不准"的输入（`retentionDays <= 0`、`deletedAt` 缺失/非法、`trashId` 为空、`now` 非有限值）一律**不清**，宁可留着让人自己删。
- **Host 侧清扫**：`lib/host/api.js` 新增 `sweepExpiredTrash({ force })`，`trashList()` 每次先扫（5 分钟节流）；`lib/index.js` 另加 6 小时定时（启动后 60 秒先扫一次，`unref` 不影响退出）。清扫走与「永久清除」**完全相同**的 `performPurge`，并且在跨进程 mutation 锁内**重新读 manifest、复判 `entryCapabilities().canPurge`**（scan 发生在锁外，期间条目可能已被恢复），单次最多 20 条，单条失败不中断整轮。
- **UI**：回收站面板顶部写明"条目在删除 N 天后自动清理"（`trashRetentionDays: 0` 时不显示），每行显示"N 天后自动清理"。
- 审计：自动清理的记录与手动彻底删除同形，额外带 `source: 'retention'`，可与用户操作区分。

### Changed

- `config.schema.json` 里 `trashRetentionDays` 的说明改为实际行为（每 6 小时 + 每次列表时检查，0 = 关闭）。

### Tests

- 新增 `test/retention.test.mjs`（8 条纯函数用例），`test/api.test.mjs` 追加 3 条集成用例（过期条目被下一次列表清掉、`0` 关闭清扫、从未提交的残留条目永不清扫）。测试 153 → **164**。

## [0.3.9] — 2026-10-27

0.3.8 的紧急修复：**所有删除都会被拒绝**，返回 `409 E_ABANDONED`（"The client disconnected before this request ran; nothing was changed."）。0.3.8 发布后不到一天即被用户在使用中撞到。

### Fixed

- **`clientGone()` 把每一个正常请求都当成"客户端已断开"**：0.3.8 为了修 R-01（客户端中止后 Host 照样执行），在 `lib/host/api.js` 里加了断连检测，其中一条是 `req.destroyed === true`。但 Node 的 `IncomingMessage` 在请求体被读完后就自动 destroy 可读侧，所以**任何一次正常 POST 在读完 body 之后 `req.destroyed` 都是 `true`**（Node 24 实测：`{req.destroyed:true, req.aborted:false, req.complete:true, res.destroyed:false, res.socket.destroyed:false}`）。结果是删除、恢复、彻底删除、丢弃四条路由全部在开跑前被判为"客户端已断开"。
  现在只用**能在正常请求中存活**的信号：`res.destroyed`、`res.writableEnded`、`res.socket`/`req.socket` 的 `destroyed`。`req.destroyed` 与已废弃的 `req.aborted` 不再参与判定，代码注释里记了实测值，避免以后有人再加回去。
- 新增回归用例 **"queue: a fully read body is not a disconnect"**：构造一个 `req.destroyed/readableEnded/complete` 全为 `true` 的请求，断言删除仍然成功、会话确实进了回收站。0.3.8 的写法会让这条用例失败。

### Maintenance

- 测试 152 → **153**；`lib/version.js` 与 `package.json` 同步到 0.3.9。

## [0.3.8] — 2026-10-26

技术方案评审团（架构 / 安全 / 验收三方）对 0.3.7 的复核结论是 15 条问题、142 条测试全绿但 **NEEDS WORK**。本版把它们全部修掉，测试 142 → **152**。

### Fixed — 数据安全

- **ARCH-1 删除崩溃后记忆永久孤儿**：`lib/core/cascade.js` 的记忆步骤只改内存里的 `entry.memory`，从不落盘。若在"记忆已导出"与"manifest 写入 `status: 'trashed'`"之间崩溃，条目会停在 `pending` 且 `memory.total = 0`，而真实 bundle 只存在于 `<trashId>/memory/<adapter>/bundle.json`；此后 restore（"nothing left to restore"）、discard（"still holds memory files"）、purge（"cannot be purged"）三条路全部拒绝，用户没有任何出口。现在导出后立即 `trash.update(entry.trashId, { memory: bundle })`（失败先 `memory.restoreEntry(bundle)` 补偿再抛）；恢复路径在 `includeMemory` 为真但 manifest 说没有记忆时，用新增的 `memory.readExported()` 从磁盘重建摘要。
- **ARCH-1 次生风险**：恢复成功后原本无条件 `trash.remove()`，记忆未回灌时会删掉唯一副本。现在只有 `memory/` 目录确实为空（`ops.hasFiles` 探测，异常按"仍有文件"处理）才删条目，返回值新增 `memoryLeftOnDisk`。
- **R-02 缺 `sessions` 服务时硬删运行中会话**：`lib/host/gateway.js` 的 `isLive()` 原先只看 `sessions`，而宿主的运行判定看 `agents`。现在两个信号任一为真即视为 live，不再跳过 quiesce。
- **ARCH-3 运行态未知被当成"没在跑"**：`lib/host/lifecycle.js` 的 `inspectRunning()` 现在对"探针与 inspect 都给不出布尔值"的情形 fail-closed 返回 `true`，由 `liveDrainMs` 的 deadline 兜底并回滚归档。

### Fixed — 可用性

- **ARCH-2 / R-01 请求永久挂起（P0）**：两层都有问题，一并修。
  - 跨进程锁 `lib/core/file-lock.js`：stale 分支删不掉锁文件时**无 sleep、无 deadline**，实测 3 秒内自旋 3235 次、永不返回。现在每轮都 `sleep`、循环顶部检查预算，连续 3 次删不掉即抛 `E_LOCK_BUSY`；stale 判定改为"pid 可证明已死 → 立即破锁 / 无 owner 只按 age / **持有者活着绝不按 age 破**"（长 GC 不再放第二个写者进来）。
  - 进程内队列 `lib/host/api.js` 的 `serialize()`：`mutationChain.then` 没有任何预算，客户端中止后 Host 照样执行。现在队列预算 = `lockTimeoutMs + 60s` 宽限，超时抛新增的 `E_QUEUE_TIMEOUT`(503)；并在"开跑前"与"拿到跨进程锁后"各查一次客户端是否已断开（`clientGone()`），断开则抛新增的 `E_ABANDONED`(409)，绝不落盘。
- **R-07 软删静默掐断当前回合**：软删同样 `archiveSession(id, { stopActivity: true })`，会中断正在跑的回合。`lib/core/policy.js` 现在对 `mode === 'soft' && live` 给出明确 warning，预览页在点击前就会显示。
- **R-03 恢复后把"已归档"变成"可见"**：`inspect()` 原先 `archived: fromList?.archived ?? false`，而 `controller.list()` 不保证携带归档态。现在以 `workspaceRegistry` 为权威（`state.archived.has(id) || fromList?.archived === true`，pinned 同理），恢复才真正"回到删除前的状态"。
- **ARCH-5 能力判定口径分裂**：新增 `entryCapabilities(entry, disk)` 统一 restore/purge/discard 的判定，`serializeEntry()` 额外输出 `capabilities`，避免再出现"UI 给按钮、三个接口全拒"的死胡同。

### Fixed — 安全加固

- **S1 鉴权层异常时 fail-open**：`connection.requestRejection()` 抛错原先被 `catch { rejection = undefined }` 吞掉并放行。现在记 `logger.error` 并返回 503 `E_INTERNAL`；任何非 `undefined/null` 的拒绝值一律拒绝（`401`→401、`403`→403、其它→503）。
- **S5 无 connection 服务时本机任意进程可删**：新增 `config.requireConnection`（**默认 `true`**）。组合里没有 `connection` 服务时，所有路由返回 401 `E_UNAUTHORIZED` 并提示如何显式降级；`config.schema.json` 已同步。
- **S2 非法回收站 id 变成目录存在性探测**：`discard` 入口先过 `isTrashId()`，`trash.entryDir()` 也改抛 `DeleteError('E_BAD_REQUEST')` 而不是普通 `Error`（原先逃逸成 500，且与 404 可区分）。
- **S3 manifest 可指向任意路径**：恢复前校验 `sessionLog.from` 必须在 `sessionsRoot` 内、`sessionLog.to` 必须在回收站目录内，否则 `E_TRASH_CONFLICT`。
- **S4 彻底删除后标题仍留在审计里**：purge / discard 的审计记录不再写 `title`；`/trash/audit` 的返回统一过 `redactDetails()`，绝对路径不上线。

### Maintenance

- 测试 142 → **152**：新增"stale 锁删不掉必须报错而不是自旋"、"非法 id 必须 400"、"鉴权层抛错必须 503"、"客户端已断开不得执行"、"记忆 bundle 必须落盘"、"pending 条目可从磁盘恢复"、"manifest 越界必须拒绝"、"purge 审计不含标题"、"软删运行中会话必须有 warning"、"无 connection 服务默认被拒"。
- `lib/version.js` 与 `package.json` 同步到 0.3.8。

## [0.3.7] — 2026-10-24

### Fixed

- **深色主题下主按钮文字不可见（「确认按钮消失」）**：`.dc-btn-primary` 用 `--dsw-alias-brand-primary` 作填充、却把文字写死成 `#fff`。该 token 是**会随主题反转的填充色**：浅色主题为 `neutral-bluish-1000`（rgb(15,17,21)，近黑），深色主题为 `neutral-bluish-50`（rgb(249,250,251)，近白）。于是深色主题下是「近白底 + 白字」，对比度约 1.04:1，删除成功对话框右下角只剩一个白块。改为填充用 `--dsw-alias-button-primary-fill`、文字用 `--dsw-alias-label-primary-inverted`（浅色 = 白、深色 = `neutral-bluish-800` rgb(53,54,56)），悬停改用 `--dsw-alias-button-primary-hover` 并去掉 `filter:brightness(.94)`。新增用例把这条配对钉住，防止再用字面色值。

## [0.3.6] — 2026-10-24

对应 `AUDIT-2026-10-24-desktop-web-rc3.md` §7 的四条「建议动作」（A2 / A3 / A5 / A6）。同一节的 A1、A4、A7、A8 复核后判定为产品取舍（不申报未直接消费的 client 依赖、不导出 `Config` 以免设置页脱离非表单语义、归档读保留双源缓存、`missingSessionPaths` 保持成员判定），本版不改。

### Fixed

- **A3 `sessionController` 缺失时抛出的不是插件错误**：`lib/host/lifecycle.js` 新增 `peek()`，把 `ctx.get?.(name) ?? ctx[name]` 的整条退化读取留在 `try` 内。`??` 右侧的属性读会命中 cordis 的 Proxy trap（`cannot get property "sessionController" without inject`），异常类型不是 `DeleteError`，会绕过统一错误映射并让删除在归档前失败。现在 `sessionController` 明确视为可选服务：缺失时跳过 `cancel`，归档与 drain 检查照常执行。新增用例以抛异常的 getter 模拟裁剪组合，断言归档仍然发生。
- **A6 运行中判定永远落到 `inspect()`**：`lib/host/gateway.js` 的 `probeRunning()` 改为主探 `agents.get(id)?.status === 'running'`（与宿主 `dsh-api-session-controller` 列表行的判据一致），旧的 `Session.running/active/busy` 字段探测降为兜底。删除前置的「是否运行中」现在真正走廉价的实时探测，不必为每次判定重读会话。
- **A2 事件数列恒为 `—`**：`stat()` 从不返回 `eventCount`，旧代码读的正是这个不存在的字段。活跃会话改用 `Session.seq`（会话存储将其定义为日志长度，精确、纯数值读，不触发已废弃的 `snapshotEvents()`）；已落盘的非活跃会话没有便宜的精确来源，继续返回 `null`、由 UI 显示 `—`，不拿投影游标冒充精确值。新增两个用例（活跃 = 精确值、非活跃 = `null`），并把测试夹具的 `stat()` 改成 0.2.1 的真实形状（去掉 `eventCount`），避免此前的假绿。

### Added

- **A5 `engines.dsh`**：`package.json` 声明 `"dsh": ">=0.2.1-rc.2"`（本插件的实测下限）。该键在安装/声明时由版本闸门读取，运行时不强制；不设上界，因为更晚的版本尚未验证。

### Maintenance

- 测试 138 → **141**（api 41 → 44：活跃/非活跃事件数、无 `sessionController` 的裁剪组合、agents 三态运行判定）。
- `lib/version.js` 与 `package.json` 同步到 0.3.6（`manifest` 用例守门）。

## [0.3.5] — 2026-10-22

对应 `AUDIT-2026-10-22-desktop-web-compat.md`：把 0.3.4 之后一直只存在于工作树的修复正式发布，并落地该报告 §9 的全部建议。

### Fixed

- **C-01 前缀部署下所有 API 丢失路径前缀**：`client.js` 新增 `apiUrl()`，用 `new URL('.', document.baseURI)` 归一化 base 并去掉 `API_PREFIX` 的前导斜杠，改为文档相对解析。`dsh web --public-url https://host/ui/` 下不再 404；桌面 `dsh-app://app/` 行为不变。0.3.4 的 tarball 仍带此缺陷（`new URL('/conversation-recycle-bin/api…', base)` 会替换整个 base 路径）。新增回归用例断言三种 base（根、`…/ui/`、`…/ui/index.html`、`dsh-app://app/`）解析结果。
- **C-02 回收站写操作超时短于宿主排队**：客户端 `TRASH_MUTATION_TIMEOUT_MS = 195s`，宿主 `TRASH_LOCK_BUDGET_MS = 180s`（此前 15s / 30s）。批量删除进行中再点恢复/彻底删除，不再出现"界面报错但宿主已执行"。
- **C-08 锁预算用例一直是红的**：该用例用软删除条目测 `discard`，而软删除按设计保留会话日志，`performDiscard` 必然返回 `E_TRASH_CONFLICT`（409）。改为 seed 一个从未提交的 `pending` 条目（无 `session/`、无 `memory/`），api 用例数 40 → 41 全绿。此前 0.3.4 的 `npm test` 因该用例无法通过而不能作为发布门禁。

### Added

- **C-03 `allowedHosts`**：反代部署的精确 authority 白名单（`host`、`host:port`、`[v6]:port`）。裸主机放行任意端口，带端口的条目只放行该端口；带 scheme/路径/userinfo/通配符的条目会被丢弃并写入 warnings。默认 `[]` = 仅回环，与 0.3.4 行为一致。这样不必为了让反代可用而整体打开 `allowNonLoopback`。`config.schema.json`、`cordis.patch.yml`、README §4.2 同步。

### Changed / Performance

- **P-01 `/trash` 双扫描合并**：`trash.scanAll()` 一次 `readdir` 产出 `{entries, unreadable}`，每条目只读一次 manifest，读取用 8 并发（此前 `listAll` + `scanUnreadable` 各扫一遍，合计 2 次 readdir + 2N 次读，且 `listAll` 串行）。0/50/200/500 条实测 1.2/17.2/63.3/156.3 ms → **1/4.9/14.4/38.1 ms**。
- **P-02 `/preview` 记忆索引只解析一次**：适配器按 `mtimeMs:size` 缓存已解析快照，`probe()` 与 `countSessions()` 共用；本适配器每次写索引后主动失效，其他进程改写由 stat key 识别。21000 节点（1.9 MB）单条预览 39.2 → **28.9 ms**（剩余部分是单次读盘 + 解析的固有成本）。
- **P-05 设置页按 tab 懒加载**：挂载/切换只拉当前 tab 需要的接口（回收站 `/trash`、批量 `/sessions`、审计 `/audit`），`/state` 仅在挂载与变更后取；刷新期间面板不再卸载，改为顶部细条指示，滚动位置与输入焦点不再丢失。对应把每次刷新 4 个请求（≈31 KB）降为 1–2 个。
- **P-04 宽限等待可见化**：彻底删除模式下对话框说明"刚使用过的对话可能多等约 1.5 秒"；提交超过 1.2s 后显示"仍在执行：正在确认没有其他 DSH 实例写入该对话"。等待本身（`foreignWriterGraceMs`）是安全设计，未取消。

### Maintenance

- 测试 131 → **138**（api 41、client 22、core 15、memory 13、cascade 15、feedback 19、manifest 9、trash-audit 4）。
- README 状态 0.2.2 → 0.3.5，用例计数与设置页/反代说明同步。

## [0.3.4] — 2026-10-20

对应 `AUDIT-2026-10-20-last3-versions.md` 的四条非阻塞隐患 N1–N4，以及测试驱动下新发现的 P3 回归 N5。

### Fixed

- **N1：批量删除中途限流会静默丢尾项**：`deletePlan` 循环里 `!reservation.ok` 分支的 `break` 改为 `continue`。0.3.3 之前当第二 Host 在 preflight 与 take 之间抢走额度、或 `sessions.length > limiter.remaining`（跨进程 / 时间窗滑动）时，第一条被拒之后的所有 session 既不进 `results` 也不进 `failures`——一次 50 项批量 + 20/min 上限下，第 22–50 项从 UI 反馈里凭空消失。`continue` 让每一项各得一条 `E_RATE_LIMITED` 记录；首个项目预算不足直接抛 429 的既有契约不变。新增 `test/api.test.mjs` 用例：monkey-patch limiter 让 take 从第二次起即失败，断言 3 项批量 → 1 结果 + 2 失败。
- **N2：审计 `tail()` 字节窗口对齐到 `\n` 时丢一条完整记录**：`start > 0` 分支不再无条件 `rawLines.slice(1)`——先读 `start-1` 一字节，`\n` 意味着窗口从行首开始，`rawLines[0]` 是完整 JSON 保留；否则才丢。同时 `CHUNK` 抽为 `createAuditLog({ tailWindowBytes })` 便于回归。新增 `test/trash-audit.test.mjs` 用例：对齐窗口断言三条完整记录全在，偏移 1 字节窗口断言撕裂片段被正确丢弃。
- **N5（连带发现）：`tail()` 从未真正做窗口读**：Node `fs.readFile(path, {encoding,flag,signal})` 不接受 `start/end`，0.3.3 P3「只读尾部 256KB」的实现其实每次仍全量读盘。改用 `fsApi.open(filePath, 'r')` + `FileHandle.read(buffer, offset, length, position)` 的位置化读，`stat` 也走 handle；`fsApi` 类型签名加 `open`。修复后 5MB 审计文件 tail 只吃 256KB 内存，与 P3 原意一致。
- **N3：HTTP 反馈通道对自定义鉴权头也强加 `Bearer ` 前缀**：`deliverHttp` 现只在 `authHeader === 'Authorization'` 时前缀 `Bearer `（RFC 7235 语法的合法要求），其它如 `X-Api-Key` / `x-goog-api-key` 直接发送裸 token——多数非 `Authorization` 中转拒绝 Bearer 前缀，此前配任何自定义头都会 401。默认 `Authorization` 通道逐字节不变。新增 `test/feedback.test.mjs` 双 case 用例（Bearer vs 裸 token）。
- **N4：`visitorAsFrom: true` 的 UI 提示未说明与常见发信方冲突**：`feedback.emailHintAsFrom` 词条中英各扩写为完整句子，说明「QQ / 163 / Gmail 一类要求 From 与登录账号一致会拒收，仅允许任意 From 的中继才生效」。行为不变、配置不变。

### Changed / Maintenance

- 回归测试：`api` 38 → 39、`feedback` 18 → 19、`trash-audit` 3 → 4；总 128 → **131 全绿**。

## [0.3.3] — 2026-10-19

本次修复对应 `AUDIT-2026-10-19-review.md` 的 S1–S3、P1–P5、R1–R4 与 M 项；每条均带回归测试。

### Security

- **S1：`Host` 头不带端口时同源端口比较被恒真绕过**：`requestPort === ''` 时旧表达式退化为 `originPort === originPort`，任意端口的 Origin 都通过。现在缺失端口按 Origin 自身 scheme 的默认端口归一（http→80、https→443），`Host: 127.0.0.1` + `Origin: http://127.0.0.1:9999` 被拒为 `403 E_FORBIDDEN_ORIGIN`，而 `http://127.0.0.1`（无端口）仍放行。

### Fixed

- **S2：未知 GET 路由误报 405**：路径不存在时 GET/POST 统一返回 `404 E_NOT_FOUND`，405 只保留给「路径存在但方法错误」。
- **S3：损坏/缺失 manifest 的回收站目录永久隐身**：新增 `trash.scanUnreadable()`（missing / corrupt / unreadable 三类），`/trash` 把它们列为 `status: 'unreadable'` 的 incomplete 项；`discard` 对目录存在但清单不可读的条目走 `performDiscard` 的磁盘检查——空目录可强制清理，仍持有 `session/` 日志或记忆文件则拒绝（`409 E_TRASH_CONFLICT`），不再只能手动删盘。
- **P1：live drain 轮询每轮全量重建会话列表**：`inspectRunning` 先走新增的 `gateway.isRunning(sessionId)` 内存存活表探针（`running/active/busy` 布尔），探针答不出才回退全量 `inspect()`，批量删除多个 live 会话时不再线性放大 `controller.list()` 与工作区扫描。
- **P2：`/trash` 每次全量读盘解析 manifest**：加 1.5s TTL 缓存，delete/restore/purge/discard 成功后主动失效。
- **P3：`/audit` 全量读 5MB 再解析**：`tail()` 只读尾部 256KB 块、丢弃首条残行，malformed 只统计窗口内。
- **P4：跨进程锁等待 30s 短于批量最坏耗时**：`/delete` 锁预算按 `min(900s, 15s + 16s×批量数 + 每 live 会话的 drain 窗口)` 估算，大批量不再被第二个 Host 误判 `E_LOCK_BUSY`。
- **P5：全部 blocked 时仍做全量记忆计数**：`blocked.length > 0` 时跳过 `countForSessions`，返回 `{total:0, skipped:true}` 形状。
- **R1：请求体超限后继续读完整个 body**：超限立即 `finish(413)`，慢速超大请求不再占着连接。
- **R2：反馈投递失败也扣每小时额度**：`takeSlot` 返回 `release()`，传输失败 catch 里先退还槽位再抛 `E_FEEDBACK_TRANSPORT`；成功投递才计数，SMTP/HTTP 临时故障不会把用户锁一小时。
- **R3：批量列表按 soft 固定裁决，与 `defaultMode` 脱节**：`/sessions` 每行裁决改用 `config.defaultMode`；`stopLiveSessions:false` + hard 默认时，不可删的 live 行直接标 `deletable:false`。
- **R4：失败的删除项也占每分钟额度**：`limiter.take(1)` 改为带 `release()` 的预留，单条失败在 catch 里退还槽位，只有真正成功的删除计入窗口；首个 item 预算不足直接抛 429 的既有契约不变。

### Changed / Maintenance

- **M2：会话 ID 正则去重**：抽出 `lib/core/ids.js` 的 `SESSION_ID_PATTERN`，`api.js` / `gateway.js` 共享，删除两处本地副本。
- **M4：`/state` 不再外泄记忆适配器绝对路径**：只输出 `{id,label,available,reason}`，`storePath` 不离开 Host。
- **M1：删除无引用的死 CSS `.dc-mode-preferred`**。
- **M3：`npm run check` 改为 `scripts/check-syntax.mjs` 遍历 `lib/**/*.js` + `client.js` 逐个 `node --check`**（原链式清单只覆盖 3 个文件，新增/改名模块不会再漏检）。
- 回归测试：`feedback` 17 → 18、`core` 13 → 14、`api` 34 → 38；新增覆盖 S1 无端口 Host、S2 未知路由 404、S3 损坏清单列出/清理/冲突、R2 失败退额度、R3 默认模式裁决、R4 失败退额度。

## [0.3.2] — 2026-10-18

### Fixed

- **`feedback.visitorAsFrom` 在 HTTP 通道静默失效**：HTTP 通道此前固定发送配置的 `from`（未配置则省略字段），`visitorAsFrom: true` 只在 SMTP 通道生效。现在 HTTP 通道同样在显式开启且访客填写了邮箱时把访客邮箱作为 `From`；默认配置下发送的请求体逐字节不变。
- **邮件正文把访客邮箱标注为发件人**：正文上下文里的 `from / 发件人` 行改为如实的 `visitor / 访客邮箱`。此前无论 `visitorAsFrom` 是否开启，该行都把访客邮箱标成发件人，与真实 `From`（发信账号或访客邮箱）不符；`reply-to` 行保留不变。

## [0.3.1] — 2026-10-18

### Added

- **表单改为让用户填写自己的邮箱**：反馈对话框里原来的「联系方式」换成「你的邮箱（选填）」`type="email"` 输入框，客户端与 Host 双重校验（必须是 `a@b.cc` 形状、≤200 字）。格式不合法直接以 `400 E_FEEDBACK_INVALID` + `details.field === 'email'` 拒绝，而不是默默发一封无法回复的邮件。
- 新增配置项 **`feedback.visitorAsFrom`**（默认 `false`）：访客填写的邮箱默认写入 `Reply-To`，并在正文的 `from / 发件人` 行展示；设为 `true` 时同时作为 `From`——只有允许任意发件人的中继才行，QQ/163/Gmail 会拒收（要求 From 与登录账号一致）。`/state.feedback.visitorAsFrom` 会同步给前端，用于切换输入框下方的提示文案。

### Changed

- 邮件正文上下文字段由 `contact:` 改为 `from / 发件人:` + `reply-to:` 两行；HTTP 通道的 `reply_to` 取自访客邮箱。
- `test/feedback.test.mjs` 16 → 17 个用例（新增 `resolveSender` 发件人策略单测、非法邮箱拒绝）；`test/client-module.test.mjs` 20 → 19（删除一条逐字节重复的用例外壳，行为覆盖不变），全量仍为 122。`README.md` §9.2 增加 `visitorAsFrom` 行与「发件人不是访客邮箱」排查项；`config.schema.json` / `cordis.patch.yml` 同步新键。

### Fixed

- **删除当前会话后的结果对话框会被兜底刷新抹掉**：Host 无法原地关闭该会话时会 arm 一次兜底刷新，原来是固定 900ms 后 `location.reload()`，弹窗里的「部分失败明细」根本来不及看。现在结果对话框会等用户关闭（按钮 / Escape / 点遮罩）后再刷新，5s 只是对话框被晾着的安全网；关闭时还会 `clearTimeout` 掉安全网计时器，避免关掉之后又被刷一次。对应文案 `dialog.reloadHint` 由「会话列表将自动刷新」改为「关闭本对话框后会刷新会话列表」。
- **反馈表单的邮箱校验顺序与 Host 相反**：客户端先判超长再判格式，300 字的地址会提示「不是邮箱」，而 Host 对同一次提交回的是「太长」。现在两边统一为「先形状、后长度」（对齐 `lib/host/feedback.js:241-250`）。
- **「记忆不可用」的原因混进英文硬编码**：无可用存储时 `not detected` 直接拼进中文文案。改用词条 `state.notDetected`（中英各一条）。
- **反馈表单的校验提示只在「输入过」时出现**：只用 Tab 扫过表单、一个字符没改的用户会看到一个禁用的提交按钮却看不到原因。现在「改过」或「离开过任一字段」（`dirty || touched`）即显示提示。
- **`noValidate` 挂在 `div` 上**：这是 form 的属性，放在对话框的 `div` 上无效，属误导性死属性，已删除（本组件不含 `<form>`，本身也不会触发原生校验）。
- **`test/client-module.test.mjs` 里有一条逐字节重复的用例**：同一段 `test('client: the active locale …')` 出现两次（HEAD 即如此），实际独立用例 19 条而计数写 20。删掉重复的一份，覆盖不变。

## [0.3.0] — 2026-10-18

### Added

- **设置页「反馈」横幅（`feedback` 配置段 + `POST /conversation-recycle-bin/api/feedback`）**：设置页最上方新增一条「反馈」横幅（主色按钮，位于标题之上；`dc-feedback-bar`），表单含类型（问题 / 建议 / 其他）、标题、正文、可选联系方式，并自动附带插件版本、平台与语言（不含任何对话内容）。提交时按钮进入「正在发送…」禁用态，成功后弹 toast 并关闭对话框，失败按错误码给出可读原因。Host 侧 `lib/host/feedback.js` 负责校验、渲染与投递：标题 4–120 字、正文 10–4000 字、联系方式 ≤200 字（Host 复核，客户端只是提前禁用按钮）；每条反馈每小时默认最多 5 条（`feedback.rateLimitPerHour`），全部从操作者自己的邮箱发出。
- **两种投递通道，均为环境变量注入凭证**：`http`（`DSH_CRB_MAIL_API_URL` + `DSH_CRB_MAIL_API_TOKEN`，POST JSON）与 `smtp`（`DSH_CRB_SMTP_URL`，按需 `import('nodemailer')`）。`nodemailer` 只声明为 `optionalDependencies`（`^10.1.2`），装不上不影响插件其余功能，缺失时明确返回 `reason: nodemailer-missing`。收件人/发件人由配置项 `feedback.to` / `feedback.from` 给出，**环境变量 `DSH_CRB_FEEDBACK_TO` / `DSH_CRB_FEEDBACK_FROM` 优先于它们**（同一份包被多人/多机使用时不必改配置文件）；`feedback.to` 默认即维护者收件箱，以 `b64:<base64>` 形式随包分发（避免公开 tarball 中出现可被正则抓取的 `name@domain`；属混淆而非加密，解码器在 `lib/host/feedback.js`，明文地址同样可用），`feedback.from` 默认留空并复用 SMTP 连接串里的用户名（服务商要求 From 与登录账号一致）。**任何凭证都不进配置文件、不进代码库**。
- **反馈通道与删除开关解耦**：`enabled:false` 只关闭删除；`/state.feedback` 单独报告 `enabled`、`transport`、`toConfigured`。通道未配置时设置页不渲染按钮，直接请求也返回 `503 E_FEEDBACK_DISABLED`（带 `reason: not-configured | disabled | off`），而不是在点击后才失败。
- 新增错误码 `E_FEEDBACK_DISABLED`(503) / `E_FEEDBACK_INVALID`(400) / `E_FEEDBACK_RATE_LIMITED`(429) / `E_FEEDBACK_TRANSPORT`(502)；投递失败只记错误码与 HTTP 状态，**正文、标题、联系方式不进 Host 日志**。
- **收件地址以 `b64:<base64>` 打包**：默认收件箱不再以明文 `name@domain` 出现在 `cordis.patch.yml` / `config.schema.json` / README / CHANGELOG 中，避免公开 tarball 被正则抓取。这是**混淆而非加密**——解码器 `decodeAddress()` 就在 `lib/host/feedback.js` 里，拿到包的人总能还原；明文地址与环境变量照旧可用。

### Changed

- `npm test` 增加 `test/feedback.test.mjs`（16 个用例：配置归一化、通道判定、校验/渲染、HTTP 通路、失败状态、限流窗口、未配置、SMTP 缺依赖、两条路由用例），用例总数 104 → 122（按 `^test(` 逐文件实测校正；本行原写 106 → 121 为陈旧错值）；`npm run check` 增加 `lib/host/feedback.js` 语法检查。
- `cordis.patch.yml` / `config.schema.json` 增加 `feedback` 默认段（`to` 默认为维护者公开反馈邮箱、`from` 留空、`transport: auto`、`rateLimitPerHour: 5`）。

## [0.2.2] — 2026-10-18

对 0.2.1 的双环境（桌面/网页）全面审计修复轮。问题编号对应 `AUDIT-2026-10-17-desktop-web.md`；每个问题在该文档中都有平台、复现条件、原因与修复方向的完整记录。

### Security

- **删除路由接入 DSH `connection` 门禁（P1-1）**：插件路由此前完全绕过 `connection.admit()` 与 `connection/request` 瀑布流——桌面端安装更新或退出时，更新任务只排空经过 `/api` 的在途请求，一个耗时删除会被直接截断。现在变更路由先过 `ctx.connection.requestRejection(req)`（401/403 短路），再进 `ctx.waterfall('connection/request', …)`：桌面更新门禁借此返回 503 并等待在途变更，删除事务不会被杀在半路。
- **跨进程 mutation 锁（P1-6）**：桌面端与 `dsh web` 共享同一个 `<DSH_HOME>/delete-conversation/` 时，两个 Host 可能同时读改写 manifest 与审计。所有 mutation（delete/restore/purge/discard）现在在进程内串行链之外再抢 `<dataDir>/mutation.lock` 跨进程文件锁（`{pid,nonce,at}` 注册 + 心跳 + stale 判定，nonce 匹配才删除）；抢不到锁返回可读的 `E_LOCK_BUSY`，而不是写坏同一份 manifest。
- **同源校验比较完整 authority（P3-4）**：原先只比主机名，`http://127.0.0.1:3000` 的 Origin 与 `Host: 127.0.0.1:8080` 会被判同源。现在比较主机名 + 有效端口（缺失端口按 Origin 自身 scheme 归一），「同源校验」名实相符。
- **错误详情脱敏（P2-10）**：`DeleteError.details` 里的绝对路径（`indexFile`/`lockFile`/`from`/`to`/ENOENT 文案等）不再原样进入客户端响应，只保留 basename 级信息，与「客户端只拿计数与状态、不拿文件句柄」的契约对齐；Host 日志侧不变。

### Fixed

- **灵枢锁协议不兼容：请求可能永不返回（P0-1）**：适配器把「锁文件存在」当锁（`open(lockPath,'wx')`），而 md_cg 的 `FileLock` 是 OS 级建议锁、锁文件永远是 0 字节且从不删除——只要灵枢跑过一次，`wx` 必然 `EEXIST`；判 stale 后进入一条既无 sleep、又在超时判断之前的忙循环，Windows 上请求永不返回并堵死整个 mutation 队列（本机审计里连续 3 次 hard+记忆删除因此回滚）。现在改用插件私有锁 `_index.json.conversation-recycle-bin.lock`：pid/nonce 注册、心跳续期、stale 判定、忙等超时（`E_LOCK_BUSY`），**永不触碰也永不删除** md_cg 的永久锁文件。0.1.3 的「0 字节无主锁超过 5s 清除」经核实是误判（0 字节是 md_cg 锁的常态），相关表述已从 README/CHANGELOG 更正。
- **灵枢索引直写不在其写协议内：节点可能回放复活（P0-2）**：md_cg 的持久化是「快照 `_index.json` + `_index_log/` 追加分片，装载时重放」。插件过去只重写快照，被删节点的记录留在分片里，下次装载会把节点加回来而正文已在回收站——典型「索引有条目、文件不存在」的幽灵节点。现在删除追加 `{"id, e:null}` 墓碑分片、恢复追加节点记录分片，`_t` 取「现在」与「最新分片时间 + 1ms」的较大值，保证重放时我们的记录排在最后：已删节点不会复活、已恢复节点不会被旧墓碑覆盖。
- **设置页批量删除的确认框被设置弹层遮住（P0-3）**：设置弹层是 `createPortal(..., document.body)` 的 `position:fixed; z-index:1000`，插件对话框挂在 `.overlayLayer{z-index:20}` 内，遮罩的 `z-index:1000` 只是该 stacking context 内的值，跨不过父级的 20。确认框现在同样 portal 到 `document.body`、层级取 1100；toast 一并处理，恢复/清理的成功反馈在设置页里也可见了。
- **live 会话跳过 foreign-writer 检查（P1-2）**：`assertNoForeignWriter` 开头就是 `if (session.live) return`——而 `quiesce` 只能停**本进程**的 Agent，另一端 Host 的 writer 恰好是本进程视角下的 live 会话，最需要保护的场景被豁免。现在所有模式都做 mtime 复检（grace 窗口通常在 `quiesce` 期间已满足，额外成本是一次 mtime 扫描）。
- **软删除条目恢复失败把会话变成孤儿（P1-3）**：`catalog.restore` 的 undo 无条件 `detachSession`，而软删除的会话本来就在工作区里（归档只是隐藏），回滚把它从侧栏彻底摘掉。现在 undo 只反转本步**实际做过**的变更（是否 attach、是否 unarchive），软删除回滚时重新归档。
- **未完成条目没有恢复入口（P1-4）**：`IncompleteEntries` 只渲染「清理」，但 `discard` 对仍持有 `session/` 的条目会拒绝，UI 提示「请改用恢复」却没有恢复按钮。现在按 `hasSessionLog` 渲染「恢复」按钮（调用已有的 `/trash/restore`），死条目有了出口。
- **记忆导出失败留下永久卡死的条目（P1-5）**：`exportSession` 失败后已写出的 bundle 目录不删，manifest 又没记 memory，恢复与 discard 都拒绝。现在 catch 里还原文件后删除未登记的 bundle 目录。
- **恢复不恢复原位置（P2-1）**：`insertSessionBefore` 要求会话已在 `sessionIds` 里，被 detach 的会话不在，于是必然走 catch 前插到列表顶部，快照的 `nextSessionId` 从未生效。现在先 `attachSession` 再 `insertSessionBefore(id, anchor)`。
- **软删除 purge 的崩溃窗口（P2-2）**：日志已移进条目但 manifest 未写回 `sessionLog`，崩溃后一次恢复可能把仍躺在条目里的 `session/` 一并删掉。现在移动成功后立即更新 manifest；恢复/discard 都先检查磁盘上的 `session/`，不只信 manifest。
- **多适配器恢复边恢复边删 bundle（P2-3）**：第一个适配器成功后 bundle 即被删，第二个失败时条目永远无法重试。现在全部适配器成功后才统一删除 bundle。
- **`defaultMode` 是死配置（P2-4）**：对话框固定 `useState('soft')`，schema 却承诺「Initial mode selected in the confirmation dialog」。现在从 `/state` 的 ui flags 读取 Host 配置的默认模式。
- **语言检测读错字段（P2-5）**：`dsh-client-locale` 快照结构是 `{active, locales, revision}`，插件找 `snapshot.locale ?? snapshot.id` 恒不中，回退 `navigator.language`——DSH 设置里切语言不生效。现在读 `snapshot.active`。
- **`resolveDshHome` 不展开 `~`（P2-6）**：`DSH_HOME=~/dsh-data` 会在 cwd 下创建字面量 `~` 目录，回收站/审计落到错误位置。现在按官方口径展开 `~`/`~/`/`~\` 后 resolve。
- **批量全选被单个不可删会话卡死（P2-7）**：`/preview` 只要一个 id 被策略拒绝就整批不签发 token，客户端禁用按钮且只显示第一条原因。现在 `/sessions` 每行带 `deletable` 裁决与原因，复选框禁用、hint 追加「无法删除: \<原因\>」，全选只选可删项。
- **批量变更超时上限小于最坏耗时（P2-8）**：客户端 `30s + 5s × 数量` 上限 180s，50 个 live 会话可超时后 Host 继续执行、token 已消费。现在 `/preview` 返回 `planTimeoutMs`，客户端按计划规模设超时。
- **`readJsonBody` 不处理请求中止（P2-9）**：客户端发 body 期间断开（超时/关页）时 `end` 永不触发，Promise 不 settle 并堵死 mutation 链。现在监听 `aborted`，以 `E_BAD_REQUEST` 拒绝。
- **每次激活打印 3 条假告警（P3-1）**：`cordis.patch.yml` 把可空字段写成 `null`，`readString` 只接受 `undefined`/string。现在 `null` 作为「未设置」接受。
- **深色主题 live 警告框不跟主题（P3-2）**：`--dsw-alias-text-warning`/`--dsw-alias-fill-warning` 在 0.2.1-rc.2 不存在（实际是 `--dsw-alias-state-warn-label`/`-tertiary`），回退成浅色块。已改用真实变量。
- **桌面 `dsh-app:` 信任分支过宽（P3-5）**：桌面转发已剥离 Origin，该分支在真实链路里不触发；若保留则任何注册 `dsh-app:` scheme 的 Electron 应用都会被视同源。现收紧为 `protocol === 'dsh-app:' && hostname === 'app'`（与 DSH 自身 `origin === "dsh-app://app"` 口径一致），作为纵深防御保留。
- **会话 id 正则不接受 `.`（P3-6）**：DSH `encodeSegment` 允许 `.`/`_`/`-`，fork/自定义 id 会被误拒。已放开。
- **工作区路径大小写比较不一致（P3-7）**：`workspaceFor` 对**所有**路径 `toLowerCase()`，Linux 上 `/a/Foo` 与 `/a/foo` 误配；UNC 未按 Windows 语义处理。现在只对盘符路径与 UNC 根小写，POSIX 路径保持大小写敏感。
- **审计 `source` 固定 `web-ui`（P3-8）**：桌面端发起的操作也记成 `web-ui`，平台取证时误导。现在按 `process.versions.electron` 记 `desktop-ui`/`web-ui`。
- **批量软删除的硬删除文案分支不可达（P3-9）**：`dialog.hardWarning`（「请输入 DELETE」）在 `expectedPhrase === ''` 时不会渲染，hard 模式永远一键。已删除该文案。
- **记忆适配器标签半本地化（P3-10）**：lingshu 的 label 是中英混合常量、`none` 是英文 reason，英文界面里会出现中文。现在 `adapterLabel`/`adapterReason` 按当前语言本地化，未知 key 原样透出。
- **`/sessions` 每行误判 orphan**：`loadList` 只按 membership 解析 workspace，行上无 `workspace` 对象，`evaluateSessionPolicy({workspace: undefined})` 恒为 false，批量选择器全灰。现在增加 cwd 包含回退（与 `inspect` 的 `workspaceFor` 一致）并在行上附 workspace 对象。

### Removed

- `locale/{en,zh}.json`（P3-3）：运行时从无加载方，客户端只读内联 `STRINGS`，JSON 的键集与内联表不同（改了不生效）。两个死文件已删除，`package.json` 的 exports/files 同步清理；manifest 测试现在断言「不发布 locale 资源，Client 内嵌两套文案」。

### Changed

- `BatchSessionRow` 从 `SettingsSection` 的内联 JSX 抽为纯组件并导出，行禁用态、原因文案与 `selectableSessionIds` 过滤因此可被测试直接覆盖（P2-7 的验证基础）。

### Tests

- 104 checks (was 84); added full-authority origin comparison (含异端口/默认端口归一/`dsh-app://app` 信任与 `dsh-app://evil` 拒绝), connection `requestRejection`/waterfall 两道闸, cross-process mutation lock (`E_LOCK_BUSY`), batch-scaled plan timeout, per-row deletable verdict + reason, audit source (desktop/web), mid-body abort → 400, portal-into-body overlay (有空 payload/打开时两种形态), restore action for incomplete entries, batch row disabling with reasons, `defaultMode`/locale `active` from `/state`, adapter localization (per-locale fresh load), md_cg shard-log tombstones, multi-adapter restore atomicity, untracked bundle cleanup.

## [0.2.1] — 2026-10-18

### Fixed

- **包元数据缺少 `repository`**：`package.json` 里没有 `repository` / `homepage` / `bugs` / `author`，npm 页面因此没有源码链接；更关键的是 awesome-dsh-plugin 的 `scripts/probe-npm.mjs` 只在 npm 包的 `repository` 字段回指同一个 GitHub 仓库时才把包写进 `data/npm-map.json`，缺了它市场拿不到 npm 安装源。四个字段已补齐，代码与运行时行为无变化。

## [0.2.0] — 2026-10-17

### Changed

- **Renamed** the package from `dsh-delete-conversation` to `dsh-conversation-recycle-bin`: the old npm name is owned by another author (`jiuling`, 1.0.1, a different implementation). The Client module id, the Cordis row id (`conversation-recycle-bin`), the HTTP prefix (`/conversation-recycle-bin/api`), the private header and all docs now use the new name.
- **Compatibility:** durable data stays under `<DSH_HOME>/delete-conversation/`, so existing recycle-bin entries and the audit trail remain visible after the rename; the storage namespace is intentionally not migrated. A profile must replace the old bundle entry with the new package name and restart DSH.

### Fixed

- **记忆计数自相矛盾**：`preview.memory.adapters[].count` 用 `Object.values(Map)` 求和（对 `Map` 恒为 `[]`），所以每个可用适配器都显示 0 条、而 `memory.total` 却非 0。现在按填充 `bySession` 的同一批查找累加，`Σ adapters[].count === total`。
- **失败的删除永久卡在回收站**：删除含记忆的会话时，记忆阶段回滚成功后 bundle 目录仍留在条目里，`POST /trash/discard` 因此判定「仍持有记忆文件」而拒绝，而 `restore`（status ≠ `trashed`）与 `purge`（status ∉ `trashed/restored`）也拒绝 —— 条目再也无法清理。现在 `restoreEntry` 在数据放回后删除已消费的 bundle 目录，未完成条目恢复可清理。
- **`quiesce` 失败会把会话静默归档**：live 会话在 `liveDrainMs` 内停不下来时，`quiesce` 在抛错前尚未登记逆操作，整笔回滚后会话仍处于「已归档」（活动已停、会话列表隐藏）状态。现在归档的逆操作在等待之前登记，超时先撤销归档再抛 `E_POLICY_LIVE`。
- **catalog 半途失败留下旁路修改**：hard 模式 `remove()` 依次执行 unarchive → unpin → detach，某个后续步骤失败时没有任何逆操作，回滚后会话仍处于「已取消归档/已取消固定」，等于一次失败的删除悄悄把会话放回了列表。现在每完成一步即登记该步的逆操作，失败时按逆序先还原。
- **未完成条目本来无法恢复**：`performRestore` 只接受 `trashed`，但 `discard` 的提示语却说「请改用恢复或彻底删除」，构成死路。现在 `pending / failed / restoring / purging` 也可恢复：只执行 manifest 仍记录着 payload 的步骤（例如日志或 catalog 缺失时只把记忆放回），失败时沿用原状态而不再升格为 `trashed`；确实已无 payload 的条目则明确拒绝并提示改用 `discard`。
- **客户端本地化判断不一致**：`t()` 对 locale id 做小写归一而 `errorText()` 没有，遇到 `ZH-CN` 这类混合大小写 id 时错误文案回退英文、同屏其他标签仍是中文。两者现在共用 `isZhLocale()`。
- **`GET /state` 泄露宿主绝对路径**：响应中的 `storage.{trashDir,auditFile,dataDir}` 未被任何客户端使用，且与本模块「客户端只拿计数与状态、不拿文件句柄」的契约相冲突，已移除。
- **locale 资源文案与实际行为不符**：`locale/{en,zh}.json` 的 `dialog.memoryCount` 写成「删除记忆」（实际是移入回收站）、`dialog.modeHardHint` 写成「从磁盘移除、回收站清理后不可恢复」（实际在回收站条目被清理前仍可恢复），已按实际语义更正。

### Tests

- 84 checks (was 77); added per-adapter count/total consistency, failed-delete → discard cleanup, quiesce rollback + un-archive, catalog half-failure rollback, restore-from-incomplete-entry (3 cases), mixed-case locale text.

## [0.1.5] — 2026-10-17

### Fixed

- 批量**部分失败**不再被客户端当成「宿主拒绝」：`/delete` 完成即返回 `ok: true`（并附 `partial` 标志），`results` / `failures` 同时可见；客户端对旧宿主 `ok:false` + `results/failures` 的响应也按结果处理。此前成功的会话已删除、列表却不刷新，界面只显示英文 `The Host refused the request.`，`dialog.partial` 永远不可达。
- `/delete` 的拒绝保留真实策略码（`E_POLICY_LIVE` / `E_POLICY_PROTECTED` / `E_POLICY_ROOT` / `E_NOT_FOUND`…），不再一律写成 `E_POLICY_ORPHAN`，客户端因此能显示正确的中文原因。
- 批量上限与限流不再互相打架：新增 `limits.effectiveBatch = min(maxBatchSessions, 本分钟剩余额度)`，`/preview` 与 `/delete` 都按它校验；批量页超限时禁用按钮并提示，避免 21–50 的批量必然 429。额度为 0 时 `/preview` 直接返回带 `retryAfterMs` 的 429，不再让用户填完确认框才失败。
- 0.1.3 的无主锁修复补齐：等待预算只在锁为 0 字节时延长到 `ownerlessLockStaleMs + 500ms`（有内容的锁仍用调用方的超时），否则 2.5s 超时仍会早于 5s 判死；锁句柄写入失败时会关闭句柄并删除锁文件，不再遗留 0 字节锁。
- 回收站不再吞掉未完成条目：`GET /trash` 同时返回 `incomplete`（failed/pending/restoring/purging），设置页单独展示并可「清理」（`POST /trash/discard`，需输入 `DELETE`）；清理前检查磁盘上的 `session/` 与 `memory/` 副本（不只信 manifest），仍保存数据的条目会被拒绝并提示改用恢复/彻底删除。本机此前 3 条 `failed` 条目对 UI 完全不可见。
- 客户端变更请求超时按批量大小计算（`30s + 5s × 数量`，上限 180s），不再固定 15s；超时提示明确说明"操作可能仍在后台继续"。此前 8 个 live 会话的硬删除会在服务端仍在执行时先报超时，且 token 已被消费。
- `ui.showRowAction` / `ui.showHeaderAction` 真正生效：客户端启动时读一次 `/state`，按标志隐藏「…」菜单项与头部按钮。
- 0.1.4 设置页「批量删除」在删除后不刷新：新增 mutation 通知，设置页订阅并重取会话/回收站；同时清理已不存在的选中项。
- 0.1.4 当前会话关闭依赖 `uiWorkspace.clearArchivedCurrent/clearMain`（宿主声明为 private）：两者都不存在时回退整页刷新，不再留下"日志已被移走"的幽灵会话。
- 失败后重新预览保留已输入的确认短语（此前每次限流/过期都会清空，批量需重输数量）。
- `performRestore` 的内存步骤在回滚时不再调用 `undefined` 撤销函数。
- 新增 `E_POLICY_FOREIGN_WRITER` 与 `foreignWriterGraceMs`（默认 1500ms）：硬删除移动日志前复检最新 mtime，日志仍在增长（另一个 DSH Host 正在写）则中止，降低桌面端与网页端同时运行时的写坏风险。
- `PLUGIN_VERSION` 改由 `lib/version.js` 提供并与 `package.json` 断言一致（此前长期停在 `0.1.0`）；客户端补齐 `E_INTERNAL` / `E_NOT_FOUND` / `E_BAD_REQUEST` / `E_TRASH_*` / `E_FORBIDDEN_*` 等错误的中文文案。
- 确认 token 超过 512 个时只淘汰最旧的，不再一次性清空所有打开中的计划。

### Tests

- 77 checks; added partial-batch wire shape, real refusal code, effective batch limit, incomplete-entry listing/discard, foreign-writer guard (both directions), fresh ownerless lock, client partial payload, private-method reload fallback, UI-flag hiding, version consistency.

## [0.1.4] — 2026-10-17

### Changed

- 删除、恢复、回收站清理成功后不再整页刷新：Client 通过宿主 `sessions.refresh()` 原地拉取会话列表；若删掉的正是当前打开的会话，再用 `uiWorkspace.clearArchivedCurrent()` / `clearMain()` 关闭当前视图，回到空白页。恢复只刷新列表，不打断当前会话；回收站清理只刷新回收站本身。
- `window.location.reload()` 仅作为兜底：宿主缺少 client `sessions` 服务或刷新接口失败时才启用，避免升级到旧宿主后留下过期列表。

### Tests

- Tests: 64 checks; added `client: updates the shell in place after a mutation`（原地刷新、关闭当前会话、恢复不打断、兜底重载四条路径）。

## [0.1.3] — 2026-10-17

### Fixed

- 彻底删除在「对话框显示未找到关联记忆」时仍失败：灵枢适配器的 `exportSession()` 过去无论有没有要迁移的节点都会获取 `_index.json.lock`；灵枢遗留的 0 字节锁（例如 `_sustain` 写入异常退出）会让每次删除等待 2.5s 后报 `E_MEMORY_FAILED: The memory store is busy`。现在**先读索引、零个可删节点直接返回空 bundle，不取锁、不等待**；非空导出仍在锁内重新计算节点，保持并发安全。
- 无主锁（0 字节、无 pid）超过 `ownerlessLockStaleMs`（默认 5s）即判定为崩溃遗留并清除，不再被 `staleLockMs=120s` 长时间阻塞；带内容的锁仍是原有 120s 阈值。索引只有几十 KB，5s 不会误判正常写入。
- 删除失败的报错不再一闪而过：Client 的 `load()` 重新预览时会清空 `error`，导致失败横幅在重载后立刻消失、按钮看起来「没反应」。现在失败后的刷新使用 `{ preserveError: true }`，错误保留在对话框中。
- Tests: 63 checks; added `a conversation with no linked memory does not need the store lock` and `an ownerless stale lock is broken instead of blocking forever`.

## [0.1.2] — 2026-10-17

### Changed

- 「彻底删除」不再要求输入 `DELETE`（批量也不再输入数量）：在确认框里点删除按钮即执行。Host 仍要求 `/preview` 签发的单次 token（绑定排序后的 sessionIds + includeMemory + mode，TTL 120s），因此过期、篡改、重放的计划仍会被拒绝；批量**软删除**仍输入数量，回收站「永久清除」仍输入 `DELETE`（不可逆操作）。
- Client 在 hard 模式下不再渲染确认短语输入框；live 会话「会先停止该会话」的警告保留。
- Tests: 61 checks; added `batch: permanent deletion is one click, with no batch-size phrase`, updated hard/live/rollback tests to delete without a phrase.

## [0.1.1] — 2026-10-17

### Fixed

- 彻底删除曾被 live 会话策略挡住：DSH 会在内存中保留最近用过的会话（`live: true`），即使空闲，hard 模式也直接返回 `E_POLICY_LIVE`，确认框因此禁用删除按钮，用户无法直接彻底删除。
- Hard 删除与回收站彻底清理现在先执行 `quiesce`：`sessionController.cancel` 取消当前轮次 → `workspaceRegistry.archiveSession({stopActivity:true})` 建立停止栅栏 → 在有界的 `liveDrainMs`（默认 2000ms）内轮询到 `running=false`，再移动日志；停不下来则整个事务回滚并报可读的 `E_POLICY_LIVE`。
- 配置项 `allowLiveSessionDelete` 由 `stopLiveSessions`（默认 `true`）与 `liveDrainMs`（默认 `2000`）取代；`stopLiveSessions: false` 仍可恢复严格拒绝。
- 确认框在 hard 模式选中 live 会话时显示「会先停止该会话」的警告，而不是禁用删除；live 会话的 hard 删除保留归档墓碑，防止已排队的唤醒在日志移走后重建会话（恢复回收站条目时清除）。

## [0.1.0] — 2026-10-17

Initial implementation for DSH `0.2.1-rc.2` (Web profile).

### Added

- Host + Web Client two-half bundle, zero build (plain ESM + `window.__ModuleLoader__`), installed through `plugin_manager install_bundle`.
- Delete entry points:
  - `sidebar.workspaces.session.menu.item` row ("删除对话…", order 500) that closes the menu before opening the dialog;
  - `conversation.session.header.actions` icon action (order 100);
  - `settings.section` page (order 1300) with recycle bin, batch deletion and audit tabs;
  - `shell.overlay` dialog host, so the dialog survives the menu item's unmount.
- Confirmation dialog with soft-delete default, memory checkbox default OFF, live memory count from `POST /preview`, protected-entry count, and typed second confirmation (batch size for batches, `DELETE` for permanent deletion).
- Transactional cascade `memory → messages → session/catalog` with reverse-order rollback per conversation; batch items are independent transactions.
- Recycle bin under `<DSH_HOME>/delete-conversation/trash/`:
  - soft delete archives through `workspaceRegistry.archiveSession({stopActivity:true})` and keeps the log on disk;
  - hard delete moves the session log directory into the bundle;
  - restore/really-delete endpoints; purge requires the `DELETE` phrase.
- Memory adapters:
  - `lingshu`: `_index.json` schema 2 adapter keyed by the node `session` field; protected/immutable nodes preserved; cross-node `edges/depends_on/derived_from` references stripped on export and restored on rollback; holds the store's `_index.json.lock` and writes the restore bundle before rewriting the index;
  - `generic-json`: configurable JSON-index adapter for other local stores;
  - `none`: honest unavailable fallback (reports a reason instead of a misleading zero).
- Safety and audit:
  - same-origin check, private `x-conversation-recycle-bin: 1` header, loopback-only by default, body-size ceiling;
  - sliding-window rate limit (default 20 deletions/minute) and `maxBatchSessions` (default 50);
  - single-use confirmation tokens bound to `(sessionIds, includeMemory, mode)` with TTL;
  - JSONL audit trail with success / rolled-back / rollback-incomplete / denied / restore / purge records and size-based compaction;
  - policy refusals for protected ids, orphan sessions, subagent sessions, out-of-root workspaces and live-session hard deletion.
- No agent tool is registered: deletion remains a user-only authority.
- Configuration: `normalizeConfig` (strict defaults, safe fallbacks, warnings), `config.schema.json`, `cordis.patch.yml` defaults layer; deliberately no `Config` schema export (no schema-runtime dependency).
- Tests: 54 checks in seven files covering the required matrix (single delete, batch delete, memory checked, no permission, delete failure + rollback) plus manifest/locale/icon, a browser-free Client-half registration/render harness, and adapter round-trip tests.
- Docs: `README.md` (host contract, data model, cascade, safety, honest limitations), `INSTALL.md` (install, verification checklist, rollback, troubleshooting), this changelog.

### Fixed

- Client bundle registration id changed from `delete-conversation` to the package name `dsh-delete-conversation`. The boot graph keys every client row by `package.json#name`; a bundle registering under another id was treated as "loaded without registering", re-executed from its one-resource URL, and aborted web boot with `client-modules: duplicate factory registration for "delete-conversation"` plus `dsh-delete-conversation: import failed`. `test/client-module.test.mjs` now asserts the registration id equals the package name.

### Known limitations

- DSH exposes no official session-delete API; hard deletion is a plugin-owned offline move and must not run against a live writer.
- The 灵枢 adapter edits the md_cg index directly (with its lock) and does not write 灵枢's own `_deletions.jsonl` ledger; use `lingshu_cg op=forget` when that protocol is required.
- Hindsight (bank-scoped, disabled for DSH, no delete tool) and Mnemon documents (archive-only, cross-session) are intentionally not part of the default cascade and are reported as unsupported.
- The UI is validated at manifest/slot-contract level; visual acceptance requires a browser (see INSTALL §2.4).
