#!/usr/bin/env node
// Paperwind Agent 桥接（PRD §3.10）：把 MCP 客户端（stdio，逐行 JSON-RPC）的请求
// 转发到 Paperwind 主进程里跑的本地服务 http://127.0.0.1:<port>/mcp。
// 端口与 token 从 %APPDATA%\Paperwind\agent.json 读（可用 PAPERWIND_AGENT_CONFIG 指定）。
// Paperwind 没在运行 / 没开启 Agent 接入时，明确报错，不自动启动程序。
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')

function configPath() {
  if (process.env.PAPERWIND_AGENT_CONFIG) return process.env.PAPERWIND_AGENT_CONFIG
  const appData = process.env.APPDATA || path.join(require('node:os').homedir(), 'AppData', 'Roaming')
  return path.join(appData, 'Paperwind', 'agent.json')
}

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), 'utf8'))
  } catch {
    return null
  }
}

const cfg = loadConfig()
if (!cfg || !cfg.enabled || !cfg.port || !cfg.token) {
  process.stderr.write('Paperwind 的 Agent 接入没有开启（或程序未运行）。请在 Paperwind 设置 → Agent 接入里打开。\n')
  process.exit(1)
}

function post(payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload)
    const req = http.request(
      {
        host: '127.0.0.1',
        port: cfg.port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'content-length': Buffer.byteLength(body),
          authorization: `Bearer ${cfg.token}`,
        },
      },
      (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (data += c))
        res.on('end', () => {
          if (res.statusCode === 202) return resolve(null)
          if (res.statusCode !== 200) return reject(new Error(`Paperwind 返回 ${res.statusCode}：${data.slice(0, 200)}`))
          try {
            resolve(JSON.parse(data))
          } catch (err) {
            reject(err)
          }
        })
      }
    )
    req.on('error', reject)
    req.end(body)
  })
}

// 逐行读 stdin，按顺序转发，避免并发写乱序
let queue = Promise.resolve()
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let at
  while ((at = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, at).trim()
    buffer = buffer.slice(at + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n')
      continue
    }
    queue = queue
      .then(() => post(msg))
      .then((res) => {
        if (res) process.stdout.write(JSON.stringify(res) + '\n')
      })
      .catch((err) => {
        const id = msg && msg.id !== undefined ? msg.id : null
        const isNotify = id === null
        process.stderr.write(`[paperwind] ${err.message}\n`)
        if (!isNotify) {
          process.stdout.write(
            JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: `Paperwind 不可用：${err.message}` } }) + '\n'
          )
        }
      })
  }
})
process.stdin.on('end', () => queue.finally(() => process.exit(0)))