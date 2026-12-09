# v0.4 阶段方案：Agent 接入（MCP）

关联需求：PRD §3.10（Agent 接入）· 依据：PRD v0.4、设计规范 §6.6c（设置弹窗）· 状态：开发完成，待验收（2026-12-09；写入进 v1，白名单两个来源都做）

## 1. 要解决的问题

想让 Claude Desktop、Trae、Claude Code 这类 AI 直接读写 Paperwind 里的笔记：查资料、批量改标题、按提纲补内容，不用人肉复制粘贴。程序需要对外提供一个受控入口，同时保证 AI 只能碰到用户明确允许的文件夹。

## 2. 完成标准

- 设置里打开「允许 Agent 接入」后，MCP 客户端（stdio）能连上，列出工具、读取、搜索、打开笔记。
- 打开「允许写入」后，AI 能新建笔记、整篇覆盖、定点替换；用户正在编辑且未保存的那篇被拒绝写入。
- 关掉开关后端口不再监听；关掉程序后桥接明确报错，不自动拉起程序。

## 3. 范围

**这次做**

- 主进程内置 MCP 服务（Streamable HTTP，JSON-RPC 2.0），零新增依赖。
- 仓库内 stdio 桥接脚本 `scripts/agent-bridge.cjs`。
- 设置 → 「Agent 接入」：开 / 关、允许写入、白名单文件夹查看与添加 / 移除、桥接命令提示。
- 9 个工具：`list_roots`、`list_notes`、`read_note`、`search_notes`、`get_state`、`open_note`、`create_note`、`write_note`、`edit_note`。
- 审计日志。
- 对应验收条目、README、PRD、交接文档同步。

**这次不做**

- 删除、重命名、移动文件。
- 编辑正文里的图片、导出、执行命令等系统能力。
- 局域网 / 远程访问；TCP 只绑 `127.0.0.1`。
- 多用户、权限分级、OAuth。
- 让 AI 直接操作编辑器（如模拟按键）；写入一律走磁盘 + 重新载入。

## 4. 用户流程

**开启**

1. 标题栏齿轮 → 设置 → 「Agent 接入」。
2. 打开「允许 Agent 接入」→ 状态变为「运行中：127.0.0.1:<随机端口>」。
3. 需要 AI 改笔记时再打开「允许写入」。
4. 在 MCP 客户端（如 Claude Desktop 的 `claude_desktop_config.json`）里加：

```json
{
  "mcpServers": {
    "paperwind": {
      "command": "node",
      "args": ["D:\\markdown_app\\scripts\\agent-bridge.cjs"]
    }
  }
}
```

（设置弹窗里会显示本机实际的 `node "<桥接路径>"` 命令，路径以那里为准。）

**使用**

1. AI 调 `list_roots` / `list_notes` 找到笔记，`read_note` 读正文（同时拿到 sha256）。
2. 要改时带 `baseHash` 调 `write_note` / `edit_note`。
3. 这篇正开在 Paperwind 里且没有未保存修改 → 写盘成功后窗口自动重新载入，并提示「Agent 已更新这一篇」。
4. 有未保存修改 → 工具返回错误，先让用户保存或关闭。

## 5. 规则

### 5.1 白名单

- 来源一：在 Paperwind 里打开过的文件夹（`reading.json` 的 `roots`，最多 50 个）。
- 来源二：设置里手动添加的固定笔记库（`agent.json` 的 `roots`）。
- 每次解析路径都先 `realpath` 父目录和文件本身，再判断是否落在某个根之下；`..`、指向白名单外的符号链接一律拒绝。
- 只处理 `.md` / `.markdown` / `.mdown` / `.mkd`；新建时没写扩展名自动补 `.md`。

### 5.2 写入与冲突

- `write_note` 必须带 `baseHash`；与磁盘当前内容的 sha256 不一致 → 报冲突，不写。
- `edit_note` 的 `oldText` 必须唯一命中；0 处或多处都报错，文件不动。
- 目标文件在窗口里打开且 `dirty` → 拒绝写。
- 写入先写临时文件再改名（复用主进程的 `writeFileAtomic`），避免写一半断电留下半个文件。
- 写成功后向打开着该篇的窗口发 `agent-reload`，渲染进程直接按新内容重新载入（不弹「保存 / 不保存」）。

### 5.3 传输与安全

- `node:http`，`POST /mcp` 处理 JSON-RPC；`GET /mcp` 返回 405；未知方法 -32601。
- 只 `listen(0, '127.0.0.1')`；端口写回 `agent.json` 供桥接读取。
- 所有请求校验 `Authorization: Bearer <token>`；token 由主进程生成，只存在于 `agent.json` 和主进程内存，**不进 localStorage、不暴露给渲染进程**。
- 校验 `Host` 为 `127.0.0.1:<port>` / `localhost:<port>`；带 `Origin` 时同样只接受本机。
- 请求体上限 8MB。
- 桥接先读配置；没开启或端口为 0 → stderr 说明原因并退出 1。

### 5.4 审计

- 每次 `tools/call` 追加一行：`{ t, pid, tool, args, ok, error }`。
- 字符串参数超过 200 字只记前 200 字和总长度（避免把整篇正文写进日志）。

## 6. 决定点（已拍板）

| # | 问题 | 决定 |
|---|------|------|
| 1 | v1 是否先只读 | **不**。写入直接进第一版（产品负责人 2026-12-09） |
| 2 | 白名单怎么定 | 打开过的文件夹自动登记 + 设置里手动添加，两者都要（产品负责人确认「第三点没看懂」，解释后按两个来源实现） |
| 3 | 写入冲突怎么处理 | 必带 sha256 `baseHash`；不一致报冲突，绝不静默覆盖；窗口里有未保存修改时拒绝写 |
| 4 | 写完后窗口怎么更新 | 主进程确认该窗口不脏后，发 `agent-reload` 直接从磁盘重载；重置滚动与撤销历史，v1 接受 |
| 5 | 是否提供删除 / 改名 | 不提供。AI 只能新建和改写内容，破坏性操作留给用户 |
| 6 | 依赖 | 零新增依赖，用 `node:http` / `node:crypto`，便于打包与离线 |

## 7. 涉及文件

| 文件 | 改动 |
|------|------|
| `electron/agent-server.cjs` | 新增：MCP 服务、工具、路径守卫、配置与审计 |
| `scripts/agent-bridge.cjs` | 新增：stdio ↔ HTTP 桥接 |
| `electron/main.cjs` | 启停服务、白名单回调、打开 / 重载、审计、`agent-*` IPC |
| `electron/preload.cjs` | `agentStatus` / `agentSet` / `agentPickRoot` / `onAgentReload` |
| `src/settings.js` | 设置弹窗新增「Agent 接入」分组 |
| `src/main.js` | 处理 `agent-reload` |
| `src/style.css` | 白名单行、命令提示等样式 |

## 8. 验证

2026-12-09 用临时脚本启动真实 Electron 进程（独立 `userData`）验证：

- 无 token → 401；`initialize` / `tools/list`（9 个）/ 未知方法 -32601。
- 白名单外读取被拒；`baseHash` 错误报冲突；正常 `write_note`、`create_note`（含子文件夹、不覆盖）、`edit_note`（多处命中报错、唯一命中成功）、`search_notes`、`get_state`。
- 审计日志落盘。
- 结果：17/17 通过。

**待人工确认**：设置弹窗的开关 / 文件夹列表观感；Claude Desktop 首次接入时的完整对话流程；窗口打开且未保存时的拒绝提示（代码路径已实现，自动脚本未覆盖脏状态）。