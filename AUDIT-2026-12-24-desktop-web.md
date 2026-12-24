# AUDIT 2026-12-24 — 桌面端 / 网页端（双方均为 0.3.0-rc.5）

> 快照：2026-12-24。取证基线插件 `0.3.38`，登记后为 `0.3.39`（本轮无运行时代码改动）。
> 历史 AUDIT 是当时快照，不是当前检查清单。`AUDIT-*.md` 不进发布 tarball。

## 1. 版本基线

| 载体 | 版本 | 依据 |
| --- | --- | --- |
| 官方桌面端（正在运行，pid 44944，端口 9988） | `dsh-desktop-runtime 0.3.0-rc.5` | `resources/app.asar/dsh/package.json`（`check:host-api` 直接读取）；内置 Cordis 4.2.1；`app.asar` 修改时间 2026-12-23 16:49 |
| Windows stable feed | `0.3.0-rc.5` | `download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml`（releaseDate 2026-12-23T08:50:19Z） |
| npm dist-tags | **`next=0.3.0-rc.5`、`latest=0.3.0-rc.4`**、`alpha=0.4.0-alpha.1` | `npm view @deepseek-ai/dsh dist-tags --json`；latest 尚未跟上 rc.5 |
| 网页端（隔离安装） | `@deepseek-ai/dsh 0.3.0-rc.5` | `npm install @deepseek-ai/dsh@0.3.0-rc.5` 到 `test/.tmp/host035`；`DSH_HOME=test/.tmp/home035`，`dsh web --no-open --port 18186`；Node v24.22.3 |
| 插件源码 | `0.3.38`（GitHub `master=3cb0462` = 本地 HEAD = npm latest） | 无新提交；工作区仅 `.trae/`、`r2.log` 两个既有未跟踪项 |
| 插件（登记后） | **`0.3.39`** | `package.json` / `lib/version.js` |

## 2. rc.4 → rc.5 差异（npm 树逐文件哈希对比）

同一 `npm install` 方式把 rc.4 / rc.5 分别装到 `test/.tmp/host034`、`host035`，对 `node_modules/@deepseek-ai/*` 388 个包按文件 SHA-256 对比（忽略 `package.json` 版本字段、`.map`/`.md`/`.txt`/`README.i18n.yaml`）：

- **插件依赖的关键 Host 包内容完全一致**，只有版本字符串：`dsh-host-webserver`、`dsh-session-persistence-jsonl`、`dsh-session-query`、`dsh-session-query-sqlite`、`dsh-session-projection`、`dsh-session-projection-cache`、`dsh-workspace`、`dsh-api-session-controller`、`dsh-api-workspace-controller`、`dsh-client-ui-slots`、`dsh-client-ui-renderer`、`dsh-client-ui-settings`、`cordis`（~4.2.1）。
- **实际代码改动**（除版本外）：
  - `dsh-tool-pwsh`（`lib/index.js`、`src/index.ts`）：`description` 改为可选（`args.description?.trim()`），与 rc.4 的 bash 对齐。
  - `dsh-client-ui-tool`（`lib/client.js`、`terminal-card-model.ts`、`bash-sample.tsx`）：新增 `isStatuslessShellCall` 与 `PROMOTED_MARKER`（后台提升的 shell 调用也渲染状态），`shellCall` 对无 description 的 bash 放宽。
  - `dsh-cua-windows` 原生二进制重建；`dsh-exec-host/lib/daemon.js` 版本注释；`dsh-client-ui-connectors` / `settings-account` / `settings-general` / `sidebar` / `timeline` 等仅内嵌版本串变化（逐字符 diff 只有 `0.3.0-rc.4 → 0.3.0-rc.5`）。
- **桌面 `app.asar` vs npm rc.5**：`dsh-host-webserver`、`dsh-client-modules`、`dsh-workspace`、`dsh-session-persistence-jsonl`、`dsh-session-query-sqlite`、`dsh-session-projection`、`dsh-session-projection-cache`、`dsh-api-session-controller`、`dsh-api-workspace-controller` 的 `lib` 字节完全一致。结论：rc.5 未触及插件依赖的契约面、归档事件、v7 投影结构、Client Slot 与 Settings 容器。

## 3. 静态门禁

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 语法 + manifest **10/10** |
| `npm test` | 15 文件 / **319 例**（318 pass + 1 按需 SKIP） |
| `npm run check:host-api`（桌面 app.asar rc.5） | **22/22 PASS** |
| `check:host-api --snapshot=host-contract.snapshot.json` | 22 断言名一致；快照 `hostVersion` 刷新为 **`0.3.0-rc.5`** 后自校验通过 |
| `verify-host-api --host=<npm 安装根>` / `<…/@deepseek-ai/dsh>` | 均 **22/22 PASS**（`@deepseek-ai/dsh 0.3.0-rc.5`，Cordis 4.2.1） |
| `verify-host-mount --host=<npm rc.5 的 dsh 包目录>` | 2/2 PASS（激活 + `/state` 200，`v0.3.38`） |

## 4. 桌面端取证（rc.5，未重启应用）

- 运行中的 Host 为 `DeepSeek Harness.exe` pid 44944（`dsh-desktop-host`，`DSH_PROFILE=desktop`，`DSH_HOME=C:\Users\34332\.dsh`），监听 `127.0.0.1:9988`；`profiles/desktop/node_modules/dsh-conversation-recycle-bin` 是指向工作区的 junction。
- 未认证真实端口探测：`GET /conversation-recycle-bin/api/state` → **401**、`GET /definitely-not-a-route-xyz` → **404**、`GET /` → **401**。
- `npm run check:host-api` 直接解析 `resources/app.asar`：`@deepseek-ai/dsh-desktop-runtime 0.3.0-rc.5`、Cordis 4.2.1、22/22。
- 桌面日志目录最新仍是 2026-12-13 的崩溃日志，12-23 更新与 12-24 启动未产生新的 host 崩溃日志。
- **边界**：按用户长期约束「禁止重启 DSH」，未重启桌面应用；桌面壳 launch URL / authority cookie 不对外泄漏，桌面端未做带 cookie 的 E2E 与窗口 DOM。桌面证据 = app.asar 静态契约 22/22 + 9988 真实端口探测 + 与 npm rc.5 关键 Host 包的字节级一致性。

## 5. 网页端运行态（隔离 rc.5 网页 Host）

### 5.1 启动与契约

- 启动日志：`[conversation-recycle-bin] API registered at /conversation-recycle-bin/api (… home035, mode=soft, memory=on …)`、`archive hook subscribed (archive → recycle bin)`、`dsh web: http://127.0.0.1:18186/?token=…`；stderr 无插件异常（仅有故意触发 `E_CONFIRM_PHRASE` 的请求日志）。
- `verify-host-contract --token=… http://127.0.0.1:18186`：**6/6 PASS**（GET / 200 · 51789 B、boot data 含包名、`/favicon.svg` 200、`/state` 200、state 契约字段 `v0.3.38`、projection `foreignVersion 0, malformed 0, absent 2`）。
- `verify-host-mount`：**2/2 PASS**；`verify-host-api --host=<npm 根>`：**22/22 PASS**。

### 5.2 夹具

`test/.tmp/home035` 隔离 home；5 个合成会话（A `回收站软删测试对话`、B `硬删除测试对话`、C `无检查点对话`、D `保持不动对话`、E `合成消息会话`，cwd = `test/.tmp/demo-ws-035`），日志为 rc.5 物理格式（首帧仅 header、第二帧 5 个事件），A/B/D 有 v7 检查点、C/E 没有；`.dsh-memory/data/mdcg` 写入 schema 2 的灵枢库（n1/n2 属 E、n3 protected、n4 属 C 且依赖 n1）。

### 5.3 API 全生命周期

| 场景 | 结果 |
| --- | --- |
| `/sessions` + `/state` 诊断 | 5 行；A/B/D 标题来自 v7；`total:5 absent:2 foreignVersion:0 malformed:0 unreadable:0` |
| 连续 3 次 preview C | 诊断不变（`absent` 不随 inspect 增长） |
| A 软删（含记忆开关，库不存在时） | 200；trash `mode:soft, status:trashed, daysLeft:30, canRestore/canPurge`；日志留盘；workspace 归档；`/sessions` `archived:true`；记忆适配器 `no-memory-store`（无 ENOENT） |
| A 恢复 | 200；workspace 移除归档；`/sessions` `archived:false` |
| B 硬删 | 200；活动目录消失；trash bundle 存在；`mode:hard` |
| B trash confirm → purge | 200；`phrase:"DELETE"`；B 检查点移除、trash 清空 |
| C+E 批删 | preview `phrase:'2'`；错句 400 `E_CONFIRM_PHRASE`；正确句 200、2 条 results；逐条恢复 200 |
| 审计 | 10 条记录，`malformed:0`，source `web-ui` |
| 运行中空白会话软删/恢复 | preview `events:3, sizeBytes:359, live:true`；删除 200；恢复 200 |
| D 未动 | 日志在位、未归档 |

### 5.4 真实灵枢记忆库级联（10/10）

- `/state` 灵枢适配器 `available:true`；preview E `memory.total=2, protected=1`。
- 带记忆硬删 E：200；live `_index.json` 仅剩 `n3,n4`，`n4.depends_on=[]`；`contextual/n1.md`、`n2.md` 移出，`n3.md` 保留；trash `memory:2`。
- 恢复 E：200；`n1,n2,n3,n4` 与内容文件、`n4.depends_on=['n1']` 完整还原。

### 5.5 DOM 级（headless Edge 159.0.4402.78 + CDP）

1. 关闭首启「预览版说明 → 继续」「开始使用 → 关闭」后，侧栏 `demo-ws` 与 `[data-row-key="session:…"]` 行渲染正常。
2. 真实指针悬停行 → 行内出现「会话“回收站软删测试对话”的操作」→ 菜单包含 Host 自带项与插件 `删除对话…`。
3. 点击 → `role="dialog"` 面板：`删除这个对话？` / `「回收站软删测试对话」将从会话列表中移除。` / `— 条日志记录 · 562 B` / `移入回收站（推荐）` / `彻底删除` / `同时删除该对话的关联记忆` / `未找到关联记忆`（该会话无关联记忆；隔离库存在，故不显示“存储不可用”） / `刷新` `取消` `删除`。
4. 点 `删除` → `已删除 1 个对话；移入回收站的记忆条目 0 条。`；关闭后行消失；`/trash` 出现 `mode:soft, origin:user` 条目；审计 `delete/soft/web-ui`。
5. **头部入口**：打开 D 后 header 出现 `aria-label="删除对话"` 按钮，点击打开同一面板，`取消` 关闭。
6. **设置页**：账号菜单 → 设置 → `对话删除`：`回收站、批量删除与审计留痕。`、归档自动清理状态与 `开启/关闭`、记忆适配器本地化（无 ENOENT）、`本分钟已删除 …`、回收站条目与 `恢复 / 彻底删除`；截图确认布局正常（无宽度塌缩）。
7. **自动归档钩子**：`POST /archive-auto/ack {decision:'on'}` → `/state.autoArchive` `effective:on, hookAvailable:true`；真实点击 D 行 `归档会话` → `/trash` 出现 `{mode:'soft', origin:'auto-archive', hold:'auto-archive', daysLeft:null}`；`/sessions` D `archived:true`；恢复后 `archived:false`。
8. **半透明主题回归（issue #1）**：`.dc-backdrop` `backdrop-filter: blur(6px)`；在 `.dc-dialog` 上覆写 `--dsw-alias-bg-overlay: rgba(255,255,255,0.25)`、`--dsw-alias-bg-layer-1: rgb(250,250,250)` 后 `backgroundColor: rgb(250, 250, 250)`（不透明）、`backgroundImage: linear-gradient(rgba(255,255,255,0.25), rgba(255,255,255,0.25))`。
9. 控制台：插件相关错误/警告 **0 条**。

### 5.6 排查后判定「不是缺陷」的现象

- 首次 DOM 运行出现 `rows: []`、`hovered:false`：首启「开始使用」全屏 mask（`_7dXmda_mask`，z-index 1000）尚未关闭，指针被遮罩接住。关闭后复测全部通过；这是测试脚本时序，不是插件缺陷。
- 某次对话框文案为 `未找到关联记忆`：隔离 home 存在灵枢库，目标会话 E 本身没有关联节点，故正确文案是“未找到关联记忆”，而非“存储不可用”；`/state` 与设置页的适配器状态仍为可用。
- 一次 `preview live session` 用例失败：脚本在页面前台会话创建前查询，属测试时序；随后独立用例在 `live:true` 的空白会话上通过。

## 6. 本轮发现

**插件运行时无新缺陷。** 唯一需要收口的是元数据：`host-contract.snapshot.json#hostVersion` 仍为 `0.3.0-rc.4`，已刷新为 `0.3.0-rc.5`（22 断言名不变）。该字段只披露“上次在哪个宿主上证明过”，不影响断言执行。

## 7. 修复记录（0.3.39，2026-12-24）

- `host-contract.snapshot.json`：`hostVersion` `0.3.0-rc.4 → 0.3.0-rc.5`（`--write-snapshot` 生成；`--snapshot` 自校验通过）。
- `package.json` / `lib/version.js`：`0.3.38 → 0.3.39`。
- `CHANGELOG.md`、`AUDIT-INDEX.md`、本文件：rc.5 基线登记。
- 无运行时代码改动；未执行 `git commit` / `git push`（本轮尚未要求）。

## 8. 本轮未验证

- **桌面端带 cookie 的 E2E 与桌面窗口 DOM**：用户长期约束禁止重启 DSH；桌面壳 launch URL / authority cookie 不对外泄漏。
- **真实壁纸/玻璃主题的像素级截图**：issue #1 只用计算样式与 token 覆写验证。
- **双 Host 共享 `DSH_HOME` 并发写、低磁盘 / 杀软占用下的 purge 事务恢复**。
