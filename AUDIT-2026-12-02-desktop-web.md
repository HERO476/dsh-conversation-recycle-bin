# AUDIT 2026-12-02 — 桌面端 / 网页端（stable rc.5 + pre-release alpha.3）

> 快照：2026-12-02。取证时插件为 `0.3.30`；同日 `0.3.31` 修复 B1/B2（见第 8 节）。
> 历史 AUDIT 是当时快照，不是当前检查清单。

## 1. 版本基线（本轮重新确认）

| 载体 | 版本 | 依据 | 备注 |
| --- | --- | --- | --- |
| 官方桌面端（DeepSeek Harness） | `@deepseek-ai/dsh-desktop 0.2.2-rc.5`，内置 `@deepseek-ai/dsh 0.2.2-rc.5` | `resources/app/package.json`、`resources/app/dsh/node_modules/@deepseek-ai/dsh/package.json` | 本机安装形态为 `dsh-purge` 解包；桌面 Host 监听 `127.0.0.1:8325` |
| 官方 stable feed | `0.2.2-rc.5` | `download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml` | 桌面端 auto-update 的目标版本 |
| npm dist-tags | `latest=0.2.2-rc.5`、`next=0.2.2-rc.5`、`alpha=0.2.3-alpha.3` | `npm view @deepseek-ai/dsh dist-tags` | `alpha` 是预发布，不是 `latest` |
| 网页端 stable | `0.2.2-rc.5`（与桌面端同一内置运行时） | 隔离 `DSH_HOME` 启动，`127.0.0.1:18083` | 插件以 junction 挂载 |
| 网页端最新已发布预发布 | `0.2.3-alpha.3` | `npm install @deepseek-ai/dsh@0.2.3-alpha.3` 到临时目录 | Node 要求 `^24.22.3 \|\| >=26.13.1`；本机 `v24.20.0`，npm 报 `EBADENGINE` |
| 第三方桌面壳（DeepSeek Harness Uncensored） | 上游 `@deepseek-ai/dsh 0.2.3-alpha.2` | 从 `resources/app.asar` 的 `dsh/node_modules/@deepseek-ai/dsh/package.json` 读取 | 使用独立 home `~/.dsh-uncensored`；**未安装本插件**（profile bundles 只有 `dsh-base` + `dsh-web-app`） |

结论：**“最新稳定版”仍是 rc.5**；npm 的 `alpha` 已到 `0.2.3-alpha.3`，并且本机第三方桌面壳的上游是 `0.2.3-alpha.2`。本轮两者都纳入取证，避免把“stable 通过”误当成“所有新版本通过”。

## 2. 静态门禁

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 30 个 JS 文件语法通过；manifest `9/9`、`fail 0` |
| `npm test` | `12/12` 文件、**285** 例、`fail 0` |
| `npm run check:host-api`（rc.5） | `20/20 PASS` |
| `node scripts/verify-host-api.mjs --host=.tmp-alpha`（alpha.3） | `19 PASS / 1 FAIL`（见 B2） |

## 3. 运行态取证

### 3.1 rc.5 桌面端（已挂载）

在 `127.0.0.1:8325` 上：

```text
/conversation-recycle-bin/api/state   401
/conversation-recycle-bin/api/nope    401
/definitely-not-a-route-xyz           404
/favicon.svg                          200
```

未知路径 `404`、插件前缀下任意路径 `401`，说明前缀路由确实由 Host 注册并被认证层挡住（不是“路径不存在”）。桌面端本轮**未**带会话凭据做 E2E，也未重新驱动三处 UI 入口（没有拿到桌面 launch URL 对应的 cookie）。

### 3.2 rc.5 网页端（隔离 Host，全生命周期）

- `verify-host-contract --token` → **7/7 PASS**，`/state` 返回 `v0.3.30`、`connectionFence=true`。
- 软删除：`preview → delete → trash → restore`，恢复后 `archived=false`。
- 硬删除：`preview → delete → trash → restore`；再次硬删除后 `trash/confirm → trash/purge`，审计 tail 可见 `delete/restore/purge`。
- 浏览器 DOM 确认会话行 “…” 菜单含 `删除对话…`（`role=menuitem`、`class=dc-menu-item dc-danger`），客户端 bundle 由 `plugins/??…dsh-conversation-recycle-bin/client.js…` 组合返回 `200`。
- 上一轮 F1 仍成立：`/preview` 的 memory 适配器 reason 只剩 `ENOENT: no such file or directory, open '_index.json'`，无盘符/用户名。

### 3.3 0.2.3-alpha.3 网页端

无补丁启动：

```text
/state     200   state.connectionFence=false
/sessions  401   {"code":"E_UNAUTHORIZED","message":"This Host has no connection layer ... set requireConnection: false ..."}
/trash     401   同上
/preview   401   同上
```

启动日志只有注册成功：

```text
[conversation-recycle-bin] API registered at /conversation-recycle-bin/api ...
[conversation-recycle-bin] no connection service; refusing request because requireConnection is enabled
```

用 `--patch` 叠加 `requireConnection: false` 后：

```text
/sessions        200（1 条会话）
/preview         200
/delete (soft)   200
/trash/restore   200
/audit           delete:success:web-ui / restore:success:web-ui
```

客户端半体在 alpha.3 同样由 `plugins/??…client.js…` 返回 `200`（3.5 MB），含 `'action.menuDelete': '删除对话…'`。也就是说：**UI 在，客户端在，唯一断的是 Host 侧的准入探测。**

## 4. 发现的问题

### B1（高 / 阻断；插件运行时）`connection.requestRejection` 已被移除，插件把 alpha.2/alpha.3 判成“没有连接层”

证据：

- `0.2.3-alpha.3` 的升级指南 `dsh/docs/upgrade-guide/v0.2.2-rc.2/connection-page-peer/guide.zh.md` 明写：Connection 移除 `requestRejection` …“使用 `admit` 替代 `requestRejection`”；WebServer 注册新增 `auth`，默认 `required`，HTTP handler 通过可选末尾参数接收准入 Peer。
- alpha.3 的 `@deepseek-ai/dsh-client-connection` 中已搜不到 `requestRejection`，`admit(request)` 仍在。
- 本机 “DeepSeek Harness Uncensored” 内置的 `0.2.3-alpha.2` 同样：`requestRejection` 0 处、`admit(` 1 处。
- 插件 `lib/host/api.js` 的 `connectionFencePresent()` 只认 `typeof connection.requestRejection === 'function'`，于是 alpha 上 `connectionFence=false`，`requireConnection`（默认开）把所有非 `/state` 路由直接 401。

影响：

- alpha.3 网页端：能看到删除入口，但会话列表/预览/删除/回收站全部 401，功能不可用。
- alpha.2 桌面壳：若把本插件装进 `~/.dsh-uncensored/profiles/desktop`，会得到同一结果（仅静态证明，未实装）。
- rc.5 桌面端/网页端不受影响（`connectionFence=true`，全链路通过）。

为什么算插件问题：`package.json` 的 `engines.dsh` 是 `>=0.2.1-rc.2 <0.4.0-0`，`0.2.3-alpha.3` 在承诺范围内；Host 的变更是有文档的迁移项。

不建议的“修复”：让用户设 `requireConnection: false` 只是绕过准入检测，等于关掉 Host 认证栅栏，不是兼容。

### B2（中 / 自检工具；假红）`verify-host-api` 不认 handler 的可选第三个 `peer` 参数

- alpha.3 的 `webServer.register` handler 是 `(req, res, peer?)`（`auth` 默认 `required` 后把准入 Peer 透传）。
- `scripts/verify-host-api.mjs` 的正则只接受 `(req, res)` / `handler(req, res)`，alpha.3 因此 `FAIL webServer handler keeps the (req, res) signature`，整体退出码 1；其余 19 项全 PASS。
- 这是本轮唯一让 `check:host-api` 变红的项，属于工具假红，会掩盖真正的 B1。

### B3（低 / 环境；非插件缺陷）alpha.3 声明 Node `^24.22.3 || >=26.13.1`

本机 `v24.20.0`，npm 安装时 `EBADENGINE`。Host 仍能启动并完成上述取证，但这是不受支持的运行环境；判断 alpha 行为前应先升级 Node。

### B4（中 / 安全姿态；未利用）alpha 的直接 handler 指南要求 owner Peer，插件默认 `requireOwnerPeer=false`

升级指南要求“直接管理 handler 还必须要求 owner Peer”。插件把 `requireOwnerPeer` 做成显式 opt-in；alpha 的 `auth` 只保证“已认证”，远程访问授权可能产生非 owner peer。若通过 `allowedHosts` 反代暴露该前缀，默认可删除。此项不是本轮新回归（rc.5 已有同样设计），但在 alpha 上成为 Host 文档的明确要求，建议至少在 alpha 兼容层里强制或显著告警。

## 5. 本轮未验证

- 桌面端带 cookie 的完整 E2E 与三处 UI 入口（只证明了前缀已注册）。
- 把插件实装进 `~/.dsh-uncensored` 后的 alpha.2 运行态（只做了 asar 静态比对）。
- alpha.2 独立 `dsh web` 启动（只测了 alpha.3）。
- purge 中途 kill 的事务恢复、低磁盘、杀软占用、共享 `DSH_HOME` 双 Host 并发。

## 6. 结论

- **官方 stable rc.5**：桌面端已挂载，网页端全生命周期与 7/7 运行态契约通过，静态门禁 285/285；上一轮 F1–F3 仍成立，没有发现新的 stable 功能缺陷。
- **最新已发布 alpha.3**：存在 B1 阻断级不兼容——插件把所有路由误判为“无连接层”，除 `/state` 外全部 401；客户端与 UI 本身正常。`engines` 声称支持该版本，因此应视为插件缺陷。
- **第三方桌面壳 alpha.2**：同一 Host 断点（`requestRejection` 已移除）；插件未装在该 home，未产生实际故障，但兼容性结论相同。
- 审计时未改代码；B1/B2 随后在 `0.3.31` 修复，见第 8 节。

## 7. 最小修复方案（0.3.31 已实施）

1. `lib/host/api.js` `connectionFencePresent()`：改为 `requestRejection` **或** `admit` 任一存在即视为有连接层。
2. `handler` 的准入分支：保留 `requestRejection` 旧路径；alpha 的 WebServer 已把准入 Peer 作为
   handler 第三参数传入，优先直接使用它（在插件 Context 里调 `admit()` 会因
   `connection.authentication` 未注入而抛错），拿不到 Peer 时才回退 `admit()`，把
   `{ rejection: 401/403/其他 }` 映射成现有的 401/403/503，把 `{ peer }` 视为放行；owner 门同样复用该 Peer。
3. `scripts/verify-host-api.mjs`：handler 正则接受 `(req, res, peer?)`；同时断言 connection 类型里至少存在 `requestRejection` 或 `admit`。
4. 回归测试：用一个只暴露 `admit` 的 fake connection 断言 mutation 放行；只暴露 `requestRejection` 的旧 fake 保持现状；两者都没有时仍 401。
5. 修复后先在 alpha.3（建议 Node ≥24.22.3）复跑 `check:host-api` 与软删除/硬删除/恢复/彻底删除，再在 rc.5 回归 7/7。

## 8. 修复记录（0.3.31，2026-12-02）

- `lib/host/api.js`：`connectionFencePresent()` 同时接受 `requestRejection` 与 `admit`；新增
  `connectionRejection()`，旧 Host 走 `requestRejection`，0.2.3+ 优先使用 WebServer 传入的
  已准入 Peer，拿不到时才回退 `admit()` 的 `{ peer } | { rejection }`，未知形状返回 503。
  `ownerPeerVerdict()` 同样优先使用该 Peer——在插件自己的 Context 里调用 `admit()` 会抛
  `cannot get property "connection.authentication" without inject`。
- `test/api.test.mjs`：新增 4 例（仅 `admit` 放行、拒绝状态映射/未知形状、`admit` 抛错、
  Host 传入 Peer 时不再调用 `admit`）。
- `scripts/verify-host-api.mjs` + `host-contract.snapshot.json`：handler 接受 `(req, res, peer?)`；
  新增 connection 准入 API 断言（`requestRejection` 或 `admit`），共 21 项。
- 文档：README/config schema 的 `requireConnection` 说明改为两种准入；版本升至 `0.3.31`。
- 复验：rc.5 `check:host-api` 21/21；alpha.3 `check:host-api` 21/21；alpha.3 `/state` 200
  且 `connectionFence=true`、`/sessions` 200、`preview → 软删除 → 回收站 → 恢复` 通过；
  rc.5 网页 Host 同一生命周期与 `verify-host-contract` 7/7 回归通过。全量 `npm test`
  12 文件 / 289 例通过。
