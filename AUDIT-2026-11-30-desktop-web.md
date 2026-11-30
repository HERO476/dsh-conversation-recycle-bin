# AUDIT — 2026-11-30 桌面端 / 网页端复查

插件：复查基线 **0.3.29**；三处问题已在 **0.3.30** 修复并复验（`~/.dsh/profiles/desktop` 以 `link:` 指向本仓库）。
本轮先检查、取证，随后修复；修复记录见第 7 节。

## 1. 版本基线（先确认，再取证）

### 桌面端

| 项 | 值 | 证据 |
| --- | --- | --- |
| 桌面壳 | `@deepseek-ai/dsh-desktop@0.2.2-rc.5` | `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app\package.json` |
| 内置运行时 | `@deepseek-ai/dsh-desktop-runtime@0.2.2-rc.5` | `resources\app\dsh\package.json` |
| Host CLI / Web 包 | `@deepseek-ai/dsh@0.2.2-rc.5` | `resources\app\dsh\node_modules\@deepseek-ai\dsh\package.json` |
| 构建提交 | `3f85d888b1297107937d9bd5b853f7e733e179a4` | 同上 |
| 官方 stable feed | `0.2.2-rc.5`，`releaseDate 2026-11-18T10:15:27.912Z` | `https://download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml` |
| 本机更新缓存 | 待安装包 `deepseek-harness-0.2.2-rc.5-win-x64.exe`，sha512 与 feed 一致 | `%LOCALAPPDATA%\@deepseek-aidsh-desktop-updater\pending\update-info.json` |

结论：**本机安装的就是官方 stable / npm `latest` 的 `0.2.2-rc.5`**。npm `@deepseek-ai/dsh` 的 `latest` 与 `next` 都是 `0.2.2-rc.5`；`alpha` 为 `0.2.3-alpha.3`，本机未安装，未纳入本轮。

桌面宿主进程（PID 14552）由官方 `DeepSeek Harness.exe` 启动，用户数据目录为
`%APPDATA%\@deepseek-ai\dsh-desktop`，profile 为 `C:\Users\34332\.dsh\profiles\desktop`。

> 形态说明：本机桌面端是 `dsh-purge` 改造后的**解包树**（`resources/app`，不存在
> `resources/app.asar`；存在 `app.asar.dshpurge-bak-20261127`）。因此“桌面壳特有症状”
> 仍不可单独归因；但 `dsh` / `dsh-desktop-runtime` 包本身是 rc.5，宿主契约检查有效。

### 网页端

本机**没有已安装好的独立 `dsh web`**：

- `~/.dsh/profiles/web/package.json` 的 `dependencies` 为空，目录内没有 `node_modules`；
- `~/.dsh/profiles/node_modules/@deepseek-ai/dsh` 是 **0.2.2-alpha.2**（2026-08-30 的旧共享
  store），不是 rc.5，不能当作本轮网页端基线。

因此本轮用**同一份 rc.5 运行时**启动了一个隔离的真实网页 Host：

```text
DSH_HOME=D:\Users\34332\AI\dsh-conversation-recycle-bin\.tmp-dsh-home
node <官方 resources/app/dsh>/node_modules/@deepseek-ai/dsh/lib/bin.js web \
  --no-open --port 18081 --host 127.0.0.1
```

插件通过 junction 挂载到临时 profile，宿主输出：

```text
[conversation-recycle-bin] API registered at /conversation-recycle-bin/api
[conversation-recycle-bin] archive hook subscribed (archive → recycle bin)
dsh web: http://127.0.0.1:18081/?token=…
```

## 2. 静态门禁

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 9/9 通过（语法 + manifest；0.3.30 复跑） |
| `npm test` | 12/12 测试文件、285 例通过，0 失败（0.3.29 为 284 例；新增 `/preview` 脱敏 1 例） |
| `npm run check:host-api`（显式指向 `resources/app`） | 20/20 PASS，含 `host 7 vs plugin 7` |

## 3. 运行态取证

### 3.1 桌面端已挂载

不认证直接请求桌面宿主的插件前缀：

```text
GET http://127.0.0.1:12827/conversation-recycle-bin/api/state
{"ok":false,"error":{"code":"E_UNAUTHORIZED","message":"This request is not authenticated with the Host.","details":{}}}
```

`404` 不可能产生插件自己的 JSON 信封，因此插件在 rc.5 桌面宿主中**确实挂载**。
（10886 / 9230 为 “not found”，8326 是模型网关的 API key 错误，均非插件前缀。）

### 3.2 网页端全生命周期（隔离 DSH_HOME）

`GET /state` 返回 `v0.3.29`（修复前）/ `v0.3.30`（修复后），`connectionFence: true`，`memory.deleteMode: "trash"`。

| 流程 | 结果 |
| --- | --- |
| 软删除 | `mode=soft`，`partial=false`；会话 `archived=true`；`/trash` 出现条目 `mx3abq8l-17bonsess` |
| 软删除恢复 | `POST /trash/restore` 返回 `ok:true`；`/trash` 变空；会话 `archived=false` |
| 硬删除 | `mode=hard`，`trashId=mx3azoem-2i4zpsess`；原会话目录消失；`/sessions` 不再列出；条目 `hasSessionLog=true` |
| 硬删除恢复 | 原目录恢复，条目消失，会话 `archived=false` |
| 再次硬删除 + 彻底删除 | 新条目 `mx3b7wvp-3yrc0sess`；`/trash/confirm` 发 `phrase="DELETE"` 单次 token；`/trash/purge` 成功；条目目录消失，`/sessions` 不再列出 |
| 审计 | 最后一条 `action=purge`、`result=success`、`source=web-ui` |

网页客户端（浏览器）也确认：

- 会话右键菜单出现 **“删除对话…”**（`class="dc-menu-item dc-danger"`）；
- 会话标题栏出现独立“删除对话”按钮；
- “插件”设置页可见 `dsh-conversation-recycle-bin`，开关为已启用。

## 4. 发现的问题

### F1（中，隐私；已在 0.3.30 修复）`/preview` 把记忆适配器的绝对路径发给客户端

`POST /conversation-recycle-bin/api/preview` 的成功响应：

```json
{
  "memory": {
    "adapters": [{
      "id": "lingshu",
      "available": false,
      "reason": "ENOENT: no such file or directory, open 'd:\\Users\\34332\\AI\\dsh-conversation-recycle-bin\\.tmp-dsh-home\\.dsh-memory\\data\\mdcg\\_index.json'"
    }],
    "stores": [{
      "id": "lingshu",
      "available": false,
      "reason": "ENOENT: no such file or directory, open 'd:\\Users\\34332\\AI\\dsh-conversation-recycle-bin\\.tmp-dsh-home\\.dsh-memory\\data\\mdcg\\_index.json'"
    }]
  }
}
```

同一信息在 `GET /state` 中只暴露相对文件名 `_index.json`。客户端会把 `adapter.reason`
直接渲染到对话框/设置页（`client.js` 的 `adapterReason` 与 `dialog.memoryUnsupported`），
因此当记忆 store 缺失/不可用时，用户会看到服务端绝对路径；在远程网页访问时这就是一次
路径泄漏。

这与 0.3.27 修过的“成功响应不过路径脱敏器”是同一类问题：当时修了 `/trash` 的
`error.cause` 与 `/sessions`、`/preview` 的 `cwd`，但漏了 `/preview` 的
`memory.adapters[].reason` / `memory.stores[].reason`。

建议：在 `/preview` 组装响应时对 `reason` 复用路径脱敏（或只发稳定原因码，完整错误只写
Host 日志）；补一条测试断言 `/preview` 响应中不出现盘符/`DSH_HOME`。

### F2（中，自检工具；已在 0.3.30 修复）`verify-host-contract --token` 在 Node 24 上把健康 Host 判成未验证

复现：

```text
node scripts/verify-host-contract.mjs http://127.0.0.1:18081 --token=<有效 token>
→ PASS  plugin prefix is mounted (own error envelope)
→ Result: MOUNTED-BUT-UNVERIFIED，exit 3
```

但同一个 token 用 `curl -i` 请求返回 `303` + `set-cookie: dsh-auth-…`；带上该 cookie 后
其余检查全部通过：

```text
PASS GET / — 200
PASS package name present in boot data
PASS GET /conversation-recycle-bin/api/state — 200
PASS state payload carries the plugin contract — v0.3.29
PASS projection checkpoints are a format this build reads
```

原因：脚本对 token URL 使用 `fetch(pageUrl, { redirect: 'follow' })`，Node/undici 的 fetch
不会保存中间 `303` 的 `Set-Cookie`，也不会在跟随后的 `/` 请求中回送；脚本随后才
`rememberCookies(page)`，此时已经 401。`--launch` 分支用的是 `redirect: 'manual'`，所以只有
token 分支坏。

建议：token 交换也改成 `redirect: 'manual'`，先 `rememberCookies`，再请求 `/`。

### F3（中，自检工具；已在 0.3.30 修复）控制路由 `/dsh-memes-api` 不是 stock Host 的一部分

隔离的 rc.5 网页 Host 上，7 条运行态检查只有这一条失败：

```text
FAIL  control route /dsh-memes-api answers — status 404
```

`dsh-memes` 是第三方插件；干净的官方 `@deepseek-ai/dsh-base` + `dsh-web-app` 配置不会注册
该前缀。于是“升级后自检”在标准网页端会**必然假红**，把“插件坏了”和“控制插件没装”混在
一起。建议改用 stock Host 一定存在的控制端点（例如 `/` 或静态资源），或把 404 明确标成
SKIP 并说明缺少控制插件。

## 5. 本轮未验证

- 桌面端带会话凭据的完整 E2E（预览→删除→回收站→恢复→彻底删除）与三处 UI 入口；
  本轮只证明了桌面端“插件已挂载”。
- 桌面端与独立 `dsh web` **共用同一个 `DSH_HOME`** 时的双 Host 并发（锁、双写、
  双 sweep）；本机没有独立 `dsh web` 安装，隔离 web Host 用的是独立临时 home。
- kill 中断 purge 后的事务恢复、低磁盘、杀软占用。
- 0.2.3-alpha.3（npm `alpha`）未安装，未测。

## 6. 修复记录（0.3.30）

### F1

- `lib/host/api.js`：`/preview` 的整个 `memory` 对象在返回前过 `redactDetails`；`adapters[].reason`
  与 `stores[].reason` 只保留文件名，`_index.json` 不再带盘符/`DSH_HOME`。
- `test/api.test.mjs`：新增 `preview: adapter diagnostics are redacted before they cross HTTP`，
  使用一个不存在的 absolute `generic.indexFile`，断言 `adapters` / `stores` 的 reason 不含用户名段。

### F2

- `scripts/verify-host-contract.mjs`：token 页面请求改为 `redirect: 'manual'`；读到 303 后先
  `rememberCookies()`，再带 cookie 请求 `/`。带 cookie 的普通 200 路径不再被 cancel。

### F3

- `scripts/verify-host-contract.mjs`：控制路由由第三方 `/dsh-memes-api` 改为 stock Web dist 必带的
  `/favicon.svg`，并同步 `RUNTIME_CHECKS` 文案。插件自己的 `/state` 200 + payload 仍然是
  prefix 机制的主断言。

### 复验

- `npm run check` 9/9；`npm test` 12/12 文件、285 例；`check:host-api` 20/20（0.3.30）。
- 真实 rc.5 网页 Host：`verify-host-contract --token` **7/7 全过**（含 `/favicon.svg` 200）；
  `/state` 返回 `v0.3.30`；`/preview` 的 lingshu reason 只剩
  `ENOENT: no such file or directory, open '_index.json'`。

## 7. 结论

- 最新 stable 的桌面端与网页端（均为 rc.5）上，插件**核心删除链路可用**：挂载、软删除、
  硬删除、回收站、恢复、彻底删除、审计 source 均通过。
- 本轮确证的 F1（插件运行时隐私）与 F2、F3（验收工具假红/假未验证）均已修复，并在
  rc.5 网页 Host 复验；0.3.30 的静态门禁全绿。
- 历史 AUDIT 仍是快照；本文件记录的是 `0.3.29` 的复查结果与 `0.3.30` 的修复，只对
  `0.2.2-rc.5` 这一 Host 组合负责。
