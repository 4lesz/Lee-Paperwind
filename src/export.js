// 导出为单个自包含 HTML（PRD §3.1 v0.13，设计规范 v1.10）
// 只导出正文：复制 #editor 当前 DOM，清掉编辑器内部属性，图片转成 Base64，
// 再把一套与阅读模式一致的浅色排版样式内嵌进去。PDF 由主进程用这份 HTML 打印。

const esc = (s) =>
  String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

// 与 style.css 阅读模式一致的浅色排版（导出件不跟随应用深浅色）
const CSS = `:root{
  --text:#1d1d1f;--text-secondary:rgba(60,60,67,.6);--text-tertiary:rgba(60,60,67,.3);
  --separator:rgba(60,60,67,.12);--accent:#e6a700;--mark:rgba(255,204,0,.38);
  --fill:rgba(120,120,128,.12);--fill-secondary:rgba(120,120,128,.08);--link:#007aff;
  --hl-keyword:#9b2393;--hl-string:#c41a16;--hl-number:#1c00cf;--hl-comment:#5d6c79;
  --hl-title:#326d74;--hl-attr:#815f03;--hl-built:#3900a0;--hl-meta:#643820;
  --hl-del:#c41a16;--hl-add:#1a7f37;
  --font-text:-apple-system,'SF Pro Text','Segoe UI Variable Text','Segoe UI','PingFang SC','Microsoft YaHei UI',sans-serif;
  --font-display:-apple-system,'SF Pro Display','Segoe UI Variable Display','Segoe UI','PingFang SC','Microsoft YaHei UI',sans-serif;
  --font-mono:'SF Mono','Cascadia Code',Consolas,'Microsoft YaHei UI',monospace;
  --r-xs:6px;--r-sm:12px;--r-md:16px;--r-lg:20px;--r-full:999px;
}
@page{size:A4;margin:18mm}
*{box-sizing:border-box}
html,body{background:#fff}
body{
  margin:0;color:var(--text);font-family:var(--font-text);font-size:17px;line-height:1.6;
  -webkit-print-color-adjust:exact;print-color-adjust:exact;
}
.doc{max-width:832px;margin:0 auto;padding:32px 56px 48px;word-wrap:break-word}
@media screen and (max-width:820px){.doc{padding:24px 20px 40px}}
@media print{.doc{max-width:none;padding:0}}
.prose :where(p){margin:0}
.prose > *{margin-top:0;margin-bottom:0}
.prose > * + *{margin-top:10px}
.prose h1,.prose h2,.prose h3,.prose h4,.prose h5,.prose h6{font-family:var(--font-display);letter-spacing:-.01em;break-after:avoid;page-break-after:avoid}
.prose h1{font-size:28px;font-weight:700;line-height:1.25;margin:32px 0 12px}
.prose h2{font-size:22px;font-weight:700;line-height:1.3;margin:28px 0 10px}
.prose h3{font-size:20px;font-weight:600;line-height:1.35;margin:24px 0 8px}
.prose h4{font-size:17px;font-weight:600;line-height:1.4;margin:20px 0 6px}
.prose h5{font-size:15px;font-weight:600;line-height:1.4;margin:16px 0 4px}
.prose h6{font-size:15px;font-weight:600;line-height:1.4;margin:16px 0 4px;color:var(--text-secondary)}
.prose > :first-child{margin-top:0!important}
.prose a{color:var(--link);text-decoration:none}
.prose strong{font-weight:700}
.prose mark{background:var(--mark);color:inherit;border-radius:var(--r-xs);padding:0 2px;-webkit-box-decoration-break:clone;box-decoration-break:clone}
.prose code{font-family:var(--font-mono);font-size:.88em;background:var(--fill);color:var(--text);padding:.1em 4px;border-radius:var(--r-xs)}
.code-block{position:relative;margin:16px 0;break-inside:avoid}
.code-block pre{margin:0}
.code-lang{position:absolute;top:8px;right:12px;font-family:var(--font-text);font-size:12px;color:var(--text-tertiary);pointer-events:none}
.prose pre{margin:16px 0;padding:16px 20px;border-radius:var(--r-md);background:var(--fill-secondary);line-height:1.55;break-inside:avoid}
.prose pre code{display:block;padding:0;background:none;border-radius:0;font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere}
.mermaid-figure{margin:16px 0;padding:16px 20px;border-radius:var(--r-md);background:var(--fill-secondary);text-align:center;break-inside:avoid}
.mermaid-figure svg{display:block;max-width:100%;height:auto;margin:0 auto}
.prose blockquote{position:relative;margin-left:0;margin-right:0;padding-left:16px;color:var(--text-secondary);break-inside:avoid}
.prose blockquote::before{content:'';position:absolute;left:0;top:2px;bottom:2px;width:3px;border-radius:var(--r-full);background:var(--accent)}
.prose hr{width:50%;margin:32px auto;border:none;border-top:1px solid var(--separator)}
.prose ul,.prose ol{padding-left:1.5em}
.prose li > p{margin:0}
.prose li + li{margin-top:4px}
.prose ul li::marker{color:var(--accent)}
.prose ol li::marker{color:var(--text-secondary);font-variant-numeric:tabular-nums}
.prose ul.task-list{list-style:none;padding-left:2px}
.prose ul.task-list li{display:flex;align-items:flex-start;gap:10px}
.prose ul.task-list li > label{flex-shrink:0;height:27px;display:flex;align-items:center}
.prose ul.task-list li > div{flex:1;min-width:0}
.prose ul.task-list input[type=checkbox]{appearance:none;-webkit-appearance:none;display:grid;place-items:center;width:20px;height:20px;margin:0;border:1.5px solid var(--text-tertiary);border-radius:var(--r-full);background:transparent}
.prose ul.task-list input[type=checkbox]::after{content:'';width:5px;height:10px;margin-top:-2px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg) scale(0)}
.prose ul.task-list input[type=checkbox]:checked{background:var(--accent);border-color:var(--accent)}
.prose ul.task-list input[type=checkbox]:checked::after{transform:rotate(45deg) scale(1)}
.prose ul.task-list li.checked > div{color:var(--text-tertiary)}
.prose table{width:100%;margin:16px 0;border-collapse:separate;border-spacing:0;table-layout:fixed;border:1px solid var(--separator);border-radius:var(--r-md);overflow:hidden;break-inside:avoid;page-break-inside:avoid}
.prose th,.prose td{padding:8px 12px;vertical-align:top;text-align:left;border-bottom:1px solid var(--separator)}
.prose tr:last-child > td{border-bottom:none}
.prose th{background:var(--fill-secondary);font-weight:600}
.prose td > p,.prose th > p{margin:0}
.prose img{display:inline-block;max-width:100%;height:auto;vertical-align:middle;border-radius:var(--r-md)}
.prose img.small{border-radius:0}
.hljs-comment,.hljs-quote{color:var(--hl-comment);font-style:italic}
.hljs-keyword,.hljs-selector-tag,.hljs-doctag,.hljs-literal{color:var(--hl-keyword);font-weight:600}
.hljs-string,.hljs-regexp,.hljs-meta .hljs-string{color:var(--hl-string)}
.hljs-number,.hljs-symbol,.hljs-bullet{color:var(--hl-number)}
.hljs-title,.hljs-section,.hljs-name,.hljs-title.function_{color:var(--hl-title)}
.hljs-attr,.hljs-attribute,.hljs-params,.hljs-variable,.hljs-template-variable{color:var(--hl-attr)}
.hljs-built_in,.hljs-type,.hljs-title.class_,.hljs-selector-class,.hljs-selector-id{color:var(--hl-built)}
.hljs-meta,.hljs-link{color:var(--hl-meta)}
.hljs-deletion{color:var(--hl-del)}
.hljs-addition{color:var(--hl-add)}
.hljs-emphasis{font-style:italic}
.hljs-strong{font-weight:700}
`

function dropAttrs(el) {
  for (const a of [...el.attributes]) {
    if (a.name.startsWith('data-') || a.name === 'contenteditable' || a.name === 'spellcheck' || a.name === 'draggable')
      el.removeAttribute(a.name)
  }
  for (const c of [...el.classList]) {
    if (c.startsWith('ProseMirror') || ['selectedCell', 'is-empty', 'is-editor-empty', 'is-pending'].includes(c)) el.classList.remove(c)
  }
  if (!el.classList.length) el.removeAttribute('class')
}

/**
 * @param {object} o
 * @param {HTMLElement} o.source 当前正文的根节点（#editor）
 * @param {string} o.title 文档标题（用于 <title>）
 * @param {(src: string) => Promise<string|null>} o.resolveImage 把正文里的图片地址换成 data URL / 远端地址
 * @returns {Promise<string>} 完整的 HTML 文本
 */
export async function buildExportHtml({ source, title, resolveImage }) {
  const root = source.cloneNode(true)
  root.removeAttribute('id')
  root.removeAttribute('contenteditable')

  // 文档属性（front matter）只是编辑器里的提示条，不进入导出件
  root.querySelectorAll('.front-matter, [data-type="front-matter"]').forEach((el) => el.remove())

  // 流程图：渲染成功时保留 SVG、去掉源码；未渲染或出错时保留源码代码块
  for (const box of [...root.querySelectorAll('.mermaid-view')]) {
    const svg = box.querySelector('svg')
    const pre = box.previousElementSibling
    if (svg) {
      const fig = document.createElement('div')
      fig.className = 'mermaid-figure'
      fig.appendChild(svg)
      if (pre && pre.matches('pre.mermaid-src')) pre.replaceWith(fig)
      else box.replaceWith(fig)
    }
    // 不管有没有 SVG，容器本身都不进入导出件（有 SVG 时已被 fig 取代）
    box.remove()
  }

  // 代码块的语言标签改成导出件自己的结构，避免保留 data-language
  for (const pre of [...root.querySelectorAll('pre[data-language]')]) {
    const lang = pre.getAttribute('data-language')
    pre.removeAttribute('data-language')
    if (!lang) continue
    const wrap = document.createElement('div')
    wrap.className = 'code-block'
    const tag = document.createElement('span')
    tag.className = 'code-lang'
    tag.textContent = lang
    pre.replaceWith(wrap)
    wrap.append(tag, pre)
  }

  // 任务清单改用导出件自己的类名
  root.querySelectorAll('ul[data-type="taskList"]').forEach((ul) => {
    ul.classList.add('task-list')
    ul.removeAttribute('data-type')
  })
  root.querySelectorAll('li[data-checked]').forEach((li) => {
    if (li.getAttribute('data-checked') === 'true') li.classList.add('checked')
    li.removeAttribute('data-checked')
  })

  root.querySelectorAll('*').forEach(dropAttrs)

  // 编辑器为了光标停在图片两侧会插入空的 <img alt="">，这些不是正文内容
  root.querySelectorAll('img:not([src]), img[src=""]').forEach((img) => img.remove())

  // 图片内嵌：本地图片转 Base64；远端图片保留地址；读不到时退回描述文字
  await Promise.all(
    [...root.querySelectorAll('img[src]')].map(async (img) => {
      const src = img.getAttribute('src') || ''
      let out = null
      try {
        out = await resolveImage(src)
      } catch {}
      if (out && /^(data:image\/|https?:\/\/)/i.test(out)) img.setAttribute('src', out)
      else img.replaceWith(document.createTextNode(img.getAttribute('alt') || ''))
    })
  )

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main class="doc prose">
${root.innerHTML}
</main>
</body>
</html>
`
}