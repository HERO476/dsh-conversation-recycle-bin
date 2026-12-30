# AUDIT 索引（历史快照 ≠ 当前状态）

`AUDIT-*.md` 是**某一时点**的审查快照，写于对应日期所装的 dsh 版本与插件版本之上。
它们记录的是"当时发现了什么、当时修了什么"，**不能用来判断当前代码是否还有该问题**。
把历史 AUDIT 当检查清单逐条核对，最典型的后果是把已经修好的项当成未修项（例如
`r2.log` 里那条 `state: adapter diagnostics are redacted before they cross HTTP` 当时为失败，
现在已通过）。

## 当前状态的唯一判定顺序

```bash
npm run check            # 语法 + manifest
npm test                 # 全部套件（失败不中断，见 scripts/run-tests.mjs）
npm run check:host-api   # 静态契约：本机所装 dsh 是否仍与插件的用法一致
npm run check:host-runtime  # 运行态：插件是否真的挂载并应答（需要会话，见下）
```

前三条都不需要运行中的 Host。第四条需要一个真实 Host：

```bash
node scripts/verify-host-contract.mjs --launch=<桌面端 Host 启动 URL>
node scripts/verify-host-contract.mjs --cookie="dsh-auth-…=…"
node scripts/verify-host-contract.mjs --cookie-file=<导出的 cookie 行文件>
node scripts/verify-host-contract.mjs --token=<`dsh web` URL 里的 token>
```

桌面端不发 token：它用启动 URL 换一个 authority 绑定的 cookie（`authenticateWebHost`
在 Electron 主进程内完成），所以 `--launch` 是桌面载体上唯一可用的自检入口。

## 快照清单（全部为归档）

| 文件 | 日期 | 覆盖 | 状态 |
| --- | --- | --- | --- |
| `AUDIT-2026-10-17-desktop-web.md` | 2026-10-17 | 桌面端 / 网页端首轮 | 归档 |
| `AUDIT-2026-10-19-desktop-web-recheck.md` | 2026-10-19 | 上轮复检 | 归档 |
| `AUDIT-2026-10-19-review.md` | 2026-10-19 | 代码评审 | 归档 |
| `AUDIT-2026-10-20-last3-versions.md` | 2026-10-20 | 近三个 dsh 版本 | 归档 |
| `AUDIT-2026-10-21-desktop-web.md` | 2026-10-21 | 桌面端 / 网页端 | 归档 |
| `AUDIT-2026-10-21-optimization.md` | 2026-10-21 | 性能与结构 | 归档 |
| `AUDIT-2026-10-22-desktop-web-compat.md` | 2026-10-22 | 兼容性 | 归档 |
| `AUDIT-2026-10-24-desktop-web-rc3.md` | 2026-10-24 | 桌面端 / 网页端 | 归档 |
| `AUDIT-2026-10-29-desktop-web.md` | 2026-10-29 | 桌面端 / 网页端 | 归档 |
| `AUDIT-2026-11-30-desktop-web.md` | 2026-11-30 | rc.5 桌面端 + 隔离 rc.5 网页端 | 复查 0.3.29 / 修复 0.3.30 |
| `AUDIT-2026-12-02-desktop-web.md` | 2026-12-02 | rc.5 桌面端 / rc.5 网页端 / 0.2.3-alpha.3 网页端 / alpha.2 桌面壳静态比对 | 发现并修复 B1/B2（0.3.31） |
| `AUDIT-2026-12-13-desktop-web.md` | 2026-12-13 | 0.3.0-rc.1 桌面端 / 0.3.0-rc.1 隔离网页端全生命周期 | 发现并修复 B1–B5（0.3.34） |
| `AUDIT-2026-12-17-desktop-web.md` | 2026-12-17 | 源码同步至远端 `release/0.3.36`；**0.3.0-rc.3** 桌面端（静态契约 + 真实端口挂载）/ 隔离 0.3.0-rc.3 网页端全生命周期 + DOM 级 + auto-archive/批删/运行中会话 | 发现并修复 B1（诊断计数）/B2（GitHub #2 ENOENT）/B3（GitHub #1 半透明对话框）（0.3.37） |
| `AUDIT-2026-12-21-desktop-web.md` | 2026-12-21 | **0.3.0-rc.4** 桌面端（app.asar 静态契约 22/22 + 转发器核对 + 真实端口 401/404 探测）/ 隔离 rc.4 网页端（npm hoisted 布局；API 全生命周期 37/37 + DOM 入口 + auto-archive + 运行中软删 + 真实灵枢记忆库级联 10/10） | 插件运行时无新缺陷；发现并修复验收工具 B1（`verify-host-api` 读不懂 npm/hoisted 网页宿主树）/B2（快照 hostVersion 仍 rc.3）（0.3.38） |
| `AUDIT-2026-12-24-desktop-web.md` | 2026-12-24 | **0.3.0-rc.5** 桌面端（app.asar 静态契约 22/22 + 9988 真实端口探测 + 与 npm rc.5 关键包字节比对）/ 隔离 rc.5 网页端（npm hoisted 布局；API 全生命周期、运行中软删、真实灵枢记忆库级联 10/10、DOM 菜单/面板/头部入口/设置页/auto-archive） | 插件运行时无新缺陷；仅刷新快照 `hostVersion = 0.3.0-rc.5` 并登记基线（0.3.39） |
| `AUDIT-2026-12-27-desktop-web.md` | 2026-12-27 | **0.4.0-rc.1** 桌面端（app.asar 静态契约 22/22 + 7556 真实端口 404 取证）/ 隔离 rc.1 网页端（npm hoisted 布局；真实挂载、API 全生命周期 28/28、运行中会话软删/恢复与硬删/purge、真实灵枢记忆库级联 13/13、DOM 菜单/面板/头部入口/设置区/auto-archive） | 发现并修复 B1：`engines.dsh` 不包含 0.4 线导致 Host 跳过加载（阻断）；新增 0.4 回归线并刷新快照（0.3.40） |

## 2026-11-14 这一轮的口径

那一轮审查跑在 `@deepseek-ai/dsh-desktop 0.2.2-rc.3`（桌面端，内含
`@deepseek-ai/dsh-desktop-runtime 0.2.2-rc.3`）与插件 `v0.3.22` 上，结论内联在当次会话里，
没有另开 AUDIT 文件。它的可复跑部分已经固化进上面四条命令：

- `npm run check:host-api` 承担原来靠人肉比对的契约核对（路由 kind、handler 签名、
  `__ModuleLoader__`、`<id>/client.js`、四个 Slot、engines 范围）。
- `test/api.test.mjs` 的 `desktop shell:` 用例承担桌面转发器的请求头集合
  （`host`/`origin`/`cookie`/`sec-fetch-site` 被删后重新注入 cookie）这一层。
- `test/client-module.test.mjs` 的 `require` 守卫承担"客户端半体不依赖全局 require"，
  针对的是 `dsh-desktop 0.2.2-rc.1` 期间 renderer 报过的那条
  `Uncaught ReferenceError: require is not defined`（当时未能归因到本插件）。

以后再有新一轮审查，**新增一份 AUDIT 文件并在上表追加一行**，同时把其中可复跑的断言
移进上述脚本——文件是记录，脚本才是防线。

## 2026-11-30 这一轮的口径

- 桌面端：官方 stable `@deepseek-ai/dsh-desktop 0.2.2-rc.5`（`dsh-desktop-runtime 0.2.2-rc.5`），
  与官方 feed / npm `latest` 一致；本机为 `dsh-purge` 解包形态。
- 网页端：本机没有独立的 rc.5 `dsh web`（`profiles/web` 为空，旧共享 store 是
  `0.2.2-alpha.2`），因此用同一 rc.5 运行时在隔离 `DSH_HOME` 中启动网页 Host 取证。
- 结果：核心删除/恢复/彻底删除链路通过；确证 `/preview` 记忆原因字段泄漏绝对路径，
  以及 `verify-host-contract` 的 `--token` 与 `/dsh-memes-api` 两处假红。三处已在
  `0.3.30` 修复并在 rc.5 网页 Host 复验（`--token` 7/7）。详见
  `AUDIT-2026-11-30-desktop-web.md`。

## 2026-12-02 这一轮的口径

- 基线重新确认：官方 stable feed 与 npm `latest` 仍是 `0.2.2-rc.5`；本机官方桌面端就是
  `0.2.2-rc.5`。npm `alpha` 为 `0.2.3-alpha.3`，本机第三方桌面壳 “DeepSeek Harness
  Uncensored” 的上游是 `0.2.3-alpha.2`（独立 home `~/.dsh-uncensored`，未装本插件）。
- 结果：rc.5 桌面端/网页端无新缺陷（285/285、host-api 20/20、运行态 7/7、全生命周期通过）。
  `0.2.3-alpha.3` 上 `connection.requestRejection` 已被 Host 移除，插件的准入探测把
  “有连接层”误判为“无连接层”，除 `/state` 外全部 401（B1，阻断）；alpha.2 桌面壳同一断点。
- 自检工具 `verify-host-api` 不认 handler 的可选 `peer` 参数，在 alpha.3 上假红（B2）。
- 已在 `0.3.31` 修复 B1/B2 并补 3 例回归测试；复验见 `AUDIT-2026-12-02-desktop-web.md` 第 8 节。

## 2026-12-13 这一轮的口径

- 基线：官方 stable feed、本机桌面端（`resources/app.asar`）与 npm `next` 三方**同为
  `0.3.0-rc.1`**；npm `latest` 仍是 `0.2.2-rc.5`，两个 tag 分裂的状态未变。
- 网页端用 `test/.tmp/host030` 里新装的 0.3.0-rc.1 在隔离 `DSH_HOME` 起 `dsh web`，
  junction 挂载插件后跑全生命周期；`profiles/web` 里那份 `0.2.2-alpha.2` 不作为基线。
- 结果：0.3.0-rc.1 对插件**兼容**（host-api 21/21、运行态 6/6、软删/恢复/硬删/purge/
  审计/sessions/v7 checkpoint 标题/客户端 bundle，外加 headless Edge + CDP 的 DOM 级
  「删除对话…」菜单与确认删除全部通过）。本轮 4 个发现都在复查工具里（两个是同一个
  `[:(]` 正则缺陷的两种表现），1 个是运行时的日志世代写死（`.v5` 才显形）。
  已在 `0.3.34` 修复并补 9 例回归测试（301 → 311）。详见 `AUDIT-2026-12-13-desktop-web.md`。
- 桌面端 UI 仍未取 DOM：CUA 对 Electron 窗口 `getWindows()` 两次超时，进程无
  `--remote-debugging-port`，加它要重启应用。

## 2026-12-17 这一轮的口径

- 源码：`git fetch` 到 `github.com:443` 超时；经 GitHub API 确认远端最新是 **`release/0.3.36`（22becec，ahead 3 / behind 2 vs master）**，用 codeload tarball 下载并与工作区逐文件核对后同步（15 改 + 2 新）。远端 `master` 仍是 0.3.35（4184058）。
- 基线：桌面 `resources/app.asar` 的 `@deepseek-ai/dsh-desktop` / `dsh-desktop-runtime` 均为 **`0.3.0-rc.3`**（Cordis 4.2.1）；stable feed 与 npm `latest`/`next` 同为 `0.3.0-rc.3`。网页端用 `npm i @deepseek-ai/dsh@0.3.0-rc.3` 到 `test/.tmp/host033`，隔离 `DSH_HOME=test/.tmp/home033` 起 `--port 18184`。
- 结果：Host 契约 22/22、挂载冒烟 2/2、隔离网页 Host 全生命周期（软删/恢复/硬删/purge/审计/批删/运行中会话/auto-archive 钩子）与 DOM（会话菜单、会话头部操作、设置页区块、删除面板）全部通过。修复了 3 个在 rc.3 上复现的插件缺陷：`inspect()` 推高 `absent` 等列表诊断计数（0.3.36 新计数器显形）、默认无记忆库时原始 ENOENT 泄漏（GitHub #2）、半透明 overlay 主题下对话框透出正文（GitHub #1）。详见 `AUDIT-2026-12-17-desktop-web.md`。
- 桌面端仍未取 DOM/带 cookie E2E（禁止重启桌面应用），本轮桌面证据 = 直接读 `app.asar` 的静态契约 + 5622 真实端口 401/404 前缀探测；客户端修复的 DOM 证据来自同 rc.3 runtime 的隔离网页端。
- 复验：`npm test` 15 文件 / **317 例**（316 pass + 1 SKIP）；`npm run check` 通过；`check:host-api` 22/22；`host-contract.snapshot.json#hostVersion = 0.3.0-rc.3`；`check:host-mount` 2/2（`v0.3.37`）。

## 2026-12-21 这一轮的口径

- 基线：桌面 `resources/app.asar`（`dsh-desktop-runtime 0.3.0-rc.4`，Cordis 4.2.1，pid 31288，端口 12530）、Windows stable feed、npm `latest`/`next` 四方同为 **`0.3.0-rc.4`**；GitHub `master=abf5150`（v0.3.37）= 本地 HEAD = npm latest，无新提交。网页端用 `npm i @deepseek-ai/dsh@0.3.0-rc.4` 到 `test/.tmp/host034`，隔离 `DSH_HOME=test/.tmp/home034`，`dsh web --no-open --port 18185`。
- rc.3 → rc.4 逐文件哈希比对：Host 侧插件依赖的包内容一致（仅版本串）；客户端仅 bash description 可选处理与构建戳变化；桌面 `app.asar` 与 npm rc.4 的关键 Host 包 lib 字节一致（客户端差异为 CSS Modules 哈希）。
- 结果：**插件运行时无新缺陷**。桌面 `check:host-api` 22/22、真实端口 401/404 前缀探测通过；隔离 rc.4 网页端 `check:host-api`（修复后）22/22、`check:host-mount` 2/2、`verify-host-contract` 6/6、API 全生命周期 **37/37**、真实灵枢记忆库级联 **10/10**、DOM 级会话菜单/头部入口/设置页/自动归档钩子全部通过、控制台 0 错误。
- 发现并修复 **验收工具** 缺陷：`verify-host-api` 在 npm/hoisted 网页宿主树上把安装根私有 `package.json` 当 Host 清单（WARN + 引擎断言 SKIP），指包目录/scope 目录则 10 条假红 `package missing`（0.3.38 新增 `scripts/host-layout.mjs` 归一化三种 `--host` 写法并只接受 DSH Host 包名清单）；快照 `hostVersion` 刷新为 `0.3.0-rc.4`。新增 2 例回归测试。
- 复验：`npm test` 15 文件 / **319 例**（318 pass + 1 SKIP）；`npm run check` 通过；`check:host-api` 22/22（桌面与 npm 网页树三种写法）；`host-contract.snapshot.json#hostVersion = 0.3.0-rc.4`；`check:host-mount` 2/2（`v0.3.38`）。
- 未重启桌面应用（用户长期约束）；桌面带 cookie E2E/窗口 DOM、真实壁纸主题像素截图、双 Host 共享 DSH_HOME 并发写仍未验证。详见 `AUDIT-2026-12-21-desktop-web.md`。

## 2026-12-24 这一轮的口径

- 基线：本机桌面 `resources/app.asar`（`dsh-desktop-runtime 0.3.0-rc.5`，Cordis 4.2.1，pid 44944，端口 9988，12-23 更新）与 Windows stable feed、npm `next` 同为 **`0.3.0-rc.5`**；npm `latest` 仍是 `0.3.0-rc.4`。网页端用 `npm i @deepseek-ai/dsh@0.3.0-rc.5` 到 `test/.tmp/host035`，隔离 `DSH_HOME=test/.tmp/home035`，`dsh web --no-open --port 18186`。
- rc.4 → rc.5 逐文件哈希比对（388 包）：插件依赖的关键 Host 包内容一致（仅版本串）；实际改动为 `dsh-tool-pwsh` 的 `description` 可选、`dsh-client-ui-tool` 的 shell 状态行、`dsh-cua-windows` 原生二进制与构建戳。桌面 `app.asar` 与 npm rc.5 关键 Host 包 lib 字节一致。
- 结果：**插件运行时无新缺陷**。桌面 `check:host-api` 22/22、9988 端口 401/404 前缀探测通过；隔离 rc.5 网页端 `check:host-api` 22/22（安装根与包目录两种写法）、`check:host-mount` 2/2、`verify-host-contract` 6/6、API 全生命周期通过、运行中空白会话软删/恢复 4/4、真实灵枢记忆库级联 10/10、DOM 菜单/面板/头部入口/设置页/auto-archive 钩子全部通过、插件控制台 0 错误。
- 修复/登记：快照 `hostVersion` 由 `0.3.0-rc.4` 刷新为 **`0.3.0-rc.5`**（22 断言名不变），版本 `0.3.38 → 0.3.39`；无运行时代码改动。
- 复验：`npm run check` 通过；`npm test` 15 文件 / **319 例**（318 pass + 1 SKIP）；`check:host-api` 22/22（桌面与 npm rc.5）；`host-contract.snapshot.json#hostVersion = 0.3.0-rc.5`；`check:host-mount` 2/2（`v0.3.39`）。
- 未重启桌面应用（用户长期约束）；桌面带 cookie E2E/窗口 DOM、真实壁纸主题像素截图、双 Host 共享 DSH_HOME 并发写仍未验证。详见 `AUDIT-2026-12-24-desktop-web.md`。

## 2026-12-27 这一轮的口径

- 基线：本机桌面 `resources/app.asar`（`dsh-desktop-runtime 0.4.0-rc.1`，Cordis **4.3.0**，pid 19944，端口 7556，12-26 更新）与 Windows stable feed（releaseDate `2026-12-26T16:15:14.778Z`）、npm `next` 同为 **0.4.0-rc.1**；npm `latest` 仍是 `0.3.0-rc.5`，`alpha=0.4.0-alpha.3`。网页端用 `npm i @deepseek-ai/dsh@0.4.0-rc.1`（666 包）到 `test/.tmp/host040`，隔离 `DSH_HOME=test/.tmp/home040`，`dsh web --no-open --port 18187`。
- 发现并修复 **B1（阻断）**：`engines.dsh` 上界仍是 `<0.4.0-0`，0.4.0-rc.1 的 Host 据此**跳过加载整个插件**（`skipping profile bundle "dsh-conversation-recycle-bin" … incompatible`），桌面 7556 端口 `/conversation-recycle-bin/api/state` 404，隔离网页端 `/state` 404、`/sessions` 0 行。放宽为 `>=0.2.1-rc.2 <0.5.0-0` 并在 0.4.0-rc.1 上验收：Host 契约 22/22、真实挂载 2/2、运行态 6/6、API 全生命周期 28/28、运行中会话软删/恢复与硬删/purge、真实灵枢记忆库级联 13/13、DOM 菜单/面板/头部入口/设置区/auto-archive 全部通过、控制台 0 错误。
- 验收工具：`verify-host-api` 的 `REGRESSION_TESTED_HOST_LINES` 加入 `'0.4'`（新增 1 例回归测试）；`host-contract.snapshot.json#hostVersion` 用 `--write-snapshot` 刷新为 `0.4.0-rc.1`（22 断言名不变）；版本 `0.3.39 → 0.3.40`。
- 0.4 观察：`cordis` 4.2.1 → 4.3.0；会话存储引入 v0–v4 格式目录，zstd 会话日志要求**首帧只含一行 header**；`dsh-workspace` 新增 `deleteSession`（stock UI 无调用方，插件仍走可逆移动式删除，实测无冲突）；客户端/设置页大量改版但插件四个 Slot 与注入面仍成立。
- 复验：`npm run check` 10/10；`npm test` 15 文件 / **320 例**（319 pass + 1 SKIP）；`check:host-api` 22/22（桌面 app.asar 与 npm rc.1 两种写法）；`check:host-mount` 2/2（`v0.3.40`）。详见 `AUDIT-2026-12-27-desktop-web.md`。
- 未重启桌面应用：`plugin_manager set_bundle(enabled:true)` 触发 HMR `reconcileProfile`，运行中的桌面 Host **已就地加载 0.3.40**（`list_plugins` `include:conversation-recycle-bin` `fiberPhase:active`；7556 `/state` 404 → 401、未知路径 404）；桌面侧带 cookie E2E/窗口 DOM、0.5.x 线仍未验证。
