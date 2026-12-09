// 设置（设计规范 §6.6c）：标题栏齿轮按钮打开弹窗，按分组往下排。
// 这一版只有「动效」一组；以后新增设置项在同一个弹窗里追加分组。
import { icons } from './icons.js'

export const JUMP_EFFECTS = [
  { id: 'classic', name: '经典', desc: '翻页时旧页碎成粒子，链接跳转时旧页随风落成新页' },
  { id: 'curl', name: '卷纸翻书', desc: '旧页像一张纸从一侧卷起翻过' },
  { id: 'ink', name: '墨迹晕散', desc: '旧页像墨滴落在纸上一样化开、散尽' },
  { id: 'wind', name: '风吹纸页', desc: '旧页被风吹成一条条，飘离纸面' },
  { id: 'fade', name: '轻盈淡入', desc: '新页轻轻浮现，最安静' },
]

const KEY = 'jumpEffect'
const IDS = new Set(JUMP_EFFECTS.map((e) => e.id))

export function getJumpEffect() {
  try {
    const v = localStorage.getItem(KEY)
    return IDS.has(v) ? v : 'classic'
  } catch {
    return 'classic'
  }
}

export function setJumpEffect(id) {
  if (!IDS.has(id)) return
  try {
    localStorage.setItem(KEY, id)
  } catch {}
}

export function createSettings({ onChange, api } = {}) {
  let mask = null

  function close() {
    if (!mask) return
    const el = mask
    mask = null
    document.body.classList.remove('modal-open')
    el.classList.add('leaving')
    setTimeout(() => el.remove(), 150)
  }

  function open() {
    if (mask) return
    mask = document.createElement('div')
    mask.className = 'modal-mask'
    mask.innerHTML = `
      <div class="modal settings-modal" role="dialog" aria-label="设置">
        <div class="modal-title">设置</div>
        <div class="settings-group">
          <div class="settings-group-title">动效</div>
          <div class="settings-group-hint">翻页和文中链接跳转时播放</div>
          <div class="settings-options">
            ${JUMP_EFFECTS.map(
              (e) => `
              <button type="button" class="setting-row" data-effect="${e.id}" aria-pressed="false">
                <span class="setting-main">
                  <span class="setting-name">${e.name}</span>
                  <span class="setting-desc">${e.desc}</span>
                </span>
                <span class="setting-check">${icons.check}</span>
              </button>`
            ).join('')}
          </div>
        </div>
        <div class="settings-note">系统开启「减少动态效果」时，统一只做淡入。</div>
        <div class="settings-group agent-group">
          <div class="settings-group-title">Agent 接入</div>
          <div class="settings-group-hint">让 Claude Desktop、Trae 等 AI 通过 MCP 读取和修改允许文件夹里的笔记</div>
          <div class="settings-options">
            <button type="button" class="setting-row" data-agent="enabled" aria-pressed="false">
              <span class="setting-main">
                <span class="setting-name">允许 Agent 接入</span>
                <span class="setting-desc" data-el="enabled-desc">已关闭</span>
              </span>
              <span class="setting-check">${icons.check}</span>
            </button>
            <button type="button" class="setting-row" data-agent="allowWrite" aria-pressed="false">
              <span class="setting-main">
                <span class="setting-name">允许写入</span>
                <span class="setting-desc">关闭时 agent 只能读。写入必须带 baseHash；窗口里有未保存修改时会被拒绝</span>
              </span>
              <span class="setting-check">${icons.check}</span>
            </button>
          </div>
          <div class="settings-group-title agent-subtitle">允许访问的文件夹</div>
          <div class="agent-roots" data-el="roots"></div>
          <div class="agent-root-actions">
            <button type="button" class="btn" data-act="add-root">添加文件夹…</button>
          </div>
          <div class="settings-group-hint">在 Paperwind 里打开过的文件夹会自动加入；这里添加的是长期可用的固定笔记库。</div>
          <div class="agent-command">
            <div class="settings-group-hint">MCP 客户端里填写（stdio）：</div>
            <code data-el="cmd"></code>
          </div>
        </div>
        <div class="modal-actions">
          <span class="spacer"></span>
          <button type="button" class="btn primary" data-act="done">完成</button>
        </div>
      </div>`

    const rows = [...mask.querySelectorAll('.setting-row[data-effect]')]
    const mark = (id) => {
      rows.forEach((r) => {
        const on = r.dataset.effect === id
        r.classList.toggle('on', on)
        r.setAttribute('aria-pressed', on ? 'true' : 'false')
      })
    }
    mark(getJumpEffect())
    rows.forEach((r) => {
      r.addEventListener('click', () => {
        const id = r.dataset.effect
        setJumpEffect(id)
        mark(id)
        onChange?.(id)
      })
    })

    // ---- Agent 接入（PRD §3.10）----
    const q = (sel) => mask.querySelector(sel)
    let agentState = null
    function renderAgent(st) {
      if (!st) return
      agentState = st
      const enabled = !!st.enabled
      const rowEnabled = q('[data-agent=enabled]')
      const rowWrite = q('[data-agent=allowWrite]')
      rowEnabled.classList.toggle('on', enabled)
      rowEnabled.setAttribute('aria-pressed', enabled ? 'true' : 'false')
      q('[data-el=enabled-desc]').textContent = enabled
        ? st.running
          ? `运行中：127.0.0.1:${st.port}（仅本机）`
          : '已开启，等待启动'
        : '已关闭'
      rowWrite.classList.toggle('on', !!st.allowWrite)
      rowWrite.setAttribute('aria-pressed', st.allowWrite ? 'true' : 'false')
      rowWrite.disabled = !enabled
      const rootsEl = q('[data-el=roots]')
      rootsEl.innerHTML = ''
      const roots = st.roots || []
      for (const r of roots) {
        const item = document.createElement('div')
        item.className = 'agent-root'
        const name = document.createElement('span')
        name.className = 'agent-root-name'
        name.textContent = r.name || r.path
        name.title = r.path
        const tag = document.createElement('span')
        tag.className = 'agent-root-tag'
        tag.textContent = r.manual ? '手动' : '打开过的'
        item.append(name, tag)
        if (r.manual) {
          const del = document.createElement('button')
          del.type = 'button'
          del.className = 'agent-root-del'
          del.title = '从白名单移除'
          del.innerHTML = icons.close
          del.addEventListener('click', async () => {
            const manual = roots.filter((x) => x.manual && x.path !== r.path).map((x) => x.path)
            renderAgent(await api.agentSet({ roots: manual }))
          })
          item.append(del)
        }
        rootsEl.append(item)
      }
      if (!roots.length) {
        const empty = document.createElement('div')
        empty.className = 'settings-group-hint'
        empty.textContent = '还没有：先在 Paperwind 里打开一个文件夹，或点「添加文件夹…」。'
        rootsEl.append(empty)
      }
      q('[data-el=cmd]').textContent = st.bridgePath ? `node "${st.bridgePath}"` : ''
    }
    q('[data-agent=enabled]').addEventListener('click', async () => {
      renderAgent(await api.agentSet({ enabled: !(agentState && agentState.enabled) }))
    })
    q('[data-agent=allowWrite]').addEventListener('click', async () => {
      if (!agentState || !agentState.enabled) return
      renderAgent(await api.agentSet({ allowWrite: !agentState.allowWrite }))
    })
    q('[data-act=add-root]').addEventListener('click', async () => {
      const dir = await api.agentPickRoot()
      if (!dir) return
      const manual = [...((agentState && agentState.roots) || []).filter((r) => r.manual).map((r) => r.path), dir]
      renderAgent(await api.agentSet({ roots: manual }))
    })
    api.agentStatus().then(renderAgent).catch(() => {})
    mask.querySelector('[data-act=done]').addEventListener('click', close)
    mask.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      }
    })
    mask.addEventListener('mousedown', (e) => e.target === mask && close())
    document.body.appendChild(mask)
    document.body.classList.add('modal-open')
    mask.querySelector('.btn.primary').focus()
  }

  return { open, close, isOpen: () => !!mask }
}