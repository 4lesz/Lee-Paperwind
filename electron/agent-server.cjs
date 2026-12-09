// Agent 接入（v1，PRD §3.10）：在 Paperwind 主进程里跑一个 MCP 服务。
// 外部 AI agent 通过 scripts/agent-bridge.cjs 以 stdio ↔ HTTP 与它通信（Streamable HTTP，JSON-RPC 2.0）。
// 安全约束：
//  - 只绑 127.0.0.1，端口由系统随机分配，Bearer token 校验；
//  - 只能访问白名单文件夹（在 Paperwind 里打开过的文件夹 + 设置里手动添加的），realpath 后判断；
//  - 只处理 Markdown（.md/.markdown/.mdown/.mkd），不提供删除 / 重命名 / 移动；
//  - 写入必须带 baseHash（sha256），与磁盘当前内容不一致就报冲突；
//    目标文件正在窗口里打开且有未保存修改时拒绝写；
//  - 每次工具调用写一行审计日志。
const fs = require('node:fs/promises')
const fsSync = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const crypto = require('node:crypto')

const NOTE_EXT = /\.(md|markdown|mdown|mkd)$/i
const MAX_BODY = 8 * 1024 * 1024
const MAX_DEPTH = 10
const MAX_NOTES = 5000
const MAX_SEARCH_FILES = 200
const MAX_READ_BYTES = 10 * 1024 * 1024
const PROTOCOL_VERSION = '2025-06-18'

const sha256 = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex')
const isAbsolute = (p) => /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\') || p.startsWith('/')
const skipDir = (name) => name.startsWith('.') || /^(node_modules|__pycache__|venv|bower_components|site-packages)$/i.test(name)
const samePath = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()

function defaultConfig() {
  return { enabled: false, allowWrite: false, roots: [], token: '', port: 0, pid: 0 }
}

// audit(opts) 由 main.cjs 提供：追加一行 userData/agent/audit-YYYYMMDD.jsonl
function createAgentServer({ configFile, getRoots, listOpenDocs, openNote, reloadDoc, writeFileAtomic, audit, appVersion }) {
  let config = defaultConfig()
  let server = null
  let port = 0
  let startedAt = 0
  let calls = 0

  // ---------- 配置 ----------
  function loadConfig() {
    try {
      const raw = JSON.parse(fsSync.readFileSync(configFile, 'utf8'))
      config = { ...defaultConfig(), ...raw }
    } catch {
      config = defaultConfig()
    }
    if (!Array.isArray(config.roots)) config.roots = []
    return config
  }
  function saveConfig() {
    try {
      fsSync.mkdirSync(path.dirname(configFile), { recursive: true })
      const tmp = configFile + '.tmp'
      fsSync.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8')
      fsSync.renameSync(tmp, configFile)
    } catch {}
  }

  // 实际生效的白名单：手动添加的（config.roots）+ 在 Paperwind 里打开过的（getRoots 提供）
  async function effectiveRoots() {
    const seen = new Set()
    const out = []
    const add = async (entry) => {
      const dir = typeof entry === 'string' ? entry : entry && entry.path
      if (!dir || !isAbsolute(dir)) return
      try {
        const real = await fs.realpath(dir)
        const st = await fs.stat(real)
        if (!st.isDirectory()) return
        const key = real.toLowerCase()
        if (seen.has(key)) {
          const hit = out.find((r) => r.real.toLowerCase() === key)
          if (hit) hit.manual = hit.manual || typeof entry !== 'string'
          return
        }
        seen.add(key)
        out.push({ path: real, real, manual: typeof entry !== 'string', name: path.basename(real) || real })
      } catch {}
    }
    for (const r of config.roots) await add({ path: r, manual: true })
    for (const r of getRoots() || []) await add(r)
    return out
  }

  // ---------- 路径守卫 ----------
  // 绝对路径直接用；相对路径依次在每个白名单根下找（create 时用 root 参数明确指定）
  async function resolveInRoots(p, { mustExist = true } = {}) {
    const raw = String(p || '').trim()
    if (!raw) throw rpcError(-32602, '缺少 path')
    const candidates = isAbsolute(raw) ? [path.resolve(raw)] : (await effectiveRoots()).map((r) => path.resolve(r.real, raw))
    if (!candidates.length) throw rpcError(-32000, '还没有可用的文件夹：先在 Paperwind 里打开一个文件夹')
    for (const cand of candidates) {
      try {
        const parentReal = await fs.realpath(path.dirname(cand))
        const abs = path.join(parentReal, path.basename(cand))
        if (!(await insideRoots(abs))) continue
        if (!NOTE_EXT.test(abs)) throw rpcError(-32000, `只处理 Markdown 文件（.md/.markdown/.mdown/.mkd）：${path.basename(abs)}`)
        if (mustExist) {
          const real = await fs.realpath(abs)
          if (!(await insideRoots(real))) continue // 文件本身是符号链接、指到白名单外
          const st = await fs.stat(real)
          if (!st.isFile()) continue
          return { abs: real, st }
        } else if (fsSync.existsSync(abs)) {
          throw rpcError(-32000, `文件已存在：${abs}`)
        }
        return { abs, st: null }
      } catch (err) {
        if (err && err.rpc) throw err
      }
    }
    throw rpcError(-32000, mustExist ? `找不到文件或不在允许的文件夹内：${raw}` : `无法在白名单文件夹里创建：${raw}`)
  }

  async function insideRoots(abs) {
    const lower = path.resolve(abs).toLowerCase()
    for (const r of await effectiveRoots()) {
      const base = r.real.toLowerCase()
      if (lower === base || lower.startsWith(base.endsWith(path.sep) ? base : base + path.sep)) return true
    }
    return false
  }

  // ---------- 工具 ----------
  const TOOLS = [
    {
      name: 'list_roots',
      description: '列出 Paperwind 允许 agent 访问的文件夹（白名单）。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'list_notes',
      description: '列出白名单文件夹里的 Markdown 笔记（递归，最多 5000 篇）。',
      inputSchema: {
        type: 'object',
        properties: {
          root: { type: 'string', description: '只看这个文件夹（绝对路径，可省略）' },
          limit: { type: 'number', description: '最多返回多少篇，默认 500，上限 2000' },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'read_note',
      description: '读取一篇 Markdown 笔记。返回内容与 sha256（写入时要把它作为 baseHash 传回）。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: '文件绝对路径（或相对某个白名单文件夹的路径）' } },
        required: ['path'],
        additionalProperties: false,
      },
    },
    {
      name: 'search_notes',
      description: '在白名单文件夹里按纯文本搜索笔记（篇名 + 正文，不区分大小写）。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要搜索的文字' },
          root: { type: 'string', description: '只搜这个文件夹（绝对路径，可省略）' },
          limit: { type: 'number', description: '最多返回多少篇，默认 50，上限 200' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
    {
      name: 'get_state',
      description: '查看 Paperwind 当前状态：白名单文件夹、是否允许写入、正在打开的文档及是否有未保存修改。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'open_note',
      description: '在 Paperwind 窗口里打开一篇笔记（已打开则聚焦）。',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      },
    },
    {
      name: 'create_note',
      description: '在白名单文件夹里新建一篇 Markdown 笔记。不会覆盖已有文件；父文件夹不存在时自动创建。',
      inputSchema: {
        type: 'object',
        properties: {
          root: { type: 'string', description: '建在哪个文件夹（绝对路径，必须是白名单内已有的文件夹）' },
          name: { type: 'string', description: '文件名，可带子文件夹，例如“灵感/标题.md”；没有扩展名时补 .md' },
          content: { type: 'string', description: 'Markdown 正文' },
        },
        required: ['root', 'name', 'content'],
        additionalProperties: false,
      },
    },
    {
      name: 'write_note',
      description: '整篇覆盖写入一篇已有笔记。必须带 baseHash（read_note 返回的 sha256），不一致说明文件已被改动，会报冲突。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
          baseHash: { type: 'string', description: '写入前读到的 sha256' },
        },
        required: ['path', 'content', 'baseHash'],
        additionalProperties: false,
      },
    },
    {
      name: 'edit_note',
      description: '把笔记里的一段文字替换成新文字（只替换一处，多处命中会报错要求提供更多上下文）。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          oldText: { type: 'string', description: '要替换的原文（必须唯一命中）' },
          newText: { type: 'string', description: '替换后的文字' },
          baseHash: { type: 'string', description: '可选：写入前读到的 sha256' },
        },
        required: ['path', 'oldText', 'newText'],
        additionalProperties: false,
      },
    },
  ]

  function rpcError(code, message) {
    const err = new Error(message)
    err.rpc = { code, message }
    return err
  }

  async function readText(file) {
    const st = await fs.stat(file)
    if (st.size > MAX_READ_BYTES) throw rpcError(-32000, `文件太大（${Math.round(st.size / 1024 / 1024)}MB），超过 10MB 不读取`)
    const content = (await fs.readFile(file, 'utf8')).replace(/^﻿/, '')
    return { content, st }
  }

  async function walkNotes(dirs) {
    const out = []
    const seen = new Set()
    async function walk(dir, depth) {
      if (out.length >= MAX_NOTES || depth > MAX_DEPTH) return
      let entries = []
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
      for (const d of entries) {
        if (out.length >= MAX_NOTES) return
        if (!(d.isFile() && NOTE_EXT.test(d.name))) continue
        const p = path.join(dir, d.name)
        const key = p.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        try {
          const st = await fs.stat(p)
          out.push({ path: p, name: d.name, size: st.size, mtime: st.mtimeMs })
        } catch {}
      }
      for (const d of entries) {
        if (!(d.isDirectory() && !d.isSymbolicLink() && !skipDir(d.name))) continue
        await walk(path.join(dir, d.name), depth + 1)
      }
    }
    for (const dir of dirs) {
      const st = await fs.stat(dir).catch(() => null)
      if (st && st.isDirectory()) await walk(dir, 0)
    }
    return out
  }

  async function scanRoots(rootArg) {
    const roots = await effectiveRoots()
    if (!rootArg) return roots.map((r) => r.real)
    const match = roots.find((r) => samePath(r.real, rootArg) || samePath(r.path, rootArg))
    if (!match) throw rpcError(-32000, `不是白名单文件夹：${rootArg}`)
    return [match.real]
  }

  const HANDLERS = {
    async list_roots() {
      const roots = await effectiveRoots()
      return { allowWrite: config.allowWrite, roots: roots.map((r) => ({ path: r.real, name: r.name, manual: r.manual })) }
    },

    async list_notes(args = {}) {
      const dirs = await scanRoots(args.root)
      const limit = Math.max(1, Math.min(2000, Number(args.limit) || 500))
      const notes = await walkNotes(dirs)
      return {
        total: notes.length,
        truncated: notes.length >= MAX_NOTES,
        notes: notes.slice(0, limit).map((n) => ({
          path: n.path,
          name: n.name,
          rel: path.relative(dirs.find((d) => n.path.toLowerCase().startsWith(d.toLowerCase())) || dirs[0], n.path),
          size: n.size,
          mtime: new Date(n.mtime).toISOString(),
        })),
      }
    },

    async read_note(args = {}) {
      const { abs, st } = await resolveInRoots(args.path)
      const { content } = await readText(abs)
      return { path: abs, name: path.basename(abs), content, sha256: sha256(content), size: st.size, mtime: new Date(st.mtimeMs).toISOString() }
    },

    async search_notes(args = {}) {
      const q = String(args.query || '').trim()
      if (!q) throw rpcError(-32602, '缺少 query')
      const dirs = await scanRoots(args.root)
      const limit = Math.max(1, Math.min(MAX_SEARCH_FILES, Number(args.limit) || 50))
      const needle = q.toLowerCase()
      const notes = await walkNotes(dirs)
      const files = []
      const started = Date.now()
      for (const n of notes) {
        if (files.length >= limit || Date.now() - started > 6000) break
        const nameHit = n.name.replace(NOTE_EXT, '').toLowerCase().includes(needle)
        let count = 0
        const matches = []
        if (n.size <= 2 * 1024 * 1024) {
          try {
            const lines = (await fs.readFile(n.path, 'utf8')).split(/\r?\n/)
            for (let i = 0; i < lines.length; i++) {
              const lower = lines[i].toLowerCase()
              let at = lower.indexOf(needle)
              while (at !== -1) {
                count++
                if (matches.length < 3) matches.push({ line: i + 1, text: lines[i].trim().slice(0, 160) })
                at = lower.indexOf(needle, at + needle.length)
              }
            }
          } catch {}
        }
        if (nameHit || count) files.push({ path: n.path, name: n.name, nameHit, count, matches })
      }
      return { query: q, total: files.length, files }
    },

    async get_state() {
      return {
        app: 'Paperwind',
        version: appVersion || '',
        allowWrite: config.allowWrite,
        roots: (await effectiveRoots()).map((r) => ({ path: r.real, name: r.name, manual: r.manual })),
        openDocs: (listOpenDocs() || []).map((d) => ({ path: d.path, dirty: !!d.dirty })),
        uptimeSeconds: startedAt ? Math.round((Date.now() - startedAt) / 1000) : 0,
        calls,
      }
    },

    async open_note(args = {}) {
      const { abs } = await resolveInRoots(args.path)
      const ok = await openNote(abs)
      return { path: abs, opened: !!ok }
    },

    async create_note(args = {}) {
      requireWrite()
      const rootRaw = String(args.root || '').trim()
      if (!rootRaw) throw rpcError(-32602, '缺少 root')
      const roots = await effectiveRoots()
      const root = roots.find((r) => samePath(r.real, rootRaw) || samePath(r.path, rootRaw))
      if (!root) throw rpcError(-32000, `root 必须是白名单里已有的文件夹：${rootRaw}`)
      let name = String(args.name || '').trim().replace(/[\\/]+$/, '')
      if (!name) throw rpcError(-32602, '缺少 name')
      const parts = name.split(/[\\/]+/)
      if (parts.some((s) => !s || s === '.' || s === '..' || /[:*?"<>|]/.test(s))) throw rpcError(-32000, `文件名不合法：${name}`)
      if (!NOTE_EXT.test(name)) name += '.md'
      const abs = path.resolve(root.real, name)
      if (!(await insideRoots(abs))) throw rpcError(-32000, '不能建到白名单外')
      if (fsSync.existsSync(abs)) throw rpcError(-32000, `文件已存在，不会覆盖：${abs}`)
      await fs.mkdir(path.dirname(abs), { recursive: true })
      const content = String(args.content ?? '')
      await writeFileAtomic(abs, content)
      const st = await fs.stat(abs)
      return { path: abs, name: path.basename(abs), sha256: sha256(content), size: st.size }
    },

    async write_note(args = {}) {
      requireWrite()
      const { abs } = await resolveInRoots(args.path)
      assertNotDirty(abs)
      const baseHash = String(args.baseHash || '')
      if (!baseHash) throw rpcError(-32602, '缺少 baseHash：先 read_note 拿到 sha256 再写')
      const { content: old } = await readText(abs)
      if (sha256(old) !== baseHash) throw rpcError(-32001, '冲突：文件在你读取之后已被修改，请重新 read_note 再写')
      const content = String(args.content ?? '')
      await writeFileAtomic(abs, content)
      await reloadDoc(abs)
      const st = await fs.stat(abs)
      return { path: abs, sha256: sha256(content), size: st.size, mtime: new Date(st.mtimeMs).toISOString() }
    },

    async edit_note(args = {}) {
      requireWrite()
      const { abs } = await resolveInRoots(args.path)
      assertNotDirty(abs)
      const oldText = String(args.oldText ?? '')
      if (!oldText) throw rpcError(-32602, '缺少 oldText')
      const baseHash = args.baseHash ? String(args.baseHash) : ''
      const { content: old } = await readText(abs)
      if (baseHash && sha256(old) !== baseHash) throw rpcError(-32001, '冲突：文件在你读取之后已被修改，请重新 read_note 再写')
      const first = old.indexOf(oldText)
      if (first < 0) throw rpcError(-32000, '没有找到 oldText，文件未修改')
      if (old.indexOf(oldText, first + oldText.length) >= 0) throw rpcError(-32000, 'oldText 命中多处，文件未修改；请带上更多上下文让它唯一')
      const next = old.slice(0, first) + String(args.newText ?? '') + old.slice(first + oldText.length)
      await writeFileAtomic(abs, next)
      await reloadDoc(abs)
      const st = await fs.stat(abs)
      return { path: abs, sha256: sha256(next), size: st.size, replaced: 1, mtime: new Date(st.mtimeMs).toISOString() }
    },
  }

  function requireWrite() {
    if (!config.allowWrite) throw rpcError(-32000, '写入未开启：请在 Paperwind 设置 → Agent 接入里打开「允许写入」')
  }
  function assertNotDirty(abs) {
    const open = (listOpenDocs() || []).find((d) => samePath(d.path, abs))
    if (open && open.dirty) throw rpcError(-32002, '文件正在 Paperwind 里打开且有未保存修改，先保存或关闭再让 agent 写')
  }

  // ---------- JSON-RPC ----------
  async function dispatch(msg) {
    const { id, method, params } = msg || {}
    const isNotify = id === undefined || id === null
    try {
      let result
      switch (method) {
        case 'initialize':
          result = { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'paperwind', version: appVersion || '1.0.0' } }
          break
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return { notify: true }
        case 'ping':
          result = {}
          break
        case 'tools/list':
          result = { tools: TOOLS }
          break
        case 'tools/call': {
          const name = params && params.name
          const args = (params && params.arguments) || {}
          const handler = HANDLERS[name]
          if (!handler) throw rpcError(-32601, `未知工具：${name}`)
          calls++
          try {
            const data = await handler(args)
            audit?.({ tool: name, args, ok: true })
            result = { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
          } catch (err) {
            audit?.({ tool: name, args, ok: false, error: err.message })
            result = { content: [{ type: 'text', text: `错误：${err.message}` }], isError: true }
          }
          break
        }
        default:
          throw rpcError(-32601, `未知方法：${method}`)
      }
      if (isNotify) return { notify: true }
      return { json: { jsonrpc: '2.0', id, result } }
    } catch (err) {
      if (isNotify) return { notify: true }
      const code = err.rpc ? err.rpc.code : -32603
      return { json: { jsonrpc: '2.0', id, error: { code, message: err.message || '服务内部错误' } } }
    }
  }

  // ---------- HTTP ----------
  function allowedHost(host) {
    const h = String(host || '').toLowerCase()
    return h === `127.0.0.1:${port}` || h === `localhost:${port}` || h === `[::1]:${port}`
  }
  function allowedOrigin(origin) {
    if (!origin) return true // 本机桥接不带 Origin
    try {
      const u = new URL(origin)
      return (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]') && Number(u.port || 80) === port
    } catch {
      return false
    }
  }
  function sendJSON(res, code, obj) {
    const body = JSON.stringify(obj)
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' })
    res.end(body)
  }

  function handleRequest(req, res) {
    if (!allowedHost(req.headers.host) || !allowedOrigin(req.headers.origin)) return sendJSON(res, 403, { error: 'forbidden' })
    const auth = String(req.headers.authorization || '')
    if (auth !== `Bearer ${config.token}`) return sendJSON(res, 401, { error: 'unauthorized' })
    const pathname = (req.url || '').split('?')[0]
    if (pathname !== '/mcp') return sendJSON(res, 404, { error: 'not found' })
    if (req.method === 'GET') {
      res.writeHead(405, { allow: 'POST' })
      return res.end()
    }
    if (req.method !== 'POST') return sendJSON(res, 405, { error: 'method not allowed' })
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY) {
        sendJSON(res, 413, { error: 'body too large' })
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', async () => {
      let msg
      try {
        msg = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        return sendJSON(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      }
      const list = Array.isArray(msg) ? msg : [msg]
      const out = []
      let notify = false
      for (const m of list) {
        const r = await dispatch(m)
        if (r.json) out.push(r.json)
        if (r.notify) notify = true
      }
      if (!out.length) {
        res.writeHead(202)
        return res.end()
      }
      sendJSON(res, 200, Array.isArray(msg) ? out : out[0])
    })
  }

  // ---------- 启停 ----------
  async function start() {
    if (server) return status()
    loadConfig()
    if (!config.token || config.token.length < 16) {
      config.token = crypto.randomBytes(32).toString('hex')
      saveConfig()
    }
    server = http.createServer((req, res) => {
      try {
        handleRequest(req, res)
      } catch {
        try {
          sendJSON(res, 500, { error: 'internal' })
        } catch {}
      }
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    port = server.address().port
    startedAt = Date.now()
    config.port = port
    config.pid = process.pid
    saveConfig()
    return status()
  }

  async function stop() {
    const s = server
    server = null
    port = 0
    config.port = 0
    config.pid = 0
    saveConfig()
    if (s) await new Promise((r) => s.close(() => r()))
    return status()
  }

  function status() {
    return {
      enabled: config.enabled,
      running: !!server,
      allowWrite: config.allowWrite,
      port: server ? port : 0,
      roots: config.roots.slice(),
      configFile,
    }
  }

  async function updateConfig(patch = {}) {
    loadConfig()
    if (typeof patch.allowWrite === 'boolean') config.allowWrite = patch.allowWrite
    if (Array.isArray(patch.roots)) {
      const next = []
      for (const r of patch.roots) {
        try {
          const real = await fs.realpath(String(r))
          if ((await fs.stat(real)).isDirectory() && !next.some((x) => samePath(x, real))) next.push(real)
        } catch {}
      }
      config.roots = next
    }
    if (typeof patch.enabled === 'boolean') config.enabled = patch.enabled
    saveConfig()
    if (config.enabled && !server) await start()
    else if (!config.enabled && server) await stop()
    return status()
  }

  async function setEnabled(on) {
    return updateConfig({ enabled: !!on })
  }

  // 程序启动时按保存的配置恢复
  async function restore() {
    loadConfig()
    if (config.enabled) {
      try {
        await start()
      } catch {}
    }
    return status()
  }

  return { start, stop, status, updateConfig, setEnabled, restore, effectiveRoots, configFile }
}

module.exports = { createAgentServer }