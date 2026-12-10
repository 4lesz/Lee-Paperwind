// 连续写作：篇目树（含子文件夹）、上一篇 / 下一篇（PRD §3.6，设计规范 §4.11、§4.13）
import { icons } from './icons.js'
import { escapeHtml } from './ui.js'

// 文件名开头的编号：01- / 1. / 2_ / 1.2- / 第3章
const NUM_PREFIX = /^(\d+(?:[.\-_、]\d+)*[.\-_、\s]*|第\s*[\d一二三四五六七八九十百千]+\s*[章节篇回部集卷]\s*)/
export function splitName(fileName) {
  const base = fileName.replace(/\.(md|markdown|mdown|mkd)$/i, '')
  const m = base.match(NUM_PREFIX)
  if (m && m[0].length < base.length) {
    return { prefix: m[0].replace(/[.\-_、\s]+$/, ''), title: base.slice(m[0].length).trim() || base }
  }
  return { prefix: '', title: base }
}
const norm = (p) => (p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
export const sameFile = (a, b) => !!a && !!b && norm(a) === norm(b)
export const dirOfPath = (p) => (p ? p.replace(/[\\/][^\\/]*$/, '') : null)
// p 是否在文件夹 root 之内（含 root 本身）
export const isWithin = (p, root) => !!p && !!root && (norm(p) === norm(root) || norm(p).startsWith(norm(root) + '\\'))

export function createFolderNav({ api, listEl, footEl, pagerEl, searchBar, getCurrent, onOpen, onOpenFolder, onListed, getIndex, isEditing, onTurn, onEditIndex, onMissing, onNew, onNewInFolder, onNewNext, onRename, onDelete, onSearchOpen, onMove }) {
  // dir：树的根；files：树里全部文章（按树的顺序）；tree：根下的条目
  // prevFiles：本次刷新前的文章列表，当前篇被删除后用它找「下一篇」（PRD §3.6 v0.16）
  const nav = { dir: null, name: '', files: [], prevFiles: [], tree: [], truncated: false }
  const expanded = new Set() // 手动展开的文件夹（本次运行期间保持）
  const collapsed = new Set() // 手动收起的文件夹（即使当前文章在里面也保持收起）
  let seq = 0

  // ---- 拖动移动（PRD §3.6 v0.17）----
  // 拖到文件夹上 = 移入该文件夹；拖到文章上 = 移到该文章所在的文件夹
  let dragPath = null
  let dragKind = null
  function dragDest(c) {
    return c.type === 'dir' ? c.path : dirOfPath(c.path)
  }
  function canDrop(c) {
    if (!dragPath || !c) return false
    const dest = dragDest(c)
    if (sameFile(dragPath, c.path)) return false // 拖到自己身上
    if (dragKind === 'dir' && isWithin(dest, dragPath)) return false // 自己或自己的子文件夹
    if (sameFile(dirOfPath(dragPath), dest)) return false // 已经在同一个文件夹里
    return true
  }
  function clearDrop() {
    for (const el of listEl.querySelectorAll('.drop-target, .drop-blocked')) el.classList.remove('drop-target', 'drop-blocked')
  }
  function endDrag() {
    dragPath = null
    dragKind = null
    clearDrop()
    listEl.querySelectorAll('.dragging').forEach((el) => el.classList.remove('dragging'))
  }
  function startDrag(e, c, li) {
    dragPath = c.path
    dragKind = c.type
    li.classList.add('dragging')
    try {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', c.path)
    } catch {}
  }
  function dragOver(e, c, li) {
    if (!dragPath) return
    e.preventDefault() // 允许放下；无效目标也接住，由主程序给出原因提示
    e.stopPropagation()
    const ok = canDrop(c)
    if (e.dataTransfer) e.dataTransfer.dropEffect = ok ? 'move' : 'none'
    if (!li.classList.contains(ok ? 'drop-target' : 'drop-blocked')) {
      clearDrop()
      li.classList.add(ok ? 'drop-target' : 'drop-blocked')
    }
  }
  function dragLeave(e, li) {
    if (li.contains(e.relatedTarget)) return
    li.classList.remove('drop-target', 'drop-blocked')
  }
  function dropOn(e, c) {
    if (!dragPath) return
    e.preventDefault()
    e.stopPropagation()
    const src = dragPath
    const kind = dragKind
    endDrag()
    onMove?.(src, dragDest(c), kind)
  }
  function bindDrag(li, c) {
    li.draggable = true
    li.addEventListener('dragstart', (e) => startDrag(e, c, li))
    li.addEventListener('dragend', endDrag)
    li.addEventListener('dragover', (e) => dragOver(e, c, li))
    li.addEventListener('dragleave', (e) => dragLeave(e, li))
    li.addEventListener('drop', (e) => dropOn(e, c))
  }

  // ---- 篇目搜索（PRD §3.6 v0.14，设计规范 §4.11 v1.11）----
  const searchInput = searchBar?.input || null
  const searchClear = searchBar?.clear || null
  let query = '' // 当前搜索词（去掉首尾空白）
  let searching = false
  let searchRes = null // { files, truncated }
  let searchSeq = 0 // 丢弃过期的搜索结果
  let searchTimer = 0

  // 把 text 里的关键词标成 <mark>；给了 start/len 时只标指定位置（命中片段）
  function markText(text, q, start = -1, len = 0) {
    if (!text) return ''
    if (start >= 0) {
      return `${escapeHtml(text.slice(0, start))}<mark>${escapeHtml(text.slice(start, start + len))}</mark>${escapeHtml(text.slice(start + len))}`
    }
    const needle = q.toLowerCase()
    const lower = text.toLowerCase()
    let i = lower.indexOf(needle)
    if (i === -1) return escapeHtml(text)
    let out = ''
    let last = 0
    while (i !== -1) {
      out += escapeHtml(text.slice(last, i)) + '<mark>' + escapeHtml(text.slice(i, i + needle.length)) + '</mark>'
      last = i + needle.length
      i = lower.indexOf(needle, last)
    }
    return out + escapeHtml(text.slice(last))
  }

  function resetSearch() {
    clearTimeout(searchTimer)
    searchSeq++
    query = ''
    searching = false
    searchRes = null
    if (searchInput) searchInput.value = ''
    if (searchClear) searchClear.hidden = true
  }

  async function runSearch() {
    const q = query
    if (!q || !nav.dir) {
      searching = false
      searchRes = null
      render()
      return
    }
    const my = ++searchSeq
    searching = true
    render()
    let res = null
    try {
      res = await api.searchFolder(nav.dir, q)
    } catch {}
    if (my !== searchSeq || q !== query) return // 期间又输入了别的词
    searching = false
    searchRes = res && !res.error ? { files: res.files || [], truncated: !!res.truncated } : { files: [], truncated: false }
    render()
  }

  function onSearchInput() {
    const first = !query
    query = searchInput.value.trim()
    if (searchClear) searchClear.hidden = !searchInput.value
    clearTimeout(searchTimer)
    if (!query) {
      searchSeq++
      searching = false
      searchRes = null
      render()
      return
    }
    if (first) (listEl.closest('.sidebar') || listEl).scrollTop = 0 // 让搜索框和结果都露出来
    searching = true // 先显示「正在搜索…」，约 0.25 秒后真正开始
    searchSeq++
    render()
    searchTimer = setTimeout(runSearch, 250)
  }

  function clearSearch({ focus = true } = {}) {
    resetSearch()
    render()
    if (focus) searchInput?.focus()
  }

  function renderSearchResults() {
    if (searching) {
      listEl.innerHTML = '<li class="files-empty search-status">正在搜索…</li>'
      return
    }
    if (!searchRes) {
      listEl.innerHTML = ''
      return
    }
    if (!searchRes.files.length) {
      listEl.innerHTML = `<li class="files-empty search-empty"><p>没有找到“${escapeHtml(query)}”</p><p class="search-hint">只搜索当前文件夹里的文章</p></li>`
      return
    }
    const items = []
    const summary = document.createElement('li')
    summary.className = 'search-summary'
    summary.textContent = searchRes.truncated
      ? `超过 ${searchRes.files.length} 篇，只显示前 ${searchRes.files.length} 篇`
      : `${searchRes.files.length} 篇匹配`
    items.push(summary)
    for (const f of searchRes.files) {
      const li = document.createElement('li')
      li.className = 'search-result'
      li.dataset.path = f.path
      li.title = f.path
      const { prefix, title } = splitName(f.name)
      const total = f.count + (f.nameHit ? 1 : 0)
      const dir = dirOfPath(f.path)
      const rel = dir && nav.dir && !sameFile(dir, nav.dir) ? f.path.slice(nav.dir.length + 1).replace(/[\\/][^\\/]*$/, '').replace(/\\/g, '/') : ''
      const snips = f.matches.map((m) => `<div class="search-snip">${markText(m.text, query, m.start, m.len)}</div>`).join('')
      li.innerHTML = `<div class="search-file">
          <span class="search-name">${prefix ? `<span class="file-prefix">${markText(prefix, query)}</span>` : ''}<span class="file-title">${markText(title, query)}</span></span>
          <span class="search-count">${total > 3 ? '3+' : total}</span>
        </div>${rel ? `<div class="search-dir">${escapeHtml(rel)}</div>` : ''}${snips}`
      li.querySelector('.search-file').onclick = () => onSearchOpen?.(f.path, query)
      items.push(li)
    }
    listEl.replaceChildren(...items)
  }

  // root：明确把 dir 作为新的根（打开文件夹）；否则 dir 在当前树内时保持原来的根
  // scroll：'top' 打开文件夹时从顶部看起；不传则在同一棵树里换篇时定位当前篇、自动刷新时保持不动
  async function setDir(dir, { force = false, root = false, scroll = null } = {}) {
    if (!dir) {
      nav.dir = null
      nav.files = []
      nav.prevFiles = []
      nav.tree = []
      resetSearch()
      api.watchFolder(null)
      render()
      onListed?.(nav)
      return nav
    }
    if (root) resetSearch() // 打开 / 重新打开文件夹时清空搜索（§4.11 v1.11）
    const target = !root && nav.dir && isWithin(dir, nav.dir) ? nav.dir : dir
    if (!force && nav.dir && sameFile(nav.dir, target)) {
      scrollMode = scroll || 'current' // 在同一棵树里换了一篇：把它滚进视野
      render()
      return nav
    }
    const my = ++seq
    const res = await api.listFolder(target)
    if (my !== seq) return nav // 期间又切换了文件夹
    const changed = !nav.dir || !sameFile(nav.dir, res.dir)
    if (changed) {
      expanded.clear()
      collapsed.clear()
      scrollMode = scroll || 'current' // 打开文件夹时用 'top'：不跟着上次读到的那篇滚到列表最下面
      resetSearch() // 换文件夹时清空搜索（§4.11 v1.11）
    } // 同一文件夹的自动刷新（文件增删）：保持用户当前滚动位置
    const before = nav.files
    nav.dir = res.dir
    nav.name = res.name
    nav.tree = res.tree || []
    nav.prevFiles = changed ? [] : before
    nav.files = res.all || res.files || []
    nav.truncated = !!res.truncated
    api.watchFolder(res.dir)
    render()
    onListed?.(nav)
    if (!changed && query) runSearch() // 同一文件夹里文件变了：结果跟着刷新
    return nav
  }

  // 某个文件夹下（不含更深层）的文章；dir 为根时就是第一层
  function filesIn(dir) {
    if (!dir || !nav.dir) return []
    if (sameFile(dir, nav.dir)) return nav.tree.filter((c) => c.type === 'file')
    const find = (list) => {
      for (const c of list) {
        if (c.type !== 'dir') continue
        if (sameFile(c.path, dir)) return c
        if (isWithin(dir, c.path)) return find(c.children)
      }
      return null
    }
    const node = find(nav.tree)
    return node ? node.children.filter((c) => c.type === 'file') : []
  }
  // 上一篇 / 下一篇只在当前文章所在的同一个文件夹内（§4.13 v1.4）
  const siblingsOf = (p) => filesIn(dirOfPath(p))
  const index = (list) => list.findIndex((f) => sameFile(f.path, getCurrent().path))
  const prev = () => {
    const list = siblingsOf(getCurrent().path)
    const i = index(list)
    return i > 0 ? list[i - 1] : null
  }
  const next = () => {
    const list = siblingsOf(getCurrent().path)
    const i = index(list)
    return i >= 0 && i < list.length - 1 ? list[i + 1] : null
  }

  // 文件夹是否展开：手动展开的、或当前文章所在路径上的（手动收起的除外）
  function isOpen(dirPath, curPath) {
    const k = norm(dirPath)
    if (collapsed.has(k)) return false
    return expanded.has(k) || (!!curPath && isWithin(curPath, dirPath))
  }
  function toggle(dirPath, curPath) {
    const k = norm(dirPath)
    if (isOpen(dirPath, curPath)) {
      expanded.delete(k)
      collapsed.add(k)
    } else {
      collapsed.delete(k)
      expanded.add(k)
    }
    render()
  }

  let lastCur = null
  // 列表滚动策略：'keep' 保持用户当前位置；'current' 滚到当前篇；'top' 回到顶部。
  // 打开文件夹时用 'top'：上次读到的那篇往往在列表靠下，跟着它滚会把列表直接甩到最下面（2026-12-03 试用反馈）
  let scrollMode = 'keep'
  function render() {
    const cur = getCurrent()
    // 切换到新的一篇时，它所在路径上手动收起的文件夹重新展开，保证当前文章可见
    if (cur.path && !sameFile(cur.path, lastCur)) {
      for (const k of [...collapsed]) if (isWithin(cur.path, k)) collapsed.delete(k)
      lastCur = cur.path
    }
    if (!nav.dir) {
      listEl.innerHTML = `<li class="files-empty"><p>打开一个文件后，这里会列出同一文件夹里的文章</p><button class="btn" type="button" data-act="open-folder">打开文件夹…</button></li>`
      listEl.querySelector('[data-act=open-folder]').onclick = () => onOpenFolder()
      footEl.hidden = true
    } else if (renaming && listEl.querySelector('.file-rename')) {
      // 正在就地改名时，自动刷新（文件增删、保存后重画）不要重建列表：
      // 否则用户正在输入的输入框会被换掉，名字白输（2026-12-03 自测中偶发）
      renderPager()
      return
    } else if (query) {
      renderSearchResults()
      footEl.hidden = false
      footEl.innerHTML = `<span class="folder-icon">${icons.folder}</span><span class="folder-name">${escapeHtml(nav.name)}</span>`
      footEl.title = nav.dir
    } else {
      const items = []
      const build = (list, depth) => {
        for (const c of list) {
          const li = document.createElement('li')
          li.style.setProperty('--depth', depth)
          li.dataset.path = c.path
          li.title = c.name
          const { prefix, title } = splitName(c.name)
          const label = `${prefix ? `<span class="file-prefix">${escapeHtml(prefix)}</span>` : ''}<span class="file-title">${escapeHtml(title)}</span>`
          if (c.type === 'dir') {
            const open = isOpen(c.path, cur.path)
            li.className = 'folder-item' + (open ? ' open' : '')
            li.setAttribute('aria-expanded', open ? 'true' : 'false')
            li.innerHTML = `<span class="folder-chev">${icons.chevron}</span>${label}`
            bindDrag(li, c)
            li.onclick = () => toggle(c.path, cur.path)
            li.oncontextmenu = (e) => {
              e.preventDefault()
              openFolderMenu(e, c.path)
            }
            items.push(li)
            if (open) build(c.children, depth + 1)
          } else {
            const current = sameFile(c.path, cur.path)
            li.className = 'file-item' + (current ? ' current' : '')
            li.innerHTML = `${label}${current && cur.dirty ? '<span class="file-dot"></span>' : ''}`
            bindDrag(li, c)
            li.onclick = () => !current && onOpen(c.path)
            li.oncontextmenu = (e) => {
              e.preventDefault()
              openFileMenu(e, c.path)
            }
            items.push(li)
          }
        }
      }
      build(nav.tree, 0)
      listEl.replaceChildren(...items)
      if (!nav.files.length) {
        // 空文件夹也能直接开工（PRD §3.6 v0.7）
        listEl.innerHTML = `<li class="files-empty"><p>这个文件夹里还没有 Markdown 文件</p><button class="btn" type="button" data-new-file>新建一篇</button></li>`
        listEl.querySelector('[data-new-file]').onclick = () => onNew?.()
      }
      footEl.hidden = false
      footEl.innerHTML = `<span class="folder-icon">${icons.folder}</span><span class="folder-name">${escapeHtml(nav.name)}</span>`
      footEl.title = nav.dir
    }
    if (renaming) mountRename()
    const mode = scrollMode
    scrollMode = 'keep'
    if (nav.dir) {
      if (mode === 'top') (listEl.closest('.sidebar') || listEl).scrollTop = 0
      else if (mode === 'current') listEl.querySelector('.current')?.scrollIntoView({ block: 'nearest' })
    }
    renderPager()
  }

  // ---- 右键菜单 / 就地改名（PRD §3.1 v0.10）----
  let renaming = null // 正在就地改名的文件路径
  let menuClose = null // 点击菜单外部时关闭菜单的监听
  function closeFileMenu() {
    document.querySelector('.files-menu')?.remove()
    if (menuClose) {
      document.removeEventListener('mousedown', menuClose)
      menuClose = null
    }
  }
  // 弹出菜单。关闭监听必须忽略菜单内部的按下：
  // 否则真实点击时 mousedown 就先把自己删掉，按钮的 click 永远不触发（表现为「点了没反应」）
  function popupMenu(e, items) {
    closeFileMenu()
    const menu = document.createElement('div')
    menu.className = 'files-menu'
    for (const item of Array.isArray(items) ? items : [items]) {
      const b = document.createElement('button')
      b.type = 'button'
      if (item.danger) b.className = 'danger'
      b.textContent = item.label
      b.onclick = () => {
        closeFileMenu()
        item.run()
      }
      menu.append(b)
    }
    document.body.append(menu)
    menu.style.left = Math.min(e.clientX, window.innerWidth - menu.offsetWidth - 8) + 'px'
    menu.style.top = Math.min(e.clientY, window.innerHeight - menu.offsetHeight - 8) + 'px'
    menuClose = (ev) => {
      if (!menu.contains(ev.target)) closeFileMenu()
    }
    document.addEventListener('mousedown', menuClose)
  }
  function openFileMenu(e, p) {
    popupMenu(e, [
      {
        label: '打开文件位置',
        run: () => api.revealPath(p, false),
      },
      {
        label: '重命名',
        run: () => {
          renaming = p
          render()
        },
      },
      {
        label: '删除…',
        danger: true,
        run: () => onDelete?.(p), // 移到回收站，删除前确认（PRD §3.6 v0.16）
      },
    ])
  }
  function openFolderMenu(e, dirPath) {
    popupMenu(e, [
      {
        label: '新建文章',
        run: () => onNewInFolder?.(dirPath),
      },
      {
        label: '打开文件夹位置',
        run: () => api.revealPath(dirPath, true),
      },
    ])
  }
  function mountRename() {
    const p = renaming
    const li = [...listEl.querySelectorAll('.file-item')].find((x) => sameFile(x.dataset.path, p))
    if (!li) {
      renaming = null
      return
    }
    const input = document.createElement('input')
    input.className = 'file-rename'
    input.value = li.title.replace(/\.(md|markdown|mdown|mkd|txt)$/i, '')
    input.setAttribute('aria-label', '重命名')
    li.replaceChildren(input)
    input.focus()
    input.select()
    let done = false
    const finish = async (commit) => {
      if (done) return
      done = true
      renaming = null
      const v = input.value.trim()
      if (commit && v) await onRename?.(p, v)
      render()
    }
    input.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter') {
        e.preventDefault()
        finish(true)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        finish(false)
      }
    })
    input.addEventListener('blur', () => finish(true))
  }

  // 翻页目标：属性区里指定的优先（§4.13b），否则按同一文件夹内的文件名顺序（§4.13）
  // 返回 { kind: 'file', path, hash, title, custom } | { kind: 'missing', name, link, custom } | { kind: 'hidden', custom } | null
  function target(side) {
    const ix = getIndex?.()?.[side]
    if (ix) {
      if (ix.hide) return { kind: 'hidden', custom: true }
      if (!ix.exists) return { kind: 'missing', custom: true, name: ix.name, link: ix.link }
      return { kind: 'file', custom: true, path: ix.path, hash: ix.hash || '', title: ix.text || splitName(ix.name).title }
    }
    const f = side === 'prev' ? prev() : next()
    return f ? { kind: 'file', custom: false, path: f.path, hash: '', title: splitName(f.name).title } : null
  }

  function renderPager() {
    const cur = getCurrent()
    const editing = !!isEditing?.() && !!cur.path
    const t = { prev: target('prev'), next: target('next') }
    const shown = (x) => x && x.kind !== 'hidden'
    const anyCustom = t.prev?.custom || t.next?.custom
    // 有可翻的一侧就显示；编辑模式下打开了文件夹（或已有指定）时也显示，方便直接指定（§4.13b）
    const show = !!cur.path && (shown(t.prev) || shown(t.next) || (editing && (nav.dir || nav.files.length >= 2 || anyCustom)))
    if (!show) {
      pagerEl.replaceChildren()
      pagerEl.hidden = true
      return
    }
    pagerEl.hidden = false
    const word = { prev: '‹ 上一篇', next: '下一篇 ›' }
    const slot = (side) => {
      const x = t[side]
      const custom = editing && x?.custom
      const label = side === 'prev'
        ? `${word.prev}${custom ? '<span class="pager-custom"> · 已指定</span>' : ''}`
        : `${custom ? '<span class="pager-custom">已指定 · </span>' : ''}${word.next}`
      const edit = editing ? `<button type="button" class="pager-edit" data-side="${side}" data-tip="指定${side === 'prev' ? '上一篇' : '下一篇'}…" aria-label="指定${side === 'prev' ? '上一篇' : '下一篇'}">${icons.pencil}</button>` : ''
      if (shown(x)) {
        const title = x.kind === 'missing' ? `找不到 ${x.name}` : x.title
        return `<div class="pager-slot" data-side="${side}"><button type="button" class="pager-card ${side}${x.kind === 'missing' ? ' missing' : ''}" data-side="${side}">
          <span class="pager-label">${label}</span>
          <span class="pager-title">${escapeHtml(title)}</span></button>${edit}</div>`
      }
      if (!editing) return '<span class="pager-gap"></span>'
      // 编辑模式下最后一篇：右侧卡片直接新建下一篇（§4.13 v1.10）
      if (side === 'next' && !x && nav.dir) {
        return `<div class="pager-slot" data-side="next"><button type="button" class="pager-card ghost new-next" data-side="next">
          <span class="pager-label">${word.next}</span>
          <span class="pager-title">＋ 新建下一篇</span></button></div>`
      }
      // 空着的一侧：占位卡片，点击指定
      return `<div class="pager-slot" data-side="${side}"><button type="button" class="pager-card ghost" data-side="${side}">
        <span class="pager-label">${label}</span>
        <span class="pager-title">${x?.kind === 'hidden' ? '已隐藏 · 点击更改' : '＋ 指定…'}</span></button></div>`
    }
    pagerEl.innerHTML = slot('prev') + slot('next')
    pagerEl.querySelectorAll('.pager-card').forEach((b) => {
      const side = b.dataset.side
      b.onclick = () => {
        const x = target(side)
        if (b.classList.contains('new-next')) return onNewNext?.()
        if (b.classList.contains('ghost')) return onEditIndex?.(side)
        if (x?.kind === 'missing') return onMissing?.(x)
        if (x?.kind === 'file') onTurn ? onTurn(side, x) : onOpen(x.path)
      }
    })
    pagerEl.querySelectorAll('.pager-edit').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation()
        onEditIndex?.(b.dataset.side)
      }
    })
  }

  // 展开文件所在路径上的文件夹，让新存进子文件夹的文章立即可见（AC-F30）
  function reveal(p) {
    if (!nav.dir || !p || !isWithin(p, nav.dir)) return
    let d = dirOfPath(p)
    while (d && isWithin(d, nav.dir) && !sameFile(d, nav.dir)) {
      expanded.add(norm(d))
      collapsed.delete(norm(d))
      d = dirOfPath(d)
    }
    scrollMode = 'current' // 新建 / 保存后把这一篇滚进视野
    render()
  }

  if (searchInput) {
    searchInput.addEventListener('input', onSearchInput)
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        clearSearch()
      }
    })
  }
  if (searchClear) searchClear.onclick = () => clearSearch()

  api.onFolderChanged(async (dir) => {
    if (nav.dir && sameFile(nav.dir, dir)) await setDir(dir, { force: true })
  })

  return { nav, setDir, render, reveal, prev, next, target, siblingsOf, refresh: () => nav.dir && setDir(nav.dir, { force: true }) }
}
