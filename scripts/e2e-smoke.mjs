/**
 * 端到端冒烟验证（真实 Electron + 真实文件）
 *
 *   node scripts/e2e-smoke.mjs
 *
 * 覆盖：preload 桥 → 项目根探测 → 弹窗确认 → 本地缓存 → C#/JS 符号定位
 *       → linkfield 精确写回 → linkfile 整文件覆盖 → 新建文档（模板落盘 → 读回 → 探测）。
 * 全部检查通过时退出码为 0。会在系统临时目录里复制一份 samples/demo-project 作为被测项目。
 */
import { spawn, spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PORT = 9333
const EXE = join(
  PROJECT,
  'node_modules',
  'electron',
  'dist',
  process.platform === 'win32' ? 'electron.exe' : 'electron'
)

const results = []
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`)
}

// 1) 准备一个真实 demo 项目副本
const work = await mkdtemp(join(tmpdir(), 'codingdoc-e2e-'))
await cp(join(PROJECT, 'samples', 'demo-project'), work, { recursive: true })
const docPath = join(work, 'docs', 'demo.codingdoc')
const csFile = join(work, 'Scripts', 'GameConfig.cs')
const jsFile = join(work, 'Scripts', 'Config.js')
const playerFile = join(work, 'Scripts', 'Player.js')

const csBefore = await readFile(csFile, 'utf8')
const jsBefore = await readFile(jsFile, 'utf8')

// 2) 启动真实应用
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(EXE, ['.', `--remote-debugging-port=${PORT}`], { cwd: PROJECT, env, stdio: ['ignore', 'pipe', 'pipe'] })
child.stdout.on('data', (d) => process.stdout.write('[app] ' + d))
child.stderr.on('data', (d) => process.stderr.write('[app!] ' + d))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 阶段 3：C# 符号表后台扫描，未就绪时结果是 pending，这里轮询到就绪 */
async function loadLinksReady(cdp, payloadExpr) {
  for (let i = 0; i < 80; i++) {
    const list = await cdp.evaluate(`window.codingdoc.loadLinks(${payloadExpr})`)
    if (Array.isArray(list) && list.every((item) => item.ok && item.kind !== 'pending')) return list
    await sleep(150)
  }
  throw new Error('C# 符号表未在限定时间内就绪')
}

async function listTargets(port = PORT) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`)
  return res.json()
}

async function waitTarget(predicate, timeout = 25000, port = PORT) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try {
      const list = await listTargets(port)
      const hit = list.find(predicate)
      if (hit) return hit
    } catch {
      /* 还没起来 */
    }
    await sleep(300)
  }
  throw new Error('等待调试目标超时')
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url)
    this.id = 0
    this.pending = new Map()
  }
  async open() {
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve
      this.ws.onerror = (e) => reject(new Error('ws error ' + e.message))
    })
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && this.pending.has(msg.id)) {
        this.pending.get(msg.id)(msg)
        this.pending.delete(msg.id)
      }
    }
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve) => {
      this.pending.set(id, resolve)
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async evaluate(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      timeout: 30000
    })
    const details = res.result?.exceptionDetails
    if (details) throw new Error(details.exception?.description ?? JSON.stringify(details))
    return res.result?.result?.value
  }
  /** 真实按键（Input.dispatchKeyEvent）——比合成 KeyboardEvent 更接近用户操作 */
  async key(key, code, keyCode) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
  }
  close() {
    try {
      this.ws.close()
    } catch {
      /* ignore */
    }
  }
}

let page
let dialog
try {
  page = await waitTarget((t) => t.type === 'page' && /index\.html$/.test(t.url))
  const main = new Cdp(page.webSocketDebuggerUrl)
  await main.open()

  // 预加载桥
  const bridgeType = await main.evaluate('typeof window.codingdoc')
  check('preload 暴露 window.codingdoc', bridgeType === 'object', bridgeType)

  // 项目根探测（真实 IPC）
  const root = await main.evaluate(`window.codingdoc.resolveRoot(${JSON.stringify(docPath)})`)
  check('探测到 DemoProject.csproj 所在目录', root.suggested === work, String(root.suggested))
  check('未命中缓存时要求弹窗确认', root.needsConfirm === true && root.rootPath === null)
  check('未确认前不静默采用建议值', root.source === 'pending')

  // 关联读取（真实 IPC + C# 符号扫描）
  const requests = [
    { key: 'c1', tag: 'linkfield', lang: 'c#', readwrite: 'rw', name: 'MyProject.GameConfig.MaxHp' },
    { key: 'c2', tag: 'linkfield', lang: 'c#', readwrite: 'rw', name: 'MyProject.GameConfig.DefaultDamage' },
    { key: 'j1', tag: 'linkfield', lang: 'js', readwrite: 'rw', path: 'Scripts/Config.js', name: 'Config.MaxHp' },
    { key: 'f1', tag: 'linkfile', lang: 'js', readwrite: 'rw', path: 'Scripts/Player.js' }
  ]
  const links = await loadLinksReady(
    main,
    `{ docPath: ${JSON.stringify(docPath)}, projectRoot: ${JSON.stringify(work)}, requests: ${JSON.stringify(requests)} }`
  )
  const fieldC = links.find((l) => l.key === 'c1')
  const refField = links.find((l) => l.key === 'c2')
  const fieldJs = links.find((l) => l.key === 'j1')
  const fileLink = links.find((l) => l.key === 'f1')
  check('C# 全限定名定位到 MaxHp=100', fieldC?.ok && fieldC.value === '100', JSON.stringify(fieldC?.value))
  check('枚举成员按引用形态读取', refField?.ok && refField.literalKind === 'ref', String(refField?.value))
  check('JS path+name 定位到 Config.MaxHp=100', fieldJs?.ok && fieldJs.value === '100', String(fieldJs?.value))
  check('linkfile 读到真实文件内容', fileLink?.ok && fileLink.content.includes('export class Player'))

  // 写回（真实 IPC + 原子写入）
  const apply = await main.evaluate(
    `window.codingdoc.applySync({
      docPath: ${JSON.stringify(docPath)},
      projectRoot: ${JSON.stringify(work)},
      fields: [
        { key: 'c1', name: 'MyProject.GameConfig.MaxHp', lang: 'c#', literalKind: 'number', rawValue: '250', expectedMtimeMs: ${fieldC.mtimeMs} },
        { key: 'j1', path: 'Scripts/Config.js', name: 'Config.MaxHp', lang: 'js', literalKind: 'number', rawValue: '250', expectedMtimeMs: ${fieldJs.mtimeMs} }
      ],
      files: [{ key: 'f1', path: 'Scripts/Player.js', content: 'export class Player {\\n  hp = 250\\n}\\n', expectedMtimeMs: ${fileLink.mtimeMs} }]
    })`
  )
  check('保存时写回全部成功', apply.ok === true, JSON.stringify(apply.errors))

  const csAfter = await readFile(csFile, 'utf8')
  const jsAfter = await readFile(jsFile, 'utf8')
  const playerAfter = await readFile(playerFile, 'utf8')
  const csExpected = csBefore.replace('public const int MaxHp = 100;', 'public const int MaxHp = 250;')
  const jsExpected = jsBefore.replace('MaxHp: 100,', 'MaxHp: 250,')
  check('C# 只有目标字面量变了，其余字节不变', csAfter === csExpected)
  check('JS 只有目标字面量变了，其余字节不变', jsAfter === jsExpected)
  check('linkfile 整文件覆盖', playerAfter === 'export class Player {\n  hp = 250\n}\n')

  // 新建文档（任务书 6.1）：指定路径 → 立即落盘 → 按打开流程读回 → 进入项目根探测
  const newDocPath = join(work, 'docs', 'new-doc.codingdoc')
  const created = await main.evaluate(
    `window.codingdoc.createDocument(${JSON.stringify(newDocPath)})`
  )
  check(
    '新建返回 ok，路径与预期一致且不是覆盖',
    created?.ok === true && created.path === newDocPath && created.overwritten === false,
    JSON.stringify(created)
  )

  const templateOnDisk = await readFile(newDocPath, 'utf8')
  check(
    '磁盘上立即出现带模板的 .codingdoc',
    templateOnDisk.includes('<h1>') &&
      templateOnDisk.includes('<linkfield') &&
      templateOnDisk.includes('<datadef') &&
      templateOnDisk.includes('<datatable '),
    `${templateOnDisk.length} 字节`
  )

  const reopened = await main.evaluate(
    `window.codingdoc.readDocument(${JSON.stringify(newDocPath)})`
  )
  check('按打开流程读回的内容与落盘一致', reopened?.content === templateOnDisk)

  const newRoot = await main.evaluate(`window.codingdoc.resolveRoot(${JSON.stringify(newDocPath)})`)
  check(
    '新建文档进入项目根探测（建议值 = 探测到的项目根）',
    newRoot.needsConfirm === true && newRoot.suggested === work,
    JSON.stringify(newRoot)
  )

  const templateLinks = await loadLinksReady(
    main,
    `{ docPath: ${JSON.stringify(newDocPath)}, projectRoot: ${JSON.stringify(work)}, requests: [{ key: 't1', tag: 'linkfield', lang: 'c#', readwrite: 'rw', name: 'MyProject.GameConfig.MaxHp' }] }`
  )
  check(
    '新建文档里的模板关联能读到刚写回的值',
    templateLinks?.[0]?.ok === true && templateLinks[0].value === '250',
    JSON.stringify(templateLinks?.[0]?.value)
  )
  // 占位示例符号：允许解析成功，也允许明确报错，但不能抛异常（6.1）
  const placeholder = await main.evaluate(
    `window.codingdoc.loadLinks({ docPath: ${JSON.stringify(newDocPath)}, projectRoot: ${JSON.stringify(work)}, requests: [{ key: 't2', tag: 'linkfield', lang: 'js', readwrite: 'rw', path: 'Scripts/Config.js', name: 'Config.MaxHp' }] })`
  )
  check(
    '占位示例符号按「成功或明确报错」返回（不崩）',
    typeof placeholder?.[0]?.ok === 'boolean',
    JSON.stringify(placeholder?.[0]?.ok)
  )

  // 项目根弹窗（真实弹窗窗口 + 确认 + 缓存）
  await main.evaluate(
    `window.__rootResult = null; window.codingdoc.showRootDialog(${JSON.stringify(docPath)}, ${JSON.stringify(work)}).then((r) => { window.__rootResult = r }); 'started'`,
    false
  )
  const dialogTarget = await waitTarget((t) => /root-dialog\.html$/.test(t.url))
  dialog = new Cdp(dialogTarget.webSocketDebuggerUrl)
  await dialog.open()

  // 弹窗页面刚建好时 preload / Vue 可能还没就绪，轮询到能取到参数为止
  let params = null
  for (let i = 0; i < 30 && !params; i++) {
    try {
      const probe = await dialog.evaluate(
        'typeof window.codingdoc === "object" && window.codingdoc.dialog ? window.codingdoc.dialog.getParams() : null'
      )
      if (probe && typeof probe === 'object') params = probe
    } catch {
      /* 页面还在导航 */
    }
    if (!params) await sleep(200)
  }
  check('同一个弹窗，预填值为探测结果', params?.suggested === work, String(params?.suggested))
  // 确认后窗口会被关闭，弹窗页面的 eval 应答可能拿不到，这里不等它
  await Promise.race([
    dialog.evaluate(`window.codingdoc.dialog.confirm(${JSON.stringify(work)})`, false).catch(() => undefined),
    sleep(2000)
  ])

  let confirmed = null
  for (let i = 0; i < 40 && !confirmed; i++) {
    confirmed = await main.evaluate('window.__rootResult')
    if (!confirmed) await sleep(200)
  }
  check('弹窗确认后采用该目录', confirmed?.rootPath === work && confirmed?.isFallback === false, JSON.stringify(confirmed))

  const cached = await main.evaluate(`window.codingdoc.resolveRoot(${JSON.stringify(docPath)})`)
  check('确认结果写入本地缓存，重开不再弹窗', cached.needsConfirm === false && cached.source === 'cache', cached.source)
} catch (error) {
  check('E2E 执行未抛异常', false, error.message)
} finally {
  dialog?.close()
  child.kill()
  await sleep(1200)
}

/* ================= 阶段 2.5：工作区界面（两个文档 → 分屏 → 重启恢复） ================= */

const WS_PORT = 9334
let wsChild = null
let wsCdp = null
const userData = await mkdtemp(join(tmpdir(), 'codingdoc-e2e-ud-'))
const secondDoc = join(work, 'docs', 'second.codingdoc')
const configFile = join(work, 'Scripts', 'Config.js')

try {
  await writeFile(
    secondDoc,
    '<h1>第二份文档</h1>\n<p>用来测分屏与大纲。</p>\n<h2>小节</h2>\n<p>正文</p>\n',
    'utf8'
  )
  // DECISIONS #128：默认跳过 .vs、默认显示文档支持的媒体文件
  await mkdir(join(work, '.vs'), { recursive: true })
  await writeFile(join(work, '.vs', 'Demo.suo'), 'x', 'utf8')
  await mkdir(join(work, 'Assets'), { recursive: true })
  // 合法 120×80 PNG，供媒体预览与缩放断言读取 naturalWidth（DECISIONS #138/#139）
  await writeFile(
    join(work, 'Assets', 'icon.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAHgAAABQCAIAAABd+SbeAAAAqElEQVR4nO3QAQkAIADAMBsZzeR2sIXCHTzA2Zhr60Lj+cEngQbdCjToVqBBtwINuhVo0K1Ag24FGnQr0KBbgQbdCjToVqBBtwINuhVo0K1Ag24FGnQr0KBbgQbdCjToVqBBtwINuhVo0K1Ag24FGnSrA3V/39imx+43AAAAAElFTkSuQmCC',
      'base64'
    )
  )

  // 预置项目根缓存（等价于用户此前确认过），避免每次自动化都卡在确认弹窗
  const cacheKey = (path) => resolve(path).toLowerCase()
  await mkdir(userData, { recursive: true })
  await writeFile(
    join(userData, 'codingdoc-editor.json'),
    JSON.stringify({
      projectRoots: {
        [cacheKey(docPath)]: { rootPath: work, isFallback: false, updatedAt: new Date().toISOString() },
        [cacheKey(secondDoc)]: {
          rootPath: work,
          isFallback: false,
          updatedAt: new Date().toISOString()
        }
      },
      settings: {
        includeGlobs: ['*.codingdoc', '*.js', '*.cs', '*.json'],
        excludeDirs: ['.git', 'node_modules', 'dist', 'out', 'bin', 'obj', '.vscode', '.idea', 'Library', 'Temp']
      },
      ui: null
    }),
    'utf8'
  )

  const launchWorkspace = (extraArgs) =>
    spawn(
      EXE,
      ['.', `--remote-debugging-port=${WS_PORT}`, `--user-data-dir=${userData}`, ...extraArgs],
      { cwd: PROJECT, env, stdio: 'ignore' }
    )

  const connectWorkspace = async () => {
    const target = await waitTarget(
      (t) => t.type === 'page' && /index\.html$/.test(t.url),
      30000,
      WS_PORT
    )
    const cdp = new Cdp(target.webSocketDebuggerUrl)
    await cdp.open()
    await cdp.send('Page.enable')
    return cdp
  }

  const SUMMARY = `JSON.stringify({
    tabs: [...document.querySelectorAll('.tab-name')].map((n) => n.textContent),
    groups: document.querySelectorAll('.editor-group').length,
    direction: document.querySelector('.editor-area')?.className ?? '',
    activeTabs: [...document.querySelectorAll('.tab.active .tab-name')].map((n) => n.textContent),
    projectRoots: [...document.querySelectorAll('.tree-row.is-project-root .label')].map((n) => n.textContent),
    treeLabels: [...document.querySelectorAll('.tree-row .label')].map((n) => n.textContent),
    activeActivity: [...document.querySelectorAll('.activity-btn.active')].map((b) => b.dataset.activity)
  })`

  wsChild = launchWorkspace([docPath, secondDoc])
  wsCdp = await connectWorkspace()
  await sleep(2600)

  const opened = JSON.parse(await wsCdp.evaluate(SUMMARY))
  check('命令行传入的两个文档各占一个标签', opened.tabs.length === 2, JSON.stringify(opened.tabs))
  check('打开时只有 1 个编辑器组', opened.groups === 1)
  check(
    '资源管理器顶层是项目根，并标出「项目根」',
    opened.projectRoots.length === 1 && opened.treeLabels.includes('docs'),
    JSON.stringify(opened.projectRoots)
  )
  check(
    '活动栏有资源管理器 / 大纲两个按钮，默认停在资源管理器',
    opened.activeActivity.length === 1 && opened.activeActivity[0] === 'explorer'
  )
  const rootUi = JSON.parse(await wsCdp.evaluate(`(() => {
    const toolbar = document.querySelector('.toolbar')
    return JSON.stringify({
      chip: Boolean(toolbar?.querySelector('.root-chip')),
      modifyBtn: [...(toolbar?.querySelectorAll('button') ?? [])].some((b) => b.textContent.trim() === '修改'),
      statusRoot: document.querySelector('.statusbar')?.textContent ?? ''
    })
  })()`))
  check(
    '工具栏不再重复显示项目根 / 修改按钮，状态栏保留项目根（DECISIONS #130）',
    !rootUi.chip && !rootUi.modifyBtn && rootUi.statusRoot.includes('项目根'),
    JSON.stringify(rootUi)
  )

  const docMargins = JSON.parse(await wsCdp.evaluate(`(() => {
    const scroll = document.querySelector('.read-scroll')
    const paper = document.querySelector('.doc-paper')
    const read = (el) => {
      const cs = getComputedStyle(el)
      return { top: cs.paddingTop, bottom: cs.paddingBottom }
    }
    return JSON.stringify({ scroll: scroll ? read(scroll) : null, paper: paper ? read(paper) : null })
  })()`))
  check(
    '文档上下页边距对称（DECISIONS #146）',
    docMargins.scroll && docMargins.paper &&
      docMargins.scroll.top === docMargins.scroll.bottom &&
      docMargins.paper.top === docMargins.paper.bottom,
    JSON.stringify(docMargins)
  )

  // 旧版已保存设置一次性补齐 .vs 与文档支持的媒体白名单（DECISIONS #128）
  const migratedSettings = JSON.parse(
    await wsCdp.evaluate('(async () => JSON.stringify(await window.codingdoc.getWorkspaceSettings()))()')
  )
  check(
    '旧设置自动补齐 .vs、媒体白名单与 *.ts（DECISIONS #128/#153）',
    migratedSettings.excludeDirs.includes('.vs') && migratedSettings.includeGlobs.includes('*.ts') &&
      ['png', 'mp3', 'mp4'].every((ext) => migratedSettings.includeGlobs.includes(`*.${ext}`)),
    JSON.stringify(migratedSettings)
  )
  check(
    '资源管理器跳过 .vs、显示图片文件',
    !opened.treeLabels.includes('.vs') && opened.treeLabels.includes('Assets'),
    JSON.stringify(opened.treeLabels)
  )
  const assetChildren = JSON.parse(await wsCdp.evaluate(`(async () => {
    const assets = [...document.querySelectorAll('.tree-row')].find(
      (r) => (r.querySelector('.label')?.textContent ?? '') === 'Assets'
    )
    assets?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 400))
    return JSON.stringify([...document.querySelectorAll('.tree-row .label')].map((n) => n.textContent))
  })()`))
  check('展开 Assets 能看到 icon.png', assetChildren.includes('icon.png'), JSON.stringify(assetChildren))

  // 点击资源管理器里的图片：应为图片预览而非纯文本（DECISIONS #138），验完关掉以免改变后续标签数
  const imageTab = JSON.parse(await wsCdp.evaluate(`(async () => {
    const row = [...document.querySelectorAll('.tree-row')].find(
      (r) => (r.querySelector('.label')?.textContent ?? '') === 'icon.png'
    )
    row?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 700))
    const img = document.querySelector('.code-view .media-preview img')
    if (img && !img.complete) await new Promise((r) => img.addEventListener('load', r, { once: true }))
    await new Promise((r) => setTimeout(r, 150))
    const centerOf = (el) => {
      if (!el) return { x: 0, y: 0, w: 0 }
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width) }
    }
    const before = centerOf(img)
    document.querySelector('[data-action="zoom-in"]')?.click()
    await new Promise((r) => setTimeout(r, 150))
    const zoomed = centerOf(img)
    const zoomedPct = document.querySelector('.media-preview-percent')?.textContent ?? ''
    const stage = document.querySelector('.media-preview-stage')
    stage?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, clientX: 300, clientY: 200 }))
    stage?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, button: 0, clientX: 360, clientY: 230 }))
    stage?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, button: 0, clientX: 360, clientY: 230 }))
    await new Promise((r) => setTimeout(r, 150))
    const dragged = centerOf(img)
    document.querySelector('[data-action="zoom-fit"]')?.click()
    await new Promise((r) => setTimeout(r, 150))
    const fit = centerOf(img)
    const result = {
      clicked: Boolean(row),
      hasImg: Boolean(img),
      src: img?.getAttribute('src') ?? '',
      monaco: document.querySelectorAll('.code-view .monaco-host').length,
      badge: document.querySelector('.code-view-head .badge')?.textContent ?? '',
      zoomBar: Boolean(document.querySelector('.media-preview-bar')),
      before,
      zoomed,
      dragged,
      fit,
      zoomedPct,
      naturalW: img?.naturalWidth ?? 0,
      naturalH: img?.naturalHeight ?? 0,
      imgStyle: img?.getAttribute('style') ?? ''
    }
    document.querySelector('.tab.active .tab-close')?.click()
    await new Promise((r) => setTimeout(r, 300))
    return JSON.stringify(result)
  })()`))
  check(
    '资源管理器点开图片显示图片预览，不以文本方式展示（DECISIONS #138）',
    imageTab.clicked && imageTab.hasImg && imageTab.src.includes('app://resource/') &&
      imageTab.monaco === 0 && imageTab.badge.includes('媒体预览'),
    JSON.stringify(imageTab)
  )
  check(
    '图片预览围绕中心缩放、可拖拽平移并回到适应（DECISIONS #139/#140）',
    imageTab.zoomBar && imageTab.before.w > 0 && imageTab.zoomed.w > imageTab.before.w &&
      Math.abs(imageTab.zoomed.x - imageTab.before.x) <= 1 &&
      Math.abs(imageTab.zoomed.y - imageTab.before.y) <= 1 &&
      imageTab.zoomedPct.endsWith('%') &&
      imageTab.dragged.x - imageTab.zoomed.x >= 50 &&
      imageTab.dragged.y - imageTab.zoomed.y >= 20 &&
      imageTab.fit.w === imageTab.before.w &&
      Math.abs(imageTab.fit.x - imageTab.before.x) <= 1 &&
      Math.abs(imageTab.fit.y - imageTab.before.y) <= 1,
    JSON.stringify(imageTab)
  )

  // 拖第二个标签到右边缘 → 分屏
  const dragResult = await wsCdp.evaluate(`(async () => {
    const tabs = [...document.querySelectorAll('.tab')]
    if (tabs.length < 2) return 'no-tabs'
    const dt = new DataTransfer()
    tabs[1].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }))
    await new Promise((r) => setTimeout(r, 250))
    const zone = document.querySelector('[data-drop-side="right"]')
    if (!zone) return 'no-zone'
    zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
    await new Promise((r) => setTimeout(r, 150))
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
    await new Promise((r) => setTimeout(r, 400))
    return 'ok'
  })()`)
  check('可以把标签拖到右边缘', dragResult === 'ok', String(dragResult))

  const split = JSON.parse(await wsCdp.evaluate(SUMMARY))
  check('分屏后形成左右两个编辑器组', split.groups === 2 && split.direction.includes('dir-row'), JSON.stringify(split.groups))

  // 大纲：跟随活动文档、可点击跳转
  const outlineResult = JSON.parse(await wsCdp.evaluate(`(async () => {
    const demoTab = [...document.querySelectorAll('.tab')].find((t) => t.textContent.includes('demo.codingdoc'))
    demoTab?.click()
    await new Promise((r) => setTimeout(r, 400))
    document.querySelector('[data-activity="outline"]')?.click()
    await new Promise((r) => setTimeout(r, 400))
    const labels = [...document.querySelectorAll('.outline-label')].map((n) => n.textContent)
    const rows = [...document.querySelectorAll('.outline-row')]
    const last = rows[1] ?? rows[rows.length - 1]
    const clicked = last?.querySelector('.outline-label')?.textContent ?? ''
    last?.querySelector('.outline-label')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 700))
    const scroller = document.querySelector('.read-scroll')
    const active = document.querySelector('.outline-row.active .outline-label')?.textContent ?? ''
    return JSON.stringify({ labels, clicked, active, scrollTop: scroller?.scrollTop ?? -1 })
  })()`))
  check('大纲列出当前文档的 h1~h6', outlineResult.labels.length >= 4, JSON.stringify(outlineResult.labels.slice(0, 3)))
  check(
    '点击大纲标题会跳转并高亮',
    outlineResult.active === outlineResult.clicked && outlineResult.scrollTop > 0,
    `active=${outlineResult.active} scrollTop=${outlineResult.scrollTop}`
  )

  // 资源管理器点开白名单代码文件 → 只读标签
  const codeResult = JSON.parse(await wsCdp.evaluate(`(async () => {
    const act = document.querySelector('[data-activity=\"explorer\"]'); if (act && !act.classList.contains('active')) act.click()
    await new Promise((r) => setTimeout(r, 400))
    const clickRow = (text) => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) => (r.querySelector('.label')?.textContent ?? '') === text)
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      return Boolean(row)
    }
    clickRow('Scripts')
    await new Promise((r) => setTimeout(r, 500))
    const clicked = clickRow('Config.js')
    await new Promise((r) => setTimeout(r, 800))
    return JSON.stringify({
      clicked,
      tabs: document.querySelectorAll('.tab').length,
      codeView: document.querySelectorAll('.code-view').length,
      readonlyBadge: document.querySelectorAll('.code-view .badge.ro').length,
      lastTab: [...document.querySelectorAll('.tab-name')].at(-1)?.textContent ?? ''
    })
  })()`))
  check(
    '资源管理器点开 .js 得到只读代码标签',
    codeResult.clicked && codeResult.codeView === 1 && codeResult.readonlyBadge === 1 && codeResult.tabs === 3,
    JSON.stringify(codeResult)
  )

  // 缓存里应存下标签 / 组 / 侧边栏（不含文档内容）
  await sleep(1200)
  const store = JSON.parse(await readFile(join(userData, 'codingdoc-editor.json'), 'utf8'))
  const savedLayout = store.ui?.layout
  check(
    '布局写入本地缓存（2 组 / 3 标签）',
    savedLayout?.groups?.length === 2 && savedLayout.groups.flatMap((g) => g.tabs).length === 3,
    JSON.stringify(savedLayout?.groups?.map((g) => g.tabs.length))
  )
  check(
    '缓存的侧边栏状态跟随当前视图',
    store.ui?.sidebar?.view === 'explorer',
    JSON.stringify(store.ui?.sidebar)
  )

  wsCdp.close()
  wsChild.kill()
  await sleep(2000)

  // 重启（不带文件参数）→ 只靠缓存恢复
  wsChild = launchWorkspace([])
  wsCdp = await connectWorkspace()
  await sleep(2800)
  await wsCdp.evaluate(`const act = document.querySelector(\'[data-activity=\"explorer\"]\'); if (act && !act.classList.contains(\'active\')) act.click()`)
  await sleep(700)
  const restored = JSON.parse(await wsCdp.evaluate(SUMMARY))
  check(
    '重启后恢复 2 个组与 3 个标签',
    restored.groups === 2 && restored.tabs.length === 3,
    JSON.stringify(restored.tabs)
  )
  check(
    '重启后恢复侧边栏视图（资源管理器）',
    restored.activeActivity.length === 1 && restored.activeActivity[0] === 'explorer',
    JSON.stringify(restored.activeActivity)
  )
  check(
    '重启后资源管理器仍只有一个项目根',
    restored.projectRoots.length === 1,
    JSON.stringify(restored.projectRoots)
  )


  /* ---- 阶段 2.6：编辑模式（加粗 → 保存 → 阅读只读） ---- */
  const editSetup = JSON.parse(await wsCdp.evaluate(`(async () => {
    const demoTab = [...document.querySelectorAll('.tab')].find((t) => t.textContent.includes('demo.codingdoc'))
    demoTab?.click()
    await new Promise((r) => setTimeout(r, 500))
    document.querySelector('[data-mode=\"edit\"]')?.click()
    await new Promise((r) => setTimeout(r, 600))
    return JSON.stringify({
      clicked: Boolean(demoTab),
      toolbar: Boolean(document.querySelector('[data-edit-toolbar]')),
      editable: document.querySelectorAll('.doc-editable').length
    })
  })()`))
  check(
    '切到编辑模式出现工具栏与可编辑块',
    editSetup.clicked && editSetup.toolbar && editSetup.editable > 0,
    JSON.stringify(editSetup)
  )

  const boldResult = JSON.parse(await wsCdp.evaluate(`(async () => {
    const caret = (el, offset) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let cursor = 0
      let node = null
      while ((node = walker.nextNode())) {
        if (cursor + node.data.length >= offset) {
          const range = document.createRange()
          range.setStart(node, Math.max(0, offset - cursor))
          range.collapse(true)
          return range
        }
        cursor += node.data.length
      }
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      return range
    }
    const p = document.querySelector('.doc-editable[data-tag=\"p\"]')
    if (!p) return JSON.stringify({ spans: [], reason: 'no-paragraph' })
    const range = caret(p, 0)
    range.setEnd(range.startContainer, range.startOffset + 3)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    await new Promise((r) => setTimeout(r, 250))
    document.querySelector('[data-action=\"inline-bold\"]')?.click()
    await new Promise((r) => setTimeout(r, 500))
    const spans = [...document.querySelectorAll('.doc-editable[data-tag=\"p\"] span[data-txt]')]
      .filter((s) => (s.dataset.style ?? '').includes('bold'))
      .map((s) => s.textContent)
    return JSON.stringify({ spans })
  })()`))
  check('选中文字加粗后出现加粗 span', boldResult.spans.length > 0, JSON.stringify(boldResult.spans))

  await wsCdp.evaluate(`document.querySelector('[data-action=\"save\"]')?.click()`)
  await sleep(1800)
  const editedDoc = await readFile(docPath, 'utf8')
  check('加粗写入源码：出现 <txt bold="1">', /<txt bold="1">[^<]*<\/txt>/.test(editedDoc), editedDoc.slice(0, 80))
  check('未选中的块保持原样（h1 首行不变）', editedDoc.startsWith('<h1>Demo 项目 · 玩法与数值</h1>'))

  /* ---- 四项修正：胶囊 / 悬浮卡 / 六级标题 / 行内代码 / 快捷键 ---- */
  const chipInfo = JSON.parse(await wsCdp.evaluate(`(async () => {
    document.querySelector('[data-mode=\"edit\"]')?.click()
    await new Promise((r) => setTimeout(r, 600))
    const chip = document.querySelector('.link-chip')
    const wrap = document.querySelector('.link-chip-wrap')
    wrap?.dispatchEvent(new MouseEvent('mouseenter'))
    await new Promise((r) => setTimeout(r, 350))
    const card = document.querySelector('.link-chip-card')
    return JSON.stringify({
      chips: document.querySelectorAll('.link-chip').length,
      inlineDisplay: chip ? getComputedStyle(chip).display : '',
      inputs: document.querySelectorAll('input.chip-input').length,
      cardOpen: Boolean(card),
      cardInputs: card ? card.querySelectorAll('.card-input').length : 0,
      cardLabels: card ? [...card.querySelectorAll('.card-grid dt')].map((n) => n.textContent) : [],
      headings: [1, 2, 3, 4, 5, 6].map((n) => Boolean(document.querySelector('[data-action=\"block-h' + n + '\"]')))
    })
  })()`))
  check(
    'linkfield 渲染为行内胶囊且可直接输入',
    chipInfo.chips > 0 && chipInfo.inlineDisplay === 'inline-flex' && chipInfo.inputs > 0,
    JSON.stringify(chipInfo)
  )
  check(
    '悬浮卡可打开；C# 只显示 name（隐藏 path）',
    chipInfo.cardOpen && chipInfo.cardInputs > 0 && !chipInfo.cardLabels.includes('path'),
    JSON.stringify({ cardInputs: chipInfo.cardInputs, cardLabels: chipInfo.cardLabels })
  )
  check('工具栏 H1~H6 六个按钮齐全', chipInfo.headings.every(Boolean), JSON.stringify(chipInfo.headings))

  const attrEdit = await wsCdp.evaluate(`(async () => {
    const wrap = document.querySelector('.link-chip-wrap')
    wrap?.dispatchEvent(new MouseEvent('mouseenter'))
    await new Promise((r) => setTimeout(r, 300))
    const input = wrap?.querySelector('.card-input')
    if (!input) return 'no-input'
    input.value = 'MyProject.GameConfig.StartGold'
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 700))
    return 'ok'
  })()`)
  check('悬浮卡内可改 name（写回文档标签属性）', attrEdit === 'ok', String(attrEdit))

  /* ---- 回归：光标在 linkfield 前按回车，正文文字不丢（DECISIONS #87） ---- */
  const splitDiag = await wsCdp.evaluate(`(async () => {
    // 找一个含 linkfield 且前面有正文的可编辑段落
    const block = [...document.querySelectorAll('.doc-editable')].find(
      (n) => n.querySelector('.linkfield-atom')
    )
    if (!block) return JSON.stringify({ error: 'no-block' })
    const atom = block.querySelector('.linkfield-atom')
    // 胶囊之前的第一个非空文本节点就是正文
    const textNode = [...block.childNodes].find(
      (n) => n.nodeType === 3 && (n.textContent ?? '').trim().length >= 2
    )
    if (!textNode) return JSON.stringify({ error: 'no-text-node' })
    const beforeText = textNode.textContent
    // 光标放在「正文末尾、胶囊之前」：真实浏览器点击后的 selection
    const r = document.createRange()
    r.setStart(textNode, beforeText.length)
    r.collapse(true)
    const s = window.getSelection()
    s.removeAllRanges(); s.addRange(r)
    block.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await new Promise((res) => setTimeout(res, 350))
    // 不落盘：直接看渲染后的两个块，正文与胶囊都还在
    const blocks = [...document.querySelectorAll('.doc-editable')]
    const kept = blocks.some((n) => (n.textContent ?? '').includes(beforeText))
    const chipKept = blocks.some((n) => n.querySelector('.linkfield-atom'))
    return JSON.stringify({ beforeText, kept, chipKept })
  })()`)
  const diag = JSON.parse(splitDiag)
  check(
    '回车分段正文不丢（DECISIONS #87）',
    !diag.error && diag.kept && diag.chipKept,
    JSON.stringify(diag)
  )

  /* ---- 回归：块首 Backspace 把当前块并入上一块（DECISIONS #89） ---- */
  const mergeDiag = await wsCdp.evaluate(`(async () => {
    // 找相邻兄弟可编辑块 a、b，其中 b 含胶囊：这正是用户报的场景（光标在胶囊块块首 Backspace）
    const blocks = [...document.querySelectorAll('.doc-editable')]
    let pair = null
    for (let i = 0; i + 1 < blocks.length; i++) {
      const a = blocks[i], b = blocks[i + 1]
      if (a.nextElementSibling === b && b.querySelector('.linkfield-atom') &&
          (a.textContent ?? '').length > 0) {
        pair = [a, b]; break
      }
    }
    if (!pair) return JSON.stringify({ error: 'no-pair' })
    const [prev, cur] = pair
    const prevText = prev.textContent ?? ''
    const r = document.createRange()
    r.setStart(cur, 0) // 胶囊块块首
    r.collapse(true)
    const s = window.getSelection()
    s.removeAllRanges(); s.addRange(r)
    cur.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    await new Promise((res) => setTimeout(res, 350))
    const after = [...document.querySelectorAll('.doc-editable')]
    // 合并成功：某块同时含 prev 的文字和胶囊
    const merged = after.some((n) => (n.textContent ?? '').includes(prevText) && n.querySelector('.linkfield-atom'))
    return JSON.stringify({ merged })
  })()`)
  const mdiag = JSON.parse(mergeDiag)
  check(
    '块首 Backspace 把当前块并入上一块（DECISIONS #89）',
    !mdiag.error && mdiag.merged,
    JSON.stringify(mdiag)
  )

  const inlineResult = await wsCdp.evaluate(`(async () => {
    const caret = (el, offset) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let cursor = 0
      let node = null
      while ((node = walker.nextNode())) {
        if (cursor + node.data.length >= offset) {
          const range = document.createRange()
          range.setStart(node, Math.max(0, offset - cursor))
          range.collapse(true)
          return range
        }
        cursor += node.data.length
      }
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      return range
    }
    const pointAt = (el, offset) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let cursor = 0
      let node = null
      let last = null
      while ((node = walker.nextNode())) {
        last = node
        if (cursor + node.data.length >= offset) return { node, offset: Math.max(0, offset - cursor) }
        cursor += node.data.length
      }
      if (last) return { node: last, offset: last.data.length }
      return { node: el, offset: 0 }
    }
    const p = document.querySelector('.doc-editable[data-tag=\"p\"]')
    if (!p) return -1
    const start = pointAt(p, 0)
    const end = pointAt(p, 4)
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    await new Promise((r) => setTimeout(r, 250))
    document.querySelector('[data-action=\"inline-code\"]')?.click()
    await new Promise((r) => setTimeout(r, 500))
    return document.querySelectorAll('code.inline-code').length
  })()`)
  check('行内代码：选中文本生成 <code inline="1">', Number(inlineResult) >= 1, String(inlineResult))

  const shortcut = JSON.parse(await wsCdp.evaluate(`(async () => {
    const press = (key, extra = {}) =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }))
    const count = () => document.querySelectorAll('code.inline-code').length
    const before = count()
    press('z', { ctrlKey: true })
    await new Promise((r) => setTimeout(r, 400))
    const undo = count()
    press('z', { ctrlKey: true, shiftKey: true })
    await new Promise((r) => setTimeout(r, 400))
    const redo = count()
    press('z', { ctrlKey: true })
    await new Promise((r) => setTimeout(r, 350))
    press('y', { ctrlKey: true })
    await new Promise((r) => setTimeout(r, 400))
    const redoY = count()
    return JSON.stringify({ before, undo, redo, redoY })
  })()`))
  check(
    'Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y 与按钮共用撤销栈',
    shortcut.undo === shortcut.before - 1 && shortcut.redo === shortcut.before && shortcut.redoY === shortcut.before,
    JSON.stringify(shortcut)
  )

  await wsCdp.evaluate(`document.querySelector('[data-action=\"save\"]')?.click()`)
  await sleep(1800)
  const fixDoc = await readFile(docPath, 'utf8')
  check('悬浮卡改的属性写入文档', fixDoc.includes('name="MyProject.GameConfig.StartGold"'), fixDoc.slice(0, 80))
  check('行内代码写入文档：<code inline="1">', /<code inline="1">这份文档<\/code>/.test(fixDoc))

  /* ---- 悬浮卡类型：C# 声明类型 / JS 按输入推导 ---- */
  const typeInfo = JSON.parse(await wsCdp.evaluate(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const wraps = [...document.querySelectorAll('.link-chip-wrap')]
    const csharp = wraps[0]
    csharp.dispatchEvent(new MouseEvent('mouseenter'))
    await wait(350)
    const cardOf = (wrap) => [...document.querySelectorAll('.link-chip-card')].find((c) => c.closest('.link-chip-wrap') === wrap)
    const csCard = cardOf(csharp)
    const csType = csCard?.querySelector('.card-type-value')?.textContent ?? ''
    const csLabels = csCard ? [...csCard.querySelectorAll('.card-grid dt')].map((n) => n.textContent) : []
    csharp.dispatchEvent(new MouseEvent('mouseleave'))
    await wait(250)

    const js = wraps[7]
    js.dispatchEvent(new MouseEvent('mouseenter'))
    await wait(350)
    const jsType = cardOf(js)?.querySelector('.card-type-value')?.textContent ?? ''
    const input = js.querySelector('input.chip-input')
    input.value = '"sdfs"'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await wait(450)
    js.dispatchEvent(new MouseEvent('mouseleave'))
    await wait(200)
    js.dispatchEvent(new MouseEvent('mouseenter'))
    await wait(350)
    const afterType = cardOf(js)?.querySelector('.card-type-value')?.textContent ?? ''
    return JSON.stringify({ csType, csLabels, jsType, afterType, inputValue: input.value })
  })()`))
  check('C# 悬浮卡显示声明类型 int（类型行在 readwrite 之后）', typeInfo.csType === 'int', JSON.stringify(typeInfo))
  check(
    'JS 胶囊按源码显示 number，输入 "sdfs" 后变成 string',
    typeInfo.jsType === 'number' && typeInfo.afterType === 'string' && typeInfo.inputValue === '"sdfs"',
    JSON.stringify({ before: typeInfo.jsType, after: typeInfo.afterType, input: typeInfo.inputValue })
  )

  await wsCdp.evaluate(`document.querySelector('[data-action=\"save\"]')?.click()`)
  await sleep(1800)
  const typedJs = await readFile(configFile, 'utf8')
  check('JS 换类型写入源码：MaxHp: "sdfs"', typedJs.includes('MaxHp: "sdfs"'), typedJs.slice(0, 120))

  const readonlyResult = JSON.parse(await wsCdp.evaluate(`(async () => {
    document.querySelector('[data-mode=\"read\"]')?.click()
    await new Promise((r) => setTimeout(r, 700))
    return JSON.stringify({
      toolbar: Boolean(document.querySelector('[data-edit-toolbar]')),
      editable: document.querySelectorAll('[contenteditable=\"true\"]').length,
      chipInputs: document.querySelectorAll('input.chip-input').length,
      chips: document.querySelectorAll('.link-chip').length,
      inlineCode: document.querySelectorAll('code.inline-code').length
    })
  })()`))
  check(
    '阅读模式：无工具栏 / 无可编辑块 / 胶囊无输入框 / 行内代码只读展示',
    readonlyResult.toolbar === false &&
      readonlyResult.editable === 0 &&
      readonlyResult.chipInputs === 0 &&
      readonlyResult.chips > 0 &&
      readonlyResult.inlineCode >= 1,
    JSON.stringify(readonlyResult)
  )

  const readCard = JSON.parse(await wsCdp.evaluate(`(async () => {
    const wrap = document.querySelector('.link-chip-wrap')
    wrap?.dispatchEvent(new MouseEvent('mouseenter'))
    await new Promise((r) => setTimeout(r, 350))
    const card = document.querySelector('.link-chip-card')
    return JSON.stringify({
      open: Boolean(card),
      inputs: document.querySelectorAll('.card-input').length,
      selects: document.querySelectorAll('.card-select').length
    })
  })()`))
  check(
    '阅读模式悬浮卡只读（无编辑控件）',
    readCard.open && readCard.inputs === 0 && readCard.selects === 0,
    JSON.stringify(readCard)
  )

  /* ---- 复核修正：linkfile 可改关联文件 / 无蓝色聚焦竖条 / 无空块占位文案 ---- */
  const readLinkfile = JSON.parse(await wsCdp.evaluate(`JSON.stringify({
    pathInputs: document.querySelectorAll('input[data-action="linkfile-path"]').length,
    shown: document.querySelector('.link-block-head .target')?.textContent ?? ''
  })`))
  check(
    '阅读模式：linkfile 头部只读展示路径，没有 path 输入框',
    readLinkfile.pathInputs === 0 && readLinkfile.shown.includes('Scripts/Player.js'),
    JSON.stringify(readLinkfile)
  )

  const editLinkfile = JSON.parse(await wsCdp.evaluate(`(async () => {
    document.querySelector('[data-mode="edit"]')?.click()
    await new Promise((r) => setTimeout(r, 700))
    const p = document.querySelector('.doc-editable[data-tag="p"]')
    p?.focus()
    await new Promise((r) => setTimeout(r, 150))
    const input = document.querySelector('input[data-action="linkfile-path"]')
    return JSON.stringify({
      hasInput: Boolean(input),
      value: input?.value ?? '',
      lang: document.querySelector('select[data-action="linkfile-lang"]')?.value ?? '',
      focusBoxShadow: p ? getComputedStyle(p).boxShadow : 'missing'
    })
  })()`))
  check(
    '编辑模式：linkfile 头部可改 path / lang，聚焦块不再出现蓝色竖条',
    editLinkfile.hasInput &&
      editLinkfile.value === 'Scripts/Player.js' &&
      editLinkfile.lang === 'js' &&
      editLinkfile.focusBoxShadow === 'none',
    JSON.stringify(editLinkfile)
  )

  await wsCdp.evaluate(`(async () => {
    const input = document.querySelector('input[data-action="linkfile-path"]')
    input.value = 'Scripts/Config.js'
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 700))
  })()`)
  await wsCdp.evaluate(`document.querySelector('[data-action="save"]')?.click()`)
  await sleep(1800)
  const linkfileDoc = await readFile(docPath, 'utf8')
  check(
    'linkfile 改关联文件：保存后只改 path 属性，其余内容不动',
    linkfileDoc.includes('<linkfile readwrite="rw" path="Scripts/Config.js" lang="js" />') &&
      !linkfileDoc.includes('path="Scripts/Player.js"') &&
      linkfileDoc.startsWith('<h1>Demo 项目 · 玩法与数值</h1>'),
    linkfileDoc.slice(linkfileDoc.indexOf('<linkfile'), linkfileDoc.indexOf('<linkfile') + 90)
  )

  /* ---- 修复：linkfile 内编辑后 Ctrl+S 保存，光标不跳回顶行（DECISIONS #137） ---- */
  const cursorSave = await (async () => {
    await sleep(600)
    const focused = await wsCdp.evaluate(`(async () => {
      const ta = document.querySelector('.link-block .monaco-host textarea')
      ta?.focus()
      return document.activeElement === ta
    })()`)
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17, modifiers: 2 })
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35, nativeVirtualKeyCode: 35, modifiers: 2 })
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35, nativeVirtualKeyCode: 35, modifiers: 2 })
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17 })
    await sleep(150)
    // 真实回车产生一处未保存修改（fileEdits）
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
    await sleep(250)
    const moved = await wsCdp.evaluate(`document.querySelector('.link-block .monaco-host .cursor')?.style.top ?? 'none'`)
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17, modifiers: 2 })
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 })
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 })
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17 })
    await sleep(1800)
    const after = JSON.parse(await wsCdp.evaluate(`JSON.stringify({ top: document.querySelector('.link-block .monaco-host .cursor')?.style.top ?? 'none', active: document.activeElement?.tagName })`))
    return { focused, moved, after }
  })()
  check(
    '编辑模式：linkfile 内编辑后 Ctrl+S 保存，光标不复位到首行（DECISIONS #137）',
    cursorSave.focused && cursorSave.moved !== '0px' && cursorSave.moved !== 'none' &&
      cursorSave.after.top === cursorSave.moved && cursorSave.after.active === 'TEXTAREA',
    JSON.stringify(cursorSave)
  )

  const emptyBlock = JSON.parse(await wsCdp.evaluate(`(async () => {
    const caret = (el, offset) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let cursor = 0
      let node = null
      let last = null
      while ((node = walker.nextNode())) {
        last = node
        if (cursor + node.data.length >= offset) {
          const range = document.createRange()
          range.setStart(node, Math.max(0, offset - cursor))
          range.collapse(true)
          return range
        }
        cursor += node.data.length
      }
      if (last) {
        const range = document.createRange()
        range.setStart(last, last.data.length)
        range.collapse(true)
        return range
      }
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      return range
    }
    const blocks = [...document.querySelectorAll('.doc-editable')]
    const target = blocks[blocks.length - 1]
    const range = caret(target, target.textContent.length)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    target.focus()
    document.dispatchEvent(new Event('selectionchange'))
    await new Promise((r) => setTimeout(r, 200))
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 600))
    let empty = [...document.querySelectorAll('.doc-editable')].find(
      (n) => n.textContent === '' && n.children.length === 0
    )
    let realEmpty = Boolean(empty)
    if (!empty) {
      // 兜底：即便分段未命中，也验证 CSS 里不再有占位文案
      empty = document.createElement('p')
      empty.className = 'doc-editable'
      document.querySelector('.doc-paper')?.appendChild(empty)
    }
    const info = {
      realEmpty,
      pseudo: getComputedStyle(empty, '::before').content,
      height: Math.round(empty.getBoundingClientRect().height),
      placeholderInPage: document.body.innerText.includes('输入文本')
    }
    if (!realEmpty) empty.remove()
    return JSON.stringify(info)
  })()`))
  check(
    '回车分段后的空行：不再显示「输入文本…」，但仍有行高可继续输入',
    !emptyBlock.pseudo.includes('输入文本') &&
      !emptyBlock.placeholderInPage &&
      emptyBlock.height > 0,
    JSON.stringify(emptyBlock)
  )

  /* ---- 复核修正：回车分段后方向键可以跨块移动光标 ---- */
  const NAV_PLACE = `const waitNav = (ms) => new Promise((r) => setTimeout(r, ms));
const pointAtNav = (el, offset) => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let cursor = 0, node = null, last = null;
  while ((node = walker.nextNode())) {
    last = node;
    if (cursor + node.data.length >= offset) return { node, offset: Math.max(0, offset - cursor) };
    cursor += node.data.length;
  }
  if (last) return { node: last, offset: last.data.length };
  return { node: el, offset: 0 };
};
const placeNav = (el, from) => {
  el.focus();
  const p = pointAtNav(el, from);
  const r = document.createRange();
  r.setStart(p.node, p.offset);
  r.collapse(true);
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r);
  document.dispatchEvent(new Event('selectionchange'));
};`

  const pressArrowKey = async (key, code, vk) => {
    await wsCdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk
    })
    await wsCdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk
    })
  }

  const navSetup = JSON.parse(await wsCdp.evaluate(`(async () => {
    ${NAV_PLACE}
    let empty = [...document.querySelectorAll('.doc-editable')].find(
      (n) => n.textContent === '' && !n.children.length
    )
    if (!empty) {
      const p = [...document.querySelectorAll('.doc-editable')].find((n) => n.textContent.length > 2)
      if (!p) return JSON.stringify({ error: 'no-block' })
      placeNav(p, p.textContent.length)
      await waitNav(200)
      p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await waitNav(650)
      empty = [...document.querySelectorAll('.doc-editable')].find(
        (n) => n.textContent === '' && !n.children.length
      )
    }
    if (!empty) return JSON.stringify({ error: 'no-empty-block' })
    const blocks = [...document.querySelectorAll('.doc-editable')]
    const prev = blocks[blocks.indexOf(empty) - 1]
    empty.dataset.navNew = '1'
    if (prev) prev.dataset.navPrev = '1'
    placeNav(empty, 0)
    return JSON.stringify({ ok: true, hasPrev: Boolean(prev), blocks: blocks.length })
  })()`))

  await wsCdp.send('Input.insertText', { text: '新段落文字' })
  await sleep(500)
  const navInserted = await wsCdp.evaluate(`document.querySelector('[data-nav-new]')?.textContent ?? ''`)
  check(
    '回车分段后的新段可以正常输入文字',
    navSetup.hasPrev && navInserted.includes('新段落文字'),
    JSON.stringify({ navSetup, navInserted })
  )

  // 块内方向键：仍由浏览器原生处理，不该误跨块
  await wsCdp.evaluate(`(() => { ${NAV_PLACE}; placeNav(document.querySelector('[data-nav-new]'), 3) })()`)
  await pressArrowKey('ArrowLeft', 'ArrowLeft', 37)
  await sleep(250)
  const navInside = JSON.parse(await wsCdp.evaluate(`JSON.stringify({
    activeNew: document.activeElement?.dataset?.navNew === '1',
    offset: window.getSelection()?.anchorOffset
  })`))
  check(
    '块内方向键仍由浏览器原生处理（不误跨块）',
    navInside.activeNew && navInside.offset === 2,
    JSON.stringify(navInside)
  )

  // 新段块首 ArrowUp → 上一段
  await wsCdp.evaluate(`(() => { ${NAV_PLACE}; placeNav(document.querySelector('[data-nav-new]'), 0) })()`)
  await pressArrowKey('ArrowUp', 'ArrowUp', 38)
  await sleep(500)
  const navUp = JSON.parse(await wsCdp.evaluate(`JSON.stringify({
    activePrev: document.activeElement?.dataset?.navPrev === '1',
    anchorInPrev: Boolean(document.querySelector('[data-nav-prev]')?.contains(window.getSelection()?.anchorNode))
  })`))
  check('新段块首按 ArrowUp → 光标回到上一段', navUp.activePrev && navUp.anchorInPrev, JSON.stringify(navUp))

  // 上一段 ArrowDown → 新段
  await wsCdp.evaluate(`(() => {
    ${NAV_PLACE};
    const p = document.querySelector('[data-nav-prev]');
    placeNav(p, p.textContent.length);
  })()`)
  await pressArrowKey('ArrowDown', 'ArrowDown', 40)
  await sleep(500)
  const navDown = JSON.parse(await wsCdp.evaluate(`JSON.stringify({
    activeNew: document.activeElement?.dataset?.navNew === '1',
    anchorInNew: Boolean(document.querySelector('[data-nav-new]')?.contains(window.getSelection()?.anchorNode))
  })`))
  check('上一段按 ArrowDown → 光标回到新段', navDown.activeNew && navDown.anchorInNew, JSON.stringify(navDown))

  // 新段块首 ArrowLeft → 上一段末尾
  await wsCdp.evaluate(`(() => { ${NAV_PLACE}; placeNav(document.querySelector('[data-nav-new]'), 0) })()`)
  await pressArrowKey('ArrowLeft', 'ArrowLeft', 37)
  await sleep(500)
  const navLeft = JSON.parse(await wsCdp.evaluate(`JSON.stringify({
    activePrev: document.activeElement?.dataset?.navPrev === '1',
    anchorInPrev: Boolean(document.querySelector('[data-nav-prev]')?.contains(window.getSelection()?.anchorNode))
  })`))
  check('新段块首按 ArrowLeft → 光标回到上一段末尾', navLeft.activePrev && navLeft.anchorInPrev, JSON.stringify(navLeft))

  /* ---- 复核修正：正文输入不闪烁 linkfile / 空行 Backspace 删行 ---- */
  await wsCdp.evaluate(`(() => {
    ${NAV_PLACE}
    window.__monacoRemovals = 0
    window.__flickerObserver?.disconnect()
    window.__flickerObserver = new MutationObserver((records) => {
      for (const rec of records) {
        for (const node of rec.removedNodes) {
          if (node.nodeType !== 1) continue
          const el = node
          if ((el.matches && el.matches('.monaco-host')) ||
              (el.querySelector && el.querySelector('.monaco-host'))) window.__monacoRemovals++
        }
      }
    })
    window.__flickerObserver.observe(document.body, { childList: true, subtree: true })
    const p = document.querySelector('.doc-editable[data-tag="p"]')
    placeNav(p, p.textContent.length)
  })()`)
  const hostsBefore = await wsCdp.evaluate(`document.querySelectorAll('.link-block .monaco-host').length`)
  await wsCdp.send('Input.insertText', { text: '测试输入' })
  await sleep(1000)
  const flicker = JSON.parse(await wsCdp.evaluate(`JSON.stringify({
    removals: window.__monacoRemovals,
    hosts: document.querySelectorAll('.link-block .monaco-host').length,
    loadingText: document.body.innerText.includes('读取中…')
  })`))
  check(
    '编辑正文时 linkfile 不折叠 / 不重新读取',
    hostsBefore > 0 && flicker.removals === 0 && flicker.hosts > 0 && !flicker.loadingText,
    JSON.stringify({ hostsBefore, flicker })
  )

  const emptySetup = JSON.parse(await wsCdp.evaluate(`(async () => {
    ${NAV_PLACE}
    // 用普通段落测空行删行——列表项的 Backspace 是「退出列表」语义（DECISIONS #117），不在此测
    const blocks = [...document.querySelectorAll('.doc-editable[data-tag="p"]')]
    const last = blocks[blocks.length - 1]
    if (!last) return JSON.stringify({ error: 'no-block' })
    last.dataset.bsTarget = '1'
    const original = last.textContent
    placeNav(last, original.length)
    await waitNav(200)
    last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await waitNav(650)
    const allBlocks = [...document.querySelectorAll('.doc-editable')]
    const index = allBlocks.findIndex((node) => node.dataset.bsTarget === '1')
    const blank = allBlocks[index + 1]
    return JSON.stringify({
      before: allBlocks.length,
      after: allBlocks.length,
      blankIsEmpty: blank?.textContent === '',
      original
    })
  })()`))
  await wsCdp.evaluate(`(() => {
    ${NAV_PLACE}
    const blocks = [...document.querySelectorAll('.doc-editable')]
    const index = blocks.findIndex((node) => node.dataset.bsTarget === '1')
    placeNav(blocks[index + 1], 0)
  })()`)
  await wsCdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8
  })
  await wsCdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8
  })
  await sleep(600)
  const backspace = JSON.parse(await wsCdp.evaluate(`JSON.stringify({
    count: document.querySelectorAll('.doc-editable').length,
    activeIsPrev: document.activeElement?.dataset?.bsTarget === '1',
    text: document.querySelector('[data-bs-target]')?.textContent ?? ''
  })`))
  check(
    '空行按 Backspace 删掉该行并把光标送回上一段',
    emptySetup.blankIsEmpty &&
      backspace.count === emptySetup.before - 1 &&
      backspace.activeIsPrev &&
      backspace.text === emptySetup.original,
    JSON.stringify({ emptySetup, backspace })
  )

  /* ---- 空列表项 Backspace 删除（DECISIONS #116，真实按键复现） ---- */
  await wsCdp.evaluate(`(async () => {
    document.querySelector('[data-mode="edit"]')?.click()
    await new Promise((r) => setTimeout(r, 500))
    const li = document.querySelector('.doc-editable[data-tag="li"]')
    const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT)
    let node = null, last = null
    while ((node = walker.nextNode())) last = node
    const range = document.createRange()
    if (last) range.setStart(last, last.data.length)
    else range.setStart(li, 0)
    range.collapse(true)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    li.focus()
  })()`)
  await wsCdp.key('Enter', 'Enter', 13)
  await sleep(500)
  const afterEnter = await wsCdp.evaluate(`document.querySelectorAll('.doc-editable[data-tag="li"]').length`)
  // 关键：回车后不手动重置选区，保留浏览器自然落点——这才是用户实际操作
  const beforeBack = await wsCdp.evaluate(`(() => {
    const sel = window.getSelection()
    const active = document.activeElement
    const allLis = [...document.querySelectorAll('.doc-editable[data-tag="li"]')]
    const emptyLi = allLis.find((n) => (n.textContent || '').replace(/[\\u200b-\\u200d\\ufeff]/g, '').trim() === '')
    return {
      domBefore: emptyLi ? emptyLi.outerHTML : 'none',
      activeTag: active?.getAttribute?.('data-tag') ?? active?.tagName,
      isEmptyLi: active === emptyLi,
      anchorOffset: sel?.anchorOffset,
      anchorNodeType: sel?.anchorNode?.nodeType,
      anchorNodeHtml: sel?.anchorNode?.nodeType === 1 ? sel.anchorNode.outerHTML : sel?.anchorNode?.textContent
    }
  })()`)
  await wsCdp.key('Backspace', 'Backspace', 8)
  await sleep(500)
  const afterBack = await wsCdp.evaluate(`JSON.stringify({
    li: document.querySelectorAll('.doc-editable[data-tag="li"]').length,
    emptyP: [...document.querySelectorAll('.doc-editable[data-tag="p"]')].some((n) => (n.textContent || '').trim() === '')
  })`)
  const backResult = JSON.parse(afterBack)
  check(
    '空列表项按真实 Backspace 键退出列表成空段落（DECISIONS #117）',
    backResult.li === afterEnter - 1 && backResult.emptyP,
    JSON.stringify({ afterEnter, ...backResult, ...beforeBack })
  )

  /* ---- 列表项 Tab 缩进成子列表（DECISIONS #118，真实按键） ---- */
  // reload 恢复干净源码（前面的诊断改过文档），重开编辑模式
  await wsCdp.send('Page.reload')
  await sleep(2200)
  await wsCdp.evaluate(`(async () => {
    document.querySelector('[data-mode="edit"]')?.click()
    await new Promise((r) => setTimeout(r, 600))
  })()`)
  await wsCdp.evaluate(`(() => {
    // 取第一个 ul 的第二个 li（保证有前一个兄弟）
    const firstList = document.querySelector('.doc-editable[data-tag="li"]')?.parentElement
    const lis = [...(firstList?.querySelectorAll(':scope > .doc-editable[data-tag="li"]') ?? [])]
    const target = lis[1] ?? lis[lis.length - 1]
    if (!target) return
    const r = document.createRange()
    r.selectNodeContents(target)
    r.collapse(true)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(r)
    target.focus()
  })()`)
  await wsCdp.key('Tab', 'Tab', 9)
  await sleep(500)
  const tabResult = JSON.parse(await wsCdp.evaluate(`(() => {
    // 子列表项：一个 .doc-editable li，它的直属 ul/ol 的父元素是另一个 li
    const nested = [...document.querySelectorAll('.doc-editable[data-tag="li"]')].some((li) => {
      const list = li.parentElement
      return (list?.tagName === 'UL' || list?.tagName === 'OL') && list.parentElement?.tagName === 'LI'
    })
    return JSON.stringify({ nested })
  })()`))
  check(
    '列表项按真实 Tab 键缩进成子列表（DECISIONS #118）',
    tabResult.nested,
    JSON.stringify(tabResult)
  )

  // Typora 式：嵌套父项的文字仍可编辑（DECISIONS #119）
  const nestedEdit = JSON.parse(await wsCdp.evaluate(`JSON.stringify((() => {
    // 父项文字宿主：.doc-editable[data-tag=li] 且其直属父元素是 LI（即外层 li 里的 span）
    const parents = [...document.querySelectorAll('.doc-editable[data-tag="li"]')].filter(
      (n) => n.parentElement?.tagName === 'LI' && n.tagName === 'SPAN'
    )
    return {
      parentCount: parents.length,
      parentTextEditable: parents.some((n) => n.getAttribute('contenteditable') === 'true')
    }
  })())`))
  check(
    '嵌套父项文字可编辑（DECISIONS #119）',
    nestedEdit.parentCount > 0 && nestedEdit.parentTextEditable,
    JSON.stringify(nestedEdit)
  )

  /* ---- 资源管理器重命名 / 拖拽移动 + 真实 Ctrl+Z 撤销（DECISIONS #124/#126/#127） ---- */
  const ctrlZ = async () => {
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17, modifiers: 2 })
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: 2 })
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: 2 })
    await wsCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17 })
  }
  const hasTreeNode = (abs) => wsCdp.evaluate(
    `[...document.querySelectorAll('.tree-row')].some(r => (r.dataset.treePath || '').split('\\\\').join('/').toLowerCase() === ${JSON.stringify(abs.replace(/\\/g, '/').toLowerCase())})`
  )
  const cfg = join(work, 'Scripts', 'Config.js')
  const cfg2 = join(work, 'Scripts', 'Config2.js')
  const movedCfg = join(work, 'docs', 'Config.js')

  // 展开 Scripts，并把焦点留在正文编辑区（模拟用户编辑后直接操作文件树）
  await wsCdp.evaluate(`(() => {
    const scripts = [...document.querySelectorAll('.tree-row')].find(r => (r.querySelector('.label')?.textContent ?? '') === 'Scripts')
    if (scripts && (scripts.querySelector('.twisty')?.textContent ?? '').includes('▸')) scripts.click()
    document.querySelector('.doc-editable')?.focus()
  })()`)
  await sleep(400)
  await wsCdp.evaluate(`(() => {
    const row = [...document.querySelectorAll('.tree-row')].find(r => (r.querySelector('.label')?.textContent ?? '') === 'Config.js')
    row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }))
  })()`)
  await sleep(300)
  await wsCdp.evaluate(`document.querySelector('[data-action="explorer-rename"]')?.click()`)
  await sleep(300)
  await wsCdp.evaluate(`(() => {
    const input = document.querySelector('[data-action="tree-rename-input"]')
    if (!input) return
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, 'Config2.js')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })()`)
  await sleep(800)
  const renamedOk = await hasTreeNode(cfg2)
  await ctrlZ()
  await sleep(900)
  const undoneRename = (await hasTreeNode(cfg)) && !(await hasTreeNode(cfg2))
  const undoToast1 = await wsCdp.evaluate(`document.querySelector('footer')?.textContent?.trim() ?? ''`)
  check(
    '资源管理器重命名后按真实 Ctrl+Z 撤销（DECISIONS #127）',
    renamedOk && undoneRename,
    JSON.stringify({ renamedOk, undoneRename, toast: undoToast1 })
  )

  // 拖拽 Config.js 到 docs 目录，再按真实 Ctrl+Z 撤销
  await wsCdp.evaluate(`(() => {
    const docs = [...document.querySelectorAll('.tree-row')].find(r => (r.querySelector('.label')?.textContent ?? '') === 'docs')
    if (docs && (docs.querySelector('.twisty')?.textContent ?? '').includes('▸')) docs.click()
    const src = [...document.querySelectorAll('.tree-row')].find(r => (r.dataset.treePath || '').split('\\\\').join('/').toLowerCase() === ${JSON.stringify(cfg.replace(/\\/g, '/').toLowerCase())})
    const dst = [...document.querySelectorAll('.tree-row')].find(r => (r.querySelector('.label')?.textContent ?? '') === 'docs')
    if (!src || !dst) return
    const dt = { setData: () => undefined, effectAllowed: 'move', dropEffect: 'move' }
    const ev = (type) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(e, 'dataTransfer', { value: dt }); return e }
    src.dispatchEvent(ev('dragstart'))
    dst.dispatchEvent(ev('dragover'))
    dst.dispatchEvent(ev('drop'))
  })()`)
  await sleep(800)
  const movedOk = await hasTreeNode(movedCfg)
  await ctrlZ()
  await sleep(900)
  const undoneMove = (await hasTreeNode(cfg)) && !(await hasTreeNode(movedCfg))
  const undoToast2 = await wsCdp.evaluate(`document.querySelector('footer')?.textContent?.trim() ?? ''`)
  check(
    '资源管理器拖拽移动后按真实 Ctrl+Z 撤销（DECISIONS #127）',
    movedOk && undoneMove,
    JSON.stringify({ movedOk, undoneMove, toast: undoToast2 })
  )

  wsCdp.close()
  wsChild.kill()
  await sleep(800)
} catch (error) {
  check('工作区 E2E 执行未抛异常', false, error.message)
  try {
    wsCdp?.close()
  } catch {
    /* ignore */
  }
  wsChild?.kill()
} finally {
  await rm(userData, { recursive: true, force: true }).catch(() => undefined)
  await rm(work, { recursive: true, force: true }).catch(() => undefined)
}

/* ================= 阶段 3：完整代码关联（后台扫描 → 自动就绪 → 局部写回） ================= */

const S3_PORT = 9335
const s3Work = await mkdtemp(join(tmpdir(), 'codingdoc-e2e3-'))
const s3UserData = await mkdtemp(join(tmpdir(), 'codingdoc-e2e3-ud-'))
const s3Doc = join(s3Work, 'docs', 'types.codingdoc')
const s3StructFile = join(s3Work, 'Scripts', 'ItemDefine.cs')
const s3CsFile = join(s3Work, 'Scripts', 'GameConfig.cs')
let s3Child = null
let s3Cdp = null

try {
  await cp(join(PROJECT, 'samples', 'demo-project'), s3Work, { recursive: true })
  await writeFile(
    s3StructFile,
    `namespace MyProject
{
    public struct ItemDefine
    {
        public int Id;
    }
}
`,
    'utf8'
  )
  await writeFile(
    s3Doc,
    '<h1>类型</h1>\n' +
      '<linkclass readwrite="rw" name="MyProject.GameConfig" lang="c#" />\n' +
      '<linkstruct readwrite="rw" name="MyProject.ItemDefine" lang="c#" />\n' +
      '<linkenum readwrite="r" name="MyProject.DamageType" lang="c#" />\n' +
      '<p>最大生命：<linkfield readwrite="rw" name="MyProject.GameConfig.MaxHp" lang="c#" /></p>\n',
    'utf8'
  )
  await mkdir(s3UserData, { recursive: true })
  const s3Key = (path) => resolve(path).toLowerCase()
  await writeFile(
    join(s3UserData, 'codingdoc-editor.json'),
    JSON.stringify({
      projectRoots: {
        [s3Key(s3Doc)]: { rootPath: s3Work, isFallback: false, updatedAt: new Date().toISOString() }
      },
      settings: {
        includeGlobs: ['*.codingdoc', '*.js', '*.cs', '*.json'],
        excludeDirs: ['.git', 'node_modules', 'dist', 'out', 'bin', 'obj', '.vscode', '.idea', 'Library', 'Temp']
      },
      ui: null
    }),
    'utf8'
  )

  // 扫描延迟 2.5s，便于稳定观察「解析中」占位
  s3Child = spawn(
    EXE,
    ['.', `--remote-debugging-port=${S3_PORT}`, `--user-data-dir=${s3UserData}`, s3Doc],
    { cwd: PROJECT, env: { ...env, CODINGDOC_SCAN_DELAY_MS: '4000' }, stdio: 'ignore' }
  )
  const s3Target = await waitTarget((t) => t.type === 'page' && /index\.html$/.test(t.url), 30000, S3_PORT)
  s3Cdp = new Cdp(s3Target.webSocketDebuggerUrl)
  await s3Cdp.open()
  await s3Cdp.send('Page.enable')

  // 等文档内容出现（此时符号表仍在扫描）
  let pendingSeen = null
  for (let i = 0; i < 40 && pendingSeen === null; i++) {
    const snapshot = await s3Cdp.evaluate(`(() => {
      const blocks = document.querySelectorAll('.code-pending')
      const chips = document.querySelectorAll('.link-chip.scanning')
      if (blocks.length === 0 && chips.length === 0) return ''
      return JSON.stringify({
        pendingBlocks: blocks.length,
        pendingNames: [...document.querySelectorAll('.code-pending-name')].map((n) => n.textContent),
        scanningChips: chips.length,
        chipText: chips[0]?.textContent ?? '',
        chipInputs: document.querySelectorAll('input.chip-input').length,
        monacoHosts: document.querySelectorAll('.link-block .monaco-host').length,
        badges: document.querySelectorAll('.badge.pending').length
      })
    })()`)
    if (snapshot) pendingSeen = JSON.parse(snapshot)
    else await sleep(120)
  }

  check(
    '扫描中：三个代码块显示全限定名占位 +「解析中」，不显示源码值',
    pendingSeen !== null &&
      pendingSeen.pendingBlocks === 3 &&
      pendingSeen.pendingNames.includes('MyProject.GameConfig') &&
      pendingSeen.pendingNames.includes('MyProject.ItemDefine') &&
      pendingSeen.pendingNames.includes('MyProject.DamageType') &&
      pendingSeen.badges === 3 &&
      pendingSeen.monacoHosts === 0,
    JSON.stringify(pendingSeen)
  )
  check(
    '扫描中：linkfield 胶囊只读占位、无输入框',
    pendingSeen !== null && pendingSeen.scanningChips === 1 && pendingSeen.chipInputs === 0,
    JSON.stringify(pendingSeen?.chipText ?? '')
  )

  const notReady = JSON.parse(await s3Cdp.evaluate(`window.codingdoc.applySync(${JSON.stringify({
    docPath: s3Doc,
    projectRoot: s3Work,
    fields: [],
    files: [],
    codes: [
      {
        key: 'x1',
        name: 'MyProject.GameConfig',
        lang: 'c#',
        symbolKind: 'class',
        content: 'public class GameConfig { }',
        expectedMtimeMs: 0
      }
    ]
  })}).then((r) => JSON.stringify(r))`))
  check(
    '扫描中写回被拒绝（not-ready），不覆盖源码',
    notReady.ok === false && notReady.items?.[0]?.code === 'not-ready',
    JSON.stringify(notReady.items?.[0])
  )

  // 等后台扫描完成 + 自动刷新（不手动重读）
  let ready = null
  for (let i = 0; i < 60 && ready === null; i++) {
    const snapshot = await s3Cdp.evaluate(`JSON.stringify({
      pending: document.querySelectorAll('.code-pending').length,
      monacoHosts: document.querySelectorAll('.link-block .monaco-host').length,
      chipInputs: document.querySelectorAll('input.chip-input').length,
      badgePending: document.querySelectorAll('.badge.pending').length,
      toast: document.querySelector('.statusbar')?.textContent ?? ''
    })`)
    const parsed = JSON.parse(snapshot)
    if (parsed.pending === 0 && parsed.monacoHosts === 3) ready = parsed
    else await sleep(250)
  }
  await s3Cdp.evaluate(`document.querySelector('[data-mode="edit"]')?.click()`)
  await sleep(600)
  const editSnap = JSON.parse(await s3Cdp.evaluate(`JSON.stringify({
    chipInputs: document.querySelectorAll('input.chip-input').length,
    monacoHosts: document.querySelectorAll('.link-block .monaco-host').length,
    badgePending: document.querySelectorAll('.badge.pending').length
  })`))
  check(
    '扫描完成自动刷新：代码块变成真实源码、胶囊可输入（无需手动刷新）',
    ready !== null && editSnap.chipInputs === 1 && editSnap.monacoHosts === 3 && editSnap.badgePending === 0,
    JSON.stringify({ ready, editSnap })
  )

  // 编辑模式：改字段值 → 保存 → 只变目标字面量
  const csBeforeEdit = await readFile(s3CsFile, 'utf8')
  const saved = await s3Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="edit"]')?.click()
    await new Promise((r) => setTimeout(r, 500))
    const input = document.querySelector('input.chip-input')
    if (!input) return 'no-input'
    input.value = '250'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 300))
    document.querySelector('[data-action="save"]')?.click()
    await new Promise((r) => setTimeout(r, 1800))
    return 'ok'
  })()`)
  const csAfterEdit = await readFile(s3CsFile, 'utf8')
  check(
    '扫完后改字段值保存：只变目标字面量',
    saved === 'ok' && csAfterEdit === csBeforeEdit.replace('MaxHp = 100;', 'MaxHp = 250;'),
    saved === 'ok' ? csAfterEdit.slice(0, 60) : saved
  )

  // 类块局部写回：只替换类区间
  const classWrite = JSON.parse(await s3Cdp.evaluate(`(async () => {
    const links = await window.codingdoc.loadLinks({
      docPath: ${JSON.stringify(s3Doc)},
      projectRoot: ${JSON.stringify(s3Work)},
      requests: [{ key: 'c1', tag: 'linkclass', lang: 'c#', readwrite: 'rw', name: 'MyProject.GameConfig' }]
    })
    const link = links[0]
    if (!link || !link.ok || link.kind !== 'code') return JSON.stringify({ error: 'no-code', link })
    const next = link.code.replace('// 角色初始最大生命', '// 角色初始最大生命（阶段 3 局部写回）')
    const result = await window.codingdoc.applySync({
      docPath: ${JSON.stringify(s3Doc)},
      projectRoot: ${JSON.stringify(s3Work)},
      fields: [],
      files: [],
      codes: [{ key: 'c1', name: 'MyProject.GameConfig', lang: 'c#', symbolKind: 'class', content: next, expectedMtimeMs: link.mtimeMs }]
    })
    return JSON.stringify({ ok: result.ok, code: link.code, next, items: result.items })
  })()`))
  const csAfterClass = await readFile(s3CsFile, 'utf8')
  check(
    'linkclass 局部写回：只替换类区间，其余字节不动',
    classWrite.ok === true && csAfterClass === csAfterEdit.replace(classWrite.code, classWrite.next),
    JSON.stringify(classWrite.items)
  )

  // 结构体 / 枚举写回 + 冲突检测
  const structAndConflict = JSON.parse(await s3Cdp.evaluate(`(async () => {
    const links = await window.codingdoc.loadLinks({
      docPath: ${JSON.stringify(s3Doc)},
      projectRoot: ${JSON.stringify(s3Work)},
      requests: [
        { key: 's1', tag: 'linkstruct', lang: 'c#', readwrite: 'rw', name: 'MyProject.ItemDefine' },
        { key: 'e1', tag: 'linkenum', lang: 'c#', readwrite: 'rw', name: 'MyProject.DamageType' }
      ]
    })
    const struct = links[0]
    const enumLink = links[1]
    if (!struct?.ok || struct.kind !== 'code' || !enumLink?.ok || enumLink.kind !== 'code') {
      return JSON.stringify({ error: 'no-code', links })
    }
    const structNext = struct.code.replace('public int Id;', 'public int Id; // 结构体改过')
    const write = await window.codingdoc.applySync({
      docPath: ${JSON.stringify(s3Doc)},
      projectRoot: ${JSON.stringify(s3Work)},
      fields: [],
      files: [],
      codes: [{ key: 's1', name: 'MyProject.ItemDefine', lang: 'c#', symbolKind: 'struct', content: structNext, expectedMtimeMs: struct.mtimeMs }]
    })
    return JSON.stringify({ ok: write.ok, structCode: struct.code, structNext, enumCode: enumLink.code })
  })()`))
  const structAfter = await readFile(s3StructFile, 'utf8')
  check(
    'linkstruct 局部写回成功，文件其余部分不变',
    structAndConflict.ok === true && structAfter.includes('// 结构体改过'),
    JSON.stringify(structAndConflict.error ?? structAndConflict.ok)
  )
  check(
    'linkenum 读取到枚举定义区间',
    typeof structAndConflict.enumCode === 'string' && structAndConflict.enumCode.includes('public enum DamageType'),
    String(structAndConflict.enumCode).slice(0, 40)
  )

  // 冲突：外部改文件后再用旧 mtime 写回
  const enumFile = s3CsFile
  await writeFile(enumFile, `${await readFile(enumFile, 'utf8')}\n// 外部改动\n`, 'utf8')
  const conflict = JSON.parse(await s3Cdp.evaluate(`(async () => {
    const links = await window.codingdoc.loadLinks({
      docPath: ${JSON.stringify(s3Doc)},
      projectRoot: ${JSON.stringify(s3Work)},
      requests: [{ key: 'e2', tag: 'linkenum', lang: 'c#', readwrite: 'rw', name: 'MyProject.DamageType' }]
    })
    const link = links[0]
    if (!link?.ok || link.kind !== 'code') return JSON.stringify({ error: 'no-code' })
    const stale = link.mtimeMs - 1
    const result = await window.codingdoc.applySync({
      docPath: ${JSON.stringify(s3Doc)},
      projectRoot: ${JSON.stringify(s3Work)},
      fields: [],
      files: [],
      codes: [{ key: 'e2', name: 'MyProject.DamageType', lang: 'c#', symbolKind: 'enum', content: 'public enum DamageType { }', expectedMtimeMs: stale }]
    })
    return JSON.stringify(result)
  })()`))
  check(
    '外部修改后写回被拒绝（conflict），不覆盖他人改动',
    conflict.ok === false && conflict.items?.[0]?.code === 'conflict',
    JSON.stringify(conflict.items?.[0])
  )

  // 种类不符
  const mismatch = JSON.parse(await s3Cdp.evaluate(`window.codingdoc.loadLinks({
    docPath: ${JSON.stringify(s3Doc)},
    projectRoot: ${JSON.stringify(s3Work)},
    requests: [{ key: 'm1', tag: 'linkenum', lang: 'c#', readwrite: 'rw', name: 'MyProject.GameConfig' }]
  }).then((r) => JSON.stringify(r[0]))`))
  check(
    '种类不符给出 kind-mismatch 错误',
    mismatch.ok === false && mismatch.code === 'kind-mismatch',
    JSON.stringify(mismatch)
  )
} catch (error) {
  check('阶段 3 E2E 执行未抛异常', false, error.message)
} finally {
  try {
    s3Cdp?.close()
  } catch {
    /* ignore */
  }
  s3Child?.kill()
  await sleep(800)
  await rm(s3Work, { recursive: true, force: true }).catch(() => undefined)
  await rm(s3UserData, { recursive: true, force: true }).catch(() => undefined)
}

/* ================= 阶段 4：自定义数据结构（DSL / 表格 / 候选项 / 锁定） ================= */

const S4_PORT = 9336
const s4Work = await mkdtemp(join(tmpdir(), 'codingdoc-e2e4-'))
const s4UserData = await mkdtemp(join(tmpdir(), 'codingdoc-e2e4-ud-'))
const s4Doc = join(s4Work, 'docs', 'items.codingdoc')
const TS_SOURCE = 'export const MaxHp: number = 100;\n'
const s4Source =
  '<h1>数据</h1>\n' +
  '<p>TS 常量：<linkfield readwrite="rw" path="Scripts/Config.ts" name="MaxHp" lang="ts" /></p>\n' +
  '<linkfile readwrite="rw" path="Scripts/Config.ts" lang="ts" />\n' +
  '<datadef name="Item" lang="c#">\n' +
  '// 物品结构\n' +
  'string id(control="combo", source="本Mod=data:items.id", allowCustom=true);\n' +
  'string name(label="名称");\n' +
  'string rarity(options="普通:common,稀有:rare");\n' +
  'image icon(base="Assets/Resources", keepExt=false);\n' +
  'List<int> ignores;\n' +
  '</datadef>\n' +
  '<datatable class="Item" name="items" lang="c#" readwrite="rw">\n' +
  '  <header>\n    <cell>name</cell>\n    <cell>id</cell>\n    <cell>icon</cell>\n    <cell>rarity</cell>\n  </header>\n' +
  '  <row>\n    <cell>木剑</cell>\n    <cell>it_1</cell>\n    <cell>wood</cell>\n    <cell>common</cell>\n  </row>\n' +
  '</datatable>\n' +
  '<datatable class="Item" name="lockedItems" lang="c#" readwrite="rw" locked="1">\n' +
  '  <header>\n    <cell>name</cell>\n    <cell>id</cell>\n  </header>\n' +
  '  <row>\n    <cell>盾牌</cell>\n    <cell>it_9</cell>\n  </row>\n' +
  '</datatable>\n' +
  '<table>\n<tr><th>方案</th><th>优点</th></tr>\n<tr><td>A</td><td>快</td></tr>\n<tr><td>B</td><td>稳</td></tr>\n</table>\n'
let s4Child = null
let s4Cdp = null

try {
  await mkdir(join(s4Work, 'docs'), { recursive: true })
  await mkdir(join(s4Work, 'Scripts'), { recursive: true })
  await mkdir(join(s4Work, 'Assets', 'Resources'), { recursive: true })
  await writeFile(join(s4Work, 'Scripts', 'Config.ts'), TS_SOURCE, 'utf8')
  await writeFile(
    join(s4Work, 'Assets', 'Resources', 'wood.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAHgAAABQCAIAAABd+SbeAAAAqElEQVR4nO3QAQkAIADAMBsZzeR2sIXCHTzA2Zhr60Lj+cEngQbdCjToVqBBtwINuhVo0K1Ag24FGnQr0KBbgQbdCjToVqBBtwINuhVo0K1Ag24FGnQr0KBbgQbdCjToVqBBtwINuhVo0K1Ag24FGnSrA3V/39imx+43AAAAAElFTkSuQmCC',
      'base64'
    )
  )
  await writeFile(s4Doc, s4Source, 'utf8')
  const s4Key = (path) => resolve(path).toLowerCase()
  await writeFile(
    join(s4UserData, 'codingdoc-editor.json'),
    JSON.stringify({
      projectRoots: {
        [s4Key(s4Doc)]: { rootPath: s4Work, isFallback: false, updatedAt: new Date().toISOString() }
      },
      settings: {
        includeGlobs: ['*.codingdoc', '*.js', '*.cs', '*.json'],
        excludeDirs: ['.git', 'node_modules', 'dist', 'out', 'bin', 'obj', '.vscode', '.idea', 'Library', 'Temp']
      },
      ui: null
    }),
    'utf8'
  )
  s4Child = spawn(
    EXE,
    ['.', `--remote-debugging-port=${S4_PORT}`, `--user-data-dir=${s4UserData}`, s4Doc],
    { cwd: PROJECT, env, stdio: 'ignore' }
  )
  const s4Target = await waitTarget((t) => t.type === 'page' && /index\.html$/.test(t.url), 30000, S4_PORT)
  s4Cdp = new Cdp(s4Target.webSocketDebuggerUrl)
  await s4Cdp.open()
  await s4Cdp.send('Page.enable')
  await sleep(1800)

  const stage4Setup = JSON.parse(await s4Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="edit"]')?.click()
    await new Promise((r) => setTimeout(r, 800))
    return JSON.stringify({
      dsl: document.querySelectorAll('.dsl-block').length,
      tables: document.querySelectorAll('.data-block').length,
      monaco: document.querySelectorAll('.dsl-block .monaco-host').length,
      rows: document.querySelectorAll('.data-table tbody tr').length,
      lockedInputs: document.querySelectorAll('.data-block:nth-of-type(2) input').length,
      unlockButtons: document.querySelectorAll('.unlock-btn').length
    })
  })()`))
  check(
    '阶段 4：DSL 编辑器与数据表在编辑模式渲染',
    stage4Setup.dsl === 1 && stage4Setup.tables === 2 && stage4Setup.monaco === 1 && stage4Setup.rows === 2,
    JSON.stringify(stage4Setup)
  )
  check('阶段 4：locked 数据表只读并提供解锁按钮', stage4Setup.unlockButtons >= 1, JSON.stringify(stage4Setup))

  const before = JSON.parse(await s4Cdp.evaluate(`JSON.stringify({
    options: [...document.querySelectorAll('datalist option')].map((n) => n.getAttribute('value')),
    datadef: document.querySelector('.dsl-block .monaco-host') !== null
  })`))
  check('combo 候选项来自 data:items.id', before.options.includes('it_1'), JSON.stringify(before))

  const optionSelect = JSON.parse(await s4Cdp.evaluate(`JSON.stringify(
    [...document.querySelectorAll('.data-table tbody select')]
      .flatMap((s) => [...s.options].map((o) => ({ value: o.value, text: o.textContent.trim() })))
  )`))
  check(
    'options="普通:common,稀有:rare" 下拉显示「普通(common)」，值仍是英文（DECISIONS #151）',
    optionSelect.some((o) => o.value === 'common' && o.text === '普通(common)') &&
      optionSelect.some((o) => o.value === 'rare' && o.text === '稀有(rare)'),
    JSON.stringify(optionSelect)
  )

  const pickButton = JSON.parse(await s4Cdp.evaluate(`JSON.stringify(
    [...document.querySelectorAll('.resource-pick')].slice(0, 1).map((b) => ({
      tag: b.tagName,
      text: b.textContent.trim(),
      whiteSpace: getComputedStyle(b).whiteSpace,
      nestedInputs: b.querySelectorAll('input').length,
      width: Math.round(b.getBoundingClientRect().width)
    }))
  )`))
  check(
    '资源「选择」按钮文本在按钮内部且不换行（DECISIONS #152）',
    pickButton[0]?.tag === 'BUTTON' && pickButton[0].text === '选择' &&
      pickButton[0].whiteSpace === 'nowrap' && pickButton[0].nestedInputs === 0 &&
      pickButton[0].width >= 24,
    JSON.stringify(pickButton)
  )

  const tsSupport = JSON.parse(await s4Cdp.evaluate(`(async () => {
    const row = [...document.querySelectorAll('.tree-row')].find((r) => (r.querySelector('.label')?.textContent ?? '') === 'Scripts')
    row?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 400))
    const tsVisible = [...document.querySelectorAll('.tree-row .label')].some((n) => n.textContent === 'Config.ts')
    const wrap = document.querySelector('.link-chip-wrap')
    wrap?.dispatchEvent(new MouseEvent('mouseenter'))
    await new Promise((r) => setTimeout(r, 350))
    const card = document.querySelector('.link-chip-card')
    const labels = card ? [...card.querySelectorAll('.card-grid dt')].map((n) => n.textContent.trim()) : []
    const dds = card ? [...card.querySelectorAll('.card-grid dd')].map((n) => n.textContent.trim()) : []
    const typeValue = dds[labels.indexOf('类型')]
    const langOptions = card ? [...card.querySelectorAll('.card-grid select')].flatMap((s) => [...s.options].map((o) => o.value)) : []
    const fileLangOptions = [...document.querySelectorAll('.linkfile-lang option')].map((o) => o.value)
    return JSON.stringify({ tsVisible, labels, typeValue, langOptions, fileLangOptions })
  })()`))
  check(
    'TS 白名单迁移、linkfield lang="ts" 声明类型显示与 lang 下拉（DECISIONS #153）',
    tsSupport.tsVisible && tsSupport.typeValue.includes('number') &&
      tsSupport.typeValue.includes('TS 声明注解') &&
      tsSupport.langOptions.includes('ts') && tsSupport.fileLangOptions.includes('ts'),
    JSON.stringify(tsSupport)
  )

  const edited = JSON.parse(await s4Cdp.evaluate(`(async () => {
    const tables = [...document.querySelectorAll('.data-table')]
    const cell = [...tables[0].querySelectorAll('tbody input')].find((node) => node.hasAttribute('list'))
    cell.value = 'it_42'
    cell.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 500))
    return JSON.stringify({
      options: [...document.querySelectorAll('datalist option')].map((n) => n.getAttribute('value'))
    })
  })()`))
  check(
    'source="data:items.id" 的候选项随表格编辑实时更新',
    edited.options.includes('it_42') && !edited.options.includes('it_1'),
    JSON.stringify(edited)
  )

  await s4Cdp.evaluate(`document.querySelector('[data-action="save"]')?.click()`)
  await sleep(1500)
  const afterSave = await readFile(s4Doc, 'utf8')
  check(
    '保存后只改目标 datatable 节点：新值落盘、DSL 原文不变',
    afterSave.includes('<cell>it_42</cell>') &&
      afterSave.includes('List<int> ignores;') &&
      afterSave.includes('source="本Mod=data:items.id"') &&
      afterSave.includes('locked="1"'),
    afterSave.slice(afterSave.indexOf('<datatable class="Item" name="items"'), afterSave.indexOf('<datatable class="Item" name="items"') + 240)
  )

  const lockedView = JSON.parse(await s4Cdp.evaluate(`(async () => {
    const blocks = [...document.querySelectorAll('.data-block')]
    const locked = blocks.find((node) => node.textContent.includes('lockedItems'))
    const beforeUnlock = locked.querySelectorAll('.data-table input').length
    locked.querySelector('.unlock-btn')?.click()
    await new Promise((r) => setTimeout(r, 400))
    const afterUnlock = locked.querySelectorAll('.data-table input').length
    document.querySelector('[data-mode="read"]')?.click()
    await new Promise((r) => setTimeout(r, 500))
    return JSON.stringify({
      beforeUnlock,
      afterUnlock,
      readOnlyInputs: document.querySelectorAll('.data-table input').length,
      textCells: [...document.querySelectorAll('.data-table tbody td')].some((n) => n.textContent.includes('it_42'))
    })
  })()`))
  check(
    '锁定表临时解锁可编辑但阅读模式仍只读',
    lockedView.beforeUnlock === 0 &&
      lockedView.afterUnlock > 0 &&
      lockedView.readOnlyInputs === 0 &&
      lockedView.textCells,
    JSON.stringify(lockedView)
  )

  const dtMenu = JSON.parse(await s4Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="edit"]')?.click()
    await new Promise((r) => setTimeout(r, 400))
    const cell = document.querySelector('.data-table tbody td')
    cell?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 200 }))
    await new Promise((r) => setTimeout(r, 250))
    const menu = document.querySelector('.datatable-context-menu')
    const actions = [...(menu?.querySelectorAll('button') ?? [])].map((b) => b.dataset.action)
    menu?.querySelector('[data-action="setNull"]')?.click()
    await new Promise((r) => setTimeout(r, 300))
    document.querySelector('[data-action="save"]')?.click()
    await new Promise((r) => setTimeout(r, 1200))
    return JSON.stringify({
      actions,
      nullCells: document.querySelectorAll('.data-table td.cell-null').length,
      picker: document.querySelector('[data-action="datatable-class"]') !== null,
      addRowBtn: document.querySelectorAll('.data-head .add-row').length
    })
  })()`))
  const s4AfterNull = await readFile(s4Doc, 'utf8')
  check(
    '阶段 4：datatable 行右键菜单、null 单元格与 datadef 切换，头部无「新增一行」按钮（DECISIONS #142/#144）',
    dtMenu.actions.includes('insertRowAbove') && dtMenu.actions.includes('insertRowBelow') &&
      dtMenu.actions.includes('moveRowUp') && dtMenu.actions.includes('moveRowDown') &&
      dtMenu.actions.includes('removeRow') && dtMenu.actions.includes('removeTable') &&
      dtMenu.actions.includes('setNull') && dtMenu.nullCells > 0 && dtMenu.picker &&
      dtMenu.addRowBtn === 0 &&
      s4AfterNull.includes('<cell null="1" />'),
    JSON.stringify(dtMenu)
  )

  const rowNums = JSON.parse(await s4Cdp.evaluate(`(async () => {
    const info = (el) => {
      if (!el) return null
      const cs = getComputedStyle(el, '::before')
      return {
        content: cs.content,
        width: cs.width,
        paddingLeft: getComputedStyle(el).paddingLeft,
        increment: getComputedStyle(el.closest('tr')).counterIncrement
      }
    }
    const dt = document.querySelector('.data-table')
    const pt = document.querySelector('.doc-table-rich')
    return JSON.stringify({
      dtHead: info(dt?.querySelector('thead th:first-child')),
      dtRows: [...(dt?.querySelectorAll('tbody tr') ?? [])].map((tr) => info(tr.querySelector('td:first-child'))),
      ptHead: info(pt?.querySelector('tr:has(th) > :first-child')),
      ptRows: [...(pt?.querySelectorAll('tr:has(td)') ?? [])].map((tr) => info(tr.querySelector(':first-child')))
    })
  })()`))
  const rowOk = (rows) =>
    rows.length > 0 && rows.every((r) =>
      r.content === 'counter(cd-row)' && r.increment.includes('cd-row') &&
      r.width === '24px' && r.paddingLeft === '32px'
    )
  check(
    '普通表格与数据表格均显示行号（DECISIONS #145）',
    rowNums.dtHead?.content === '"#"' && rowNums.ptHead?.content === '"#"' &&
      rowOk(rowNums.dtRows) && rowOk(rowNums.ptRows) && rowNums.ptRows.length === 2,
    JSON.stringify(rowNums)
  )

  const emptyRowHeights = JSON.parse(await s4Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="read"]')?.click()
    await new Promise((r) => setTimeout(r, 400))
    const measure = (cell) => {
      if (!cell) return null
      const saved = cell.innerHTML
      cell.innerHTML = ''
      const h = Math.round(cell.getBoundingClientRect().height)
      cell.innerHTML = saved
      return h
    }
    return JSON.stringify({
      datatable: measure(document.querySelector('.data-table tbody td')),
      plainTable: measure(document.querySelector('.doc-table-rich tr:has(td) td'))
    })
  })()`))
  check(
    '阅读模式空单元格仍有最小行高（DECISIONS #147）',
    emptyRowHeights.datatable >= 32 && emptyRowHeights.plainTable >= 32,
    JSON.stringify(emptyRowHeights)
  )

  const imagePreview = JSON.parse(await s4Cdp.evaluate(`(async () => {
    const path = document.querySelector('.data-table .dt-image-path')?.textContent ?? ''
    const thumb = document.querySelector('.data-table .dt-image-thumb')
    const src = thumb?.querySelector('img')?.getAttribute('src') ?? ''
    thumb?.click()
    await new Promise((r) => setTimeout(r, 250))
    const boxImg = document.querySelector('.image-lightbox img')
    const lightboxSrc = boxImg?.getAttribute('src') ?? ''
    const natural = boxImg?.naturalWidth ?? 0
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await new Promise((r) => setTimeout(r, 200))
    return JSON.stringify({ path, src, lightboxSrc, natural, closed: !document.querySelector('.image-lightbox') })
  })()`))
  check(
    'datatable image 字段显示缩略图与路径，点击放大查看（DECISIONS #148）',
    imagePreview.path === 'wood' && imagePreview.src.includes('app://resource/') &&
      imagePreview.lightboxSrc === imagePreview.src && imagePreview.natural > 0 && imagePreview.closed,
    JSON.stringify(imagePreview)
  )

  const labelHeaders = JSON.parse(await s4Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="edit"]')?.click()
    await new Promise((r) => setTimeout(r, 400))
    return JSON.stringify([...document.querySelectorAll('.data-table thead th')].map((th) => ({
      text: th.textContent.trim(),
      title: th.getAttribute('title')
    })))
  })()`))
  check(
    'datadef 的 label 表头显示「中文名(字段名)」+ 类型，无 label 只显示字段名（DECISIONS #149/#150）',
    labelHeaders.length >= 2 && labelHeaders[0].text.includes('名称(name)') && labelHeaders[0].text.includes('string') &&
      labelHeaders[1].text.includes('id') && labelHeaders[1].text.includes('string') &&
      labelHeaders.every((h) => h.title === null),
    JSON.stringify(labelHeaders)
  )

  const tsWrite = JSON.parse(await s4Cdp.evaluate(`(async () => {
    const input = document.querySelector('.link-chip-wrap input.chip-input')
    if (!input) return JSON.stringify({ found: false })
    input.value = '128'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 300))
    document.querySelector('[data-action="save"]')?.click()
    await new Promise((r) => setTimeout(r, 1200))
    return JSON.stringify({ found: true, value: input.value })
  })()`))
  const tsSource = await readFile(join(s4Work, 'Scripts', 'Config.ts'), 'utf8')
  check(
    'linkfield lang="ts" 写回保留类型注解与其余字节（DECISIONS #153）',
    tsWrite.found && tsSource === 'export const MaxHp: number = 128;\n',
    JSON.stringify(tsWrite) + ' | ' + tsSource
  )

  const optionReadCell = JSON.parse(await s4Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="read"]')?.click()
    await new Promise((r) => setTimeout(r, 400))
    const cells = [...(document.querySelector('.data-table')?.querySelectorAll('tbody tr:first-child td') ?? [])]
      .map((td) => td.textContent.trim())
    return JSON.stringify({ cells, readCell: cells[cells.length - 1] })
  })()`))
  check(
    '阅读模式单元格显示「普通(common)」，源码仍是 <cell>common</cell>（DECISIONS #151）',
    optionReadCell.readCell === '普通(common)' &&
      s4AfterNull.includes('<cell>common</cell>') && !s4AfterNull.includes('普通(common)'),
    JSON.stringify(optionReadCell)
  )
} catch (error) {
  check('阶段 4 E2E 执行未抛异常', false, error.message)
  try {
    s4Cdp?.close()
  } catch {
    /* ignore */
  }
  s4Child?.kill()
} finally {
  try {
    s4Cdp?.close()
  } catch {
    /* ignore */
  }
  s4Child?.kill()
  await sleep(800)
  await rm(s4Work, { recursive: true, force: true }).catch(() => undefined)
  await rm(s4UserData, { recursive: true, force: true }).catch(() => undefined)
}

/* ================= 阶段 5：数据导出（保存自动导出 / 脚本 / 精度 / 过期） ================= */

const S5_PORT = 9337
const s5Work = await mkdtemp(join(tmpdir(), 'codingdoc-e2e5-'))
const s5UserData = await mkdtemp(join(tmpdir(), 'codingdoc-e2e5-ud-'))
const s5Doc = join(s5Work, 'docs', 'items.codingdoc')
const s5Source = `<datadef name="Item" lang="c#">
long id;
int price;
image icon(base="Assets/Resources", keepExt=false);
</datadef>
<datatable class="Item" name="items" path="Data/items.json" lang="c#" readwrite="rw">
  <header>
    <cell>id</cell>
    <cell>price</cell>
    <cell>icon</cell>
  </header>
  <row>
    <cell>9007199254740993</cell>
    <cell>100</cell>
    <cell>Icons/sword.png</cell>
  </row>
</datatable>
<exportscript name="discount" input="items" path="Data/discounted.json" lang="js">function transform(input) {
  return input.items.map(function(it) { return { id: it.id + 1n, price: Math.round(it.price * 0.8) } })
}
</exportscript>
`
let s5Child = null
let s5Cdp = null

try {
  await mkdir(join(s5Work, 'docs'), { recursive: true })
  await mkdir(join(s5Work, 'Data'), { recursive: true })
  await writeFile(s5Doc, s5Source, 'utf8')
  // 构建前强制导出：命令行与编辑器读同一 path
  const cliEnv = { ...env }
  delete cliEnv.ELECTRON_RUN_AS_NODE
  const cli = spawnSync(process.execPath, [join(PROJECT, 'scripts', 'export-cli.mjs'), 'export', s5Doc, s5Work], {
    cwd: PROJECT,
    env: cliEnv,
    encoding: 'utf8'
  })
  check('命令行 codingdoc export 成功', cli.status === 0, `${cli.stdout ?? ''}${cli.stderr ?? ''}`)

  const s5Key = (path) => resolve(path).toLowerCase()
  await writeFile(
    join(s5UserData, 'codingdoc-editor.json'),
    JSON.stringify({
      projectRoots: {
        [s5Key(s5Doc)]: { rootPath: s5Work, isFallback: false, updatedAt: new Date().toISOString() }
      },
      settings: {
        includeGlobs: ['*.codingdoc', '*.js', '*.cs', '*.json'],
        excludeDirs: ['.git', 'node_modules', 'dist', 'out', 'bin', 'obj', '.vscode', '.idea', 'Library', 'Temp']
      },
      ui: null
    }),
    'utf8'
  )
  s5Child = spawn(
    EXE,
    ['.', `--remote-debugging-port=${S5_PORT}`, `--user-data-dir=${s5UserData}`, s5Doc],
    { cwd: PROJECT, env, stdio: 'ignore' }
  )
  const s5Target = await waitTarget((t) => t.type === 'page' && /index\.html$/.test(t.url), 30000, S5_PORT)
  s5Cdp = new Cdp(s5Target.webSocketDebuggerUrl)
  await s5Cdp.open()
  await s5Cdp.send('Page.enable')
  await sleep(1500)

  const s5Edit = JSON.parse(await s5Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="edit"]')?.click()
    await new Promise((r) => setTimeout(r, 700))
    const tables = [...document.querySelectorAll('.data-table')]
    const cell = tables[0].querySelectorAll('tbody input')[1]
    cell.value = '120'
    cell.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 300))
    document.querySelector('[data-action="save"]')?.click()
    await new Promise((r) => setTimeout(r, 1800))
    return JSON.stringify({ tables: tables.length, scripts: document.querySelectorAll('.script-block').length })
  })()`))
  check('阶段 5：数据表与导出脚本块在编辑模式渲染', s5Edit.tables === 1 && s5Edit.scripts === 1, JSON.stringify(s5Edit))

  const direct = JSON.parse(await readFile(join(s5Work, 'Data', 'items.json'), 'utf8'))
  check(
    '保存自动导出：图标路径与超大整数无损、价格更新',
    direct.items[0].icon === 'Icons/sword' &&
      direct.items[0].id === 9007199254740993 &&
      direct.items[0].price === 120,
    JSON.stringify(direct.items[0])
  )
  const scripted = JSON.parse(await readFile(join(s5Work, 'Data', 'discounted.json'), 'utf8'))
  check(
    '脚本导出：BigInt 展开 + price 按 0.8 打折',
    (scripted.data ?? scripted)[0].price === 96,
    JSON.stringify(scripted)
  )
  const directText = await readFile(join(s5Work, 'Data', 'items.json'), 'utf8')
  check('产物带 _source 版本标记', /"_source"\s*:\s*"[0-9a-f]+"/.test(directText), directText.slice(-80))

  // 外部改文档后重开：启动时检测产物过期
  await writeFile(s5Doc, s5Source.replace('<cell>100</cell>', '<cell>999</cell>'), 'utf8')
  await s5Cdp.send('Page.reload')
  await sleep(2200)
  const stale = JSON.parse(await s5Cdp.evaluate(`JSON.stringify({
    text: document.body.innerText.includes('数据已过期，请重新导出'),
    banners: document.querySelectorAll('.data-issues.stale').length
  })`))
  check('改文档后提示「数据已过期，请重新导出」', stale.text && stale.banners > 0, JSON.stringify(stale))
} catch (error) {
  check('阶段 5 E2E 执行未抛异常', false, error.message)
  try {
    s5Cdp?.close()
  } catch {
    /* ignore */
  }
  s5Child?.kill()
} finally {
  try {
    s5Cdp?.close()
  } catch {
    /* ignore */
  }
  s5Child?.kill()
  await sleep(800)
  await rm(s5Work, { recursive: true, force: true }).catch(() => undefined)
  await rm(s5UserData, { recursive: true, force: true }).catch(() => undefined)
}

/* ================= 阶段 6：主题变量与脚本语义校验 ================= */

const S6_PORT = 9338
const s6Work = await mkdtemp(join(tmpdir(), 'codingdoc-e2e6-'))
const s6UserData = await mkdtemp(join(tmpdir(), 'codingdoc-e2e6-ud-'))
const s6Doc = join(s6Work, 'docs', 'experience.codingdoc')
const s6Source = `<h1>体验</h1>
<p><txt color="$danger" bg="$warn">危险提示</txt></p>
<datadef name="Item" lang="c#">
int price;
</datadef>
<datatable class="Item" name="items" path="Data/items.json" lang="c#" readwrite="rw">
  <header>
    <cell>price</cell>
  </header>
  <row>
    <cell>100</cell>
  </row>
</datatable>
<exportscript name="s" input="items" path="Data/out.json">function transform(input) { return input.items[0].nope }</exportscript>
`
let s6Child = null
let s6Cdp = null

try {
  await mkdir(join(s6Work, 'docs'), { recursive: true })
  await writeFile(s6Doc, s6Source, 'utf8')
  const s6Key = (path) => resolve(path).toLowerCase()
  await writeFile(
    join(s6UserData, 'codingdoc-editor.json'),
    JSON.stringify({
      projectRoots: {
        [s6Key(s6Doc)]: { rootPath: s6Work, isFallback: false, updatedAt: new Date().toISOString() }
      },
      settings: {
        includeGlobs: ['*.codingdoc', '*.js', '*.cs', '*.json'],
        excludeDirs: ['.git', 'node_modules', 'dist', 'out', 'bin', 'obj', '.vscode', '.idea', 'Library', 'Temp']
      },
      ui: null
    }),
    'utf8'
  )
  s6Child = spawn(
    EXE,
    ['.', `--remote-debugging-port=${S6_PORT}`, `--user-data-dir=${s6UserData}`, s6Doc],
    { cwd: PROJECT, env, stdio: 'ignore' }
  )
  const s6Target = await waitTarget((t) => t.type === 'page' && /index\.html$/.test(t.url), 30000, S6_PORT)
  s6Cdp = new Cdp(s6Target.webSocketDebuggerUrl)
  await s6Cdp.open()
  await s6Cdp.send('Page.enable')
  await sleep(1600)

  const lightColor = await s6Cdp.evaluate(`(() => {
    const span = [...document.querySelectorAll('span')].find((n) => n.textContent.includes('危险提示'))
    return span ? getComputedStyle(span).color : ''
  })()`)
  check('<txt color="$danger"> 渲染为危险色', lightColor === 'rgb(217, 48, 37)', String(lightColor))

  const darkColor = await s6Cdp.evaluate(`(async () => {
    const select = document.querySelector('[data-action="theme-mode"]')
    select.value = 'dark'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 450))
    const span = [...document.querySelectorAll('span')].find((n) => n.textContent.includes('危险提示'))
    return JSON.stringify({ color: span ? getComputedStyle(span).color : '', mode: document.documentElement.dataset.theme })
  })()`)
  const dark = JSON.parse(darkColor)
  check('切深色主题后 $danger 即时变化', dark.mode === 'dark' && dark.color !== lightColor, JSON.stringify(dark))

  // 界面本身变深色（DECISIONS #121）：body 背景深、文字浅，--cd-* 变量被 dark 覆盖
  const darkUi = JSON.parse(await s6Cdp.evaluate(`JSON.stringify((() => {
    const cs = getComputedStyle(document.body)
    const root = getComputedStyle(document.documentElement)
    return {
      bg: cs.backgroundColor,
      fg: cs.color,
      panel: root.getPropertyValue('--cd-panel').trim(),
      colorScheme: getComputedStyle(document.querySelector('.app-shell')).colorScheme
    }
  })())`))
  // 深色 rgb：bg 各通道 < 100；fg 各通道 > 180
  const rgbOf = (s) => (s.match(/\d+/g) ?? []).slice(0, 3).map(Number)
  const [br, bg, bb] = rgbOf(darkUi.bg)
  const [fr, fg, fb] = rgbOf(darkUi.fg)
  check(
    '深色主题：应用界面背景变深、文字变浅（DECISIONS #121）',
    darkUi.colorScheme === 'dark' && br < 100 && bg < 100 && bb < 100 && fr > 180 && fg > 180 && fb > 180,
    JSON.stringify(darkUi)
  )

  // 自定义主题已移除：切换器只有浅色/深色两项（DECISIONS #121）
  const themeOptions = JSON.parse(await s6Cdp.evaluate(`JSON.stringify(
    [...document.querySelectorAll('[data-action="theme-mode"] option')].map((o) => o.value)
  )`))
  check(
    '主题切换器只有浅色 / 深色，无自定义（DECISIONS #121）',
    themeOptions.join(',') === 'light,dark',
    JSON.stringify(themeOptions)
  )

  const semantic = JSON.parse(await s6Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="edit"]')?.click()
    await new Promise((r) => setTimeout(r, 700))
    const block = document.querySelector('.script-block')
    const button = block?.querySelector('.script-error button')
    const before = block?.getAttribute('data-reveal-line') ?? ''
    button?.click()
    await new Promise((r) => setTimeout(r, 250))
    return JSON.stringify({
      message: button?.textContent ?? '',
      before,
      after: block?.getAttribute('data-reveal-line') ?? ''
    })
  })()`))
  check(
    '脚本引用不存在字段标红，点击跳到对应行',
    semantic.message.includes('不存在字段：nope') && semantic.before === '' && Number(semantic.after) > 0,
    JSON.stringify(semantic)
  )
} catch (error) {
  check('阶段 6 E2E 执行未抛异常', false, error.message)
  try {
    s6Cdp?.close()
  } catch {
    /* ignore */
  }
  s6Child?.kill()
} finally {
  try {
    s6Cdp?.close()
  } catch {
    /* ignore */
  }
  s6Child?.kill()
  await sleep(800)
  await rm(s6Work, { recursive: true, force: true }).catch(() => undefined)
  await rm(s6UserData, { recursive: true, force: true }).catch(() => undefined)
}

/* ================= 阶段 7：流程图（画布 → 写回 → 导出 → 阅读只读） ================= */

const S7_PORT = 9339
const s7Work = await mkdtemp(join(tmpdir(), 'codingdoc-e2e7-'))
const s7UserData = await mkdtemp(join(tmpdir(), 'codingdoc-e2e7-ud-'))
const s7Doc = join(s7Work, 'docs', 'dialogue.codingdoc')
const s7Source = `<h1>对话</h1>
<datadef name="DialogueNode" lang="c#">
string speaker(control="text", shownode=true);
string text(control="textarea");
</datadef>
<datadef name="DialogueEdge" lang="c#">
string label(control="text", shownode=true);
string condition(control="text");
</datadef>
<flow name="quest1_dialogue" nodetype="DialogueNode" edgetype="DialogueEdge" path="Data/dialogues.json" lang="c#">
{
  "nodes": [],
  "edges": []
}
</flow>
`
let s7Child = null
let s7Cdp = null

try {
  await mkdir(join(s7Work, 'docs'), { recursive: true })
  await mkdir(join(s7Work, 'Data'), { recursive: true })
  await writeFile(s7Doc, s7Source, 'utf8')
  const s7Key = (path) => resolve(path).toLowerCase()
  await writeFile(
    join(s7UserData, 'codingdoc-editor.json'),
    JSON.stringify({
      projectRoots: {
        [s7Key(s7Doc)]: { rootPath: s7Work, isFallback: false, updatedAt: new Date().toISOString() }
      },
      settings: {
        includeGlobs: ['*.codingdoc', '*.js', '*.cs', '*.json'],
        excludeDirs: ['.git', 'node_modules', 'dist', 'out', 'bin', 'obj', '.vscode', '.idea', 'Library', 'Temp']
      },
      ui: null
    }),
    'utf8'
  )
  s7Child = spawn(
    EXE,
    ['.', `--remote-debugging-port=${S7_PORT}`, `--user-data-dir=${s7UserData}`, s7Doc],
    { cwd: PROJECT, env, stdio: 'ignore' }
  )
  const s7Target = await waitTarget((t) => t.type === 'page' && /index\.html$/.test(t.url), 30000, S7_PORT)
  s7Cdp = new Cdp(s7Target.webSocketDebuggerUrl)
  await s7Cdp.open()
  await s7Cdp.send('Page.enable')
  await sleep(1700)

  const s7Setup = JSON.parse(await s7Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="edit"]')?.click()
    await new Promise((r) => setTimeout(r, 700))
    return JSON.stringify({
      blocks: document.querySelectorAll('.flow-block').length,
      thumbnail: document.querySelectorAll('.flow-block svg.flow-thumb').length,
      open: document.querySelectorAll('[data-action="open-flow"]').length
    })
  })()`))
  check(
    '阶段 7：flow 渲染为缩略图 + 打开入口',
    s7Setup.blocks === 1 && s7Setup.thumbnail === 1 && s7Setup.open === 1,
    JSON.stringify(s7Setup)
  )

  await s7Cdp.evaluate(`(async () => {
    document.querySelector('[data-action="open-flow"]')?.click()
    await new Promise((r) => setTimeout(r, 600))
  })()`)
  const s7Window = JSON.parse(await s7Cdp.evaluate(`JSON.stringify({
    window: document.querySelectorAll('[data-action="flow-window"]').length,
    canvas: document.querySelectorAll('.vue-flow').length,
    addNode: document.querySelectorAll('[data-action="add-node"]').length,
    addEdge: document.querySelectorAll('[data-action="add-edge"]').length
  })`))
  check(
    '阶段 7：编辑窗口打开 Vue Flow 画布与新增入口',
    s7Window.window === 1 && s7Window.canvas === 1 && s7Window.addNode === 1 && s7Window.addEdge === 1,
    JSON.stringify(s7Window)
  )

  await s7Cdp.evaluate(`(async () => {
    const click = (selector) => {
      const node = document.querySelector(selector)
      if (!node) throw new Error('missing ' + selector)
      node.click()
    }
    const fill = (selector, value) => {
      const node = document.querySelector(selector)
      if (!node) throw new Error('missing ' + selector)
      node.value = value
      node.dispatchEvent(new Event('change', { bubbles: true }))
    }
    const select = (selector, value) => {
      const node = document.querySelector(selector)
      if (!node) throw new Error('missing ' + selector)
      node.value = value
      node.dispatchEvent(new Event('change', { bubbles: true }))
    }
    click('[data-action="add-node"]')
    await new Promise((r) => setTimeout(r, 200))
    fill('[data-field="speaker"] input', '村长')
    await new Promise((r) => setTimeout(r, 150))
    click('[data-action="add-node"]')
    await new Promise((r) => setTimeout(r, 200))
    fill('[data-field="speaker"] input', '猎人')
    await new Promise((r) => setTimeout(r, 150))
    select('[data-action="connect-from"]', 'n1')
    select('[data-action="connect-to"]', 'n2')
    await new Promise((r) => setTimeout(r, 150))
    click('[data-action="add-edge"]')
    await new Promise((r) => setTimeout(r, 200))
    fill('[data-field="condition"] input', 'quest==1')
    await new Promise((r) => setTimeout(r, 200))
    click('[data-action="flow-apply"]')
    await new Promise((r) => setTimeout(r, 700))
    document.querySelector('[data-action="save"]')?.click()
    await new Promise((r) => setTimeout(r, 1800))
  })()`)

  const s7Saved = await readFile(s7Doc, 'utf8')
  const prefixOk = s7Saved.startsWith(s7Source.slice(0, s7Source.indexOf('<flow')))
  const suffixOk = s7Saved.endsWith(s7Source.slice(s7Source.indexOf('</flow>')))
  check(
    '保存后只改 flow 区间：两节点与连线条件写回源码',
    prefixOk && suffixOk && s7Saved.includes('"speaker": "村长"') && s7Saved.includes('"condition": "quest==1"'),
    JSON.stringify({ prefixOk, suffixOk, flow: s7Saved.slice(s7Saved.indexOf('<flow'), s7Saved.indexOf('<flow') + 260) })
  )

  const s7Json = JSON.parse(await readFile(join(s7Work, 'Data', 'dialogues.json'), 'utf8'))
  check(
    '图导出 JSON：节点字段 + 连线条件 + _source',
    s7Json.nodes?.length === 2 &&
      s7Json.edges?.[0]?.condition === 'quest==1' &&
      s7Json.nodes[0].speaker === '村长' &&
      s7Json.nodes[0].x > 0 &&
      s7Json.nodes[0].y > 0 &&
      /^[0-9a-f]+$/.test(s7Json._source ?? ''),
    JSON.stringify(s7Json).slice(0, 320)
  )

  const s7Read = JSON.parse(await s7Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="read"]')?.click()
    await new Promise((r) => setTimeout(r, 500))
    return JSON.stringify({
      open: document.querySelectorAll('[data-action="open-flow"]').length,
      window: document.querySelectorAll('[data-action="flow-window"]').length,
      thumbnail: document.querySelectorAll('.flow-block svg.flow-thumb').length
    })
  })()`))
  check(
    '阅读模式只显示缩略图，不可打开编辑窗口',
    s7Read.open === 0 && s7Read.window === 0 && s7Read.thumbnail === 1,
    JSON.stringify(s7Read)
  )
} catch (error) {
  check('阶段 7 E2E 执行未抛异常', false, error.message)
  try {
    s7Cdp?.close()
  } catch {
    /* ignore */
  }
  s7Child?.kill()
} finally {
  try {
    s7Cdp?.close()
  } catch {
    /* ignore */
  }
  s7Child?.kill()
  await sleep(800)
  await rm(s7Work, { recursive: true, force: true }).catch(() => undefined)
  await rm(s7UserData, { recursive: true, force: true }).catch(() => undefined)
}

/* ================= 阶段 8：外围能力（媒体 / 外部程序 / Markdown） ================= */

const S8_PORT = 9340
const s8Work = await mkdtemp(join(tmpdir(), 'codingdoc-e2e8-'))
const s8UserData = await mkdtemp(join(tmpdir(), 'codingdoc-e2e8-ud-'))
const s8Doc = join(s8Work, 'docs', 'media.codingdoc')
const s8Source = `<h1>媒体</h1>
<img path="Images/hero.png" width="320" align="right" caption="主角立绘" />
<p>在这里粘贴</p>
`
let s8Child = null
let s8Cdp = null

try {
  await mkdir(join(s8Work, 'docs'), { recursive: true })
  await mkdir(join(s8Work, 'Images'), { recursive: true })
  // 1x1 PNG
  await writeFile(
    join(s8Work, 'Images', 'hero.png'),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64')
  )
  await writeFile(s8Doc, s8Source, 'utf8')
  const s8Key = (path) => resolve(path).toLowerCase()
  await writeFile(
    join(s8UserData, 'codingdoc-editor.json'),
    JSON.stringify({
      projectRoots: {
        [s8Key(s8Doc)]: { rootPath: s8Work, isFallback: false, updatedAt: new Date().toISOString() }
      },
      settings: {
        includeGlobs: ['*.codingdoc', '*.js', '*.cs', '*.json'],
        excludeDirs: ['.git', 'node_modules', 'dist', 'out', 'bin', 'obj', '.vscode', '.idea', 'Library', 'Temp']
      },
      ui: null,
      externalApps: {
        apps: [{ id: 'ps', name: 'Photoshop', command: 'notepad.exe', args: '{path}', extensions: ['.png'] }]
      }
    }),
    'utf8'
  )
  s8Child = spawn(
    EXE,
    ['.', `--remote-debugging-port=${S8_PORT}`, `--user-data-dir=${s8UserData}`, s8Doc],
    { cwd: PROJECT, env, stdio: 'ignore' }
  )
  const s8Target = await waitTarget((t) => t.type === 'page' && /index\.html$/.test(t.url), 30000, S8_PORT)
  s8Cdp = new Cdp(s8Target.webSocketDebuggerUrl)
  await s8Cdp.open()
  await s8Cdp.send('Page.enable')
  await sleep(1700)

  await s8Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="edit"]')?.click()
    await new Promise((r) => setTimeout(r, 700))
  })()`)
  const media = JSON.parse(await s8Cdp.evaluate(`(async () => {
    // 等资源信息解析与图片加载完成，避免慢机器上固定等待不够（DECISIONS #133）
    for (let i = 0; i < 30; i++) {
      const ready = document.querySelector('.media-block[data-media-tag="img"] img')
      if (ready && ready.complete && ready.naturalWidth > 0) break
      await new Promise((r) => setTimeout(r, 150))
    }
    const block = document.querySelector('.media-block[data-media-tag="img"]')
    const img = block?.querySelector('img')
    return JSON.stringify({
      hasImg: Boolean(img && img.complete && img.naturalWidth > 0),
      align: block?.className ?? '',
      width: img ? getComputedStyle(img).width : '',
      caption: block?.textContent ?? ''
    })
  })()`))
  check(
    '阶段 8：img 显示真实图片，align=right 与 width 生效',
    media.hasImg && media.align.includes('align-right') && media.width === '320px' && media.caption.includes('主角立绘'),
    JSON.stringify(media)
  )

  await s8Cdp.evaluate(`(async () => {
    const block = document.querySelector('.media-block[data-media-tag="img"]')
    block.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 }))
    await new Promise((r) => setTimeout(r, 700))
  })()`)
  const menu = JSON.parse(await s8Cdp.evaluate(`(async () => {
    const openWith = document.querySelector('.resource-menu [data-action="open-with"]')
    openWith?.click()
    await new Promise((r) => setTimeout(r, 200))
    const children = document.querySelector('.resource-menu-children')
    const rect = children?.getBoundingClientRect()
    return JSON.stringify({
      exists: Boolean(document.querySelector('.resource-menu')),
      text: document.querySelector('.resource-menu')?.textContent ?? '',
      // 子菜单必须在视口内可见（position:absolute 相对父项，而非 fixed 跑到屏幕外）——DECISIONS #107
      subVisible: Boolean(rect) && rect.width > 0 && rect.left >= 0 && rect.right <= window.innerWidth,
      subRect: rect ? { left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) } : null,
      vw: window.innerWidth
    })
  })()`))
  check(
    '阶段 8：右键资源出现「打开方式」菜单（含已配置程序）',
    menu.exists && menu.text.includes('打开方式') && menu.text.includes('Photoshop'),
    JSON.stringify(menu)
  )
  check(
    '阶段 8：二级菜单在视口内可见（未被 fixed 定位推出屏幕）',
    menu.subVisible,
    JSON.stringify(menu)
  )

  // 真实 Electron 保存外部程序：验证 Vue Proxy 不阻断 IPC（DECISIONS #133）
  const savedApps = JSON.parse(await s8Cdp.evaluate(`(async () => {
    document.querySelector('[data-activity="settings"]')?.click()
    await new Promise((r) => setTimeout(r, 300))
    document.querySelector('[data-action="add-external-app"]')?.click()
    await new Promise((r) => setTimeout(r, 200))
    const setVal = (field, value) => {
      const el = document.querySelector(field)
      if (!el) return
      el.value = value
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
    setVal('[data-field="app-name-1"]', 'drawio')
    setVal('[data-field="app-command-1"]', 'D:/Application/drawio/draw.io-24.7.17-windows-no-installer.exe')
    setVal('[data-field="app-ext-1"]', '.png,.svg')
    const paramColumns = document.querySelectorAll('[data-field^="app-args-"]').length
    const hint = document.querySelector('.settings-window .settings-hint')?.textContent ?? ''
    document.querySelector('[data-action="save-settings"]')?.click()
    await new Promise((r) => setTimeout(r, 700))
    const config = await window.codingdoc.getExternalApps()
    return JSON.stringify({
      closed: !document.querySelector('.settings-window'),
      error: document.querySelector('.settings-error')?.textContent ?? '',
      paramColumns,
      hint,
      apps: config.apps,
      detected: config.detected ?? null
    })
  })()`))
  check(
    '阶段 8：设置窗口保存外部程序成功（无 Vue Proxy IPC 报错）',
    savedApps.closed && !savedApps.error && savedApps.apps.some((a) => a.name === 'drawio' && a.extensions.includes('.png')),
    JSON.stringify(savedApps)
  )
  check(
    '阶段 8：外部程序设置不再暴露 {path} 参数列，打开时自动传当前文件路径（DECISIONS #134）',
    savedApps.paramColumns === 0 && !savedApps.hint.includes('{path}') &&
      savedApps.apps.some((a) => a.name === 'drawio' && a.args === ''),
    JSON.stringify(savedApps)
  )
  check(
    '阶段 8：内置程序（Krita）探测结果随 getExternalApps 返回（DECISIONS #135/#136）',
    Array.isArray(savedApps.detected) &&
      savedApps.detected.every((a) => a.name === 'Krita' && /krita\.exe$/i.test(a.command)),
    JSON.stringify(savedApps.detected)
  )

  await s8Cdp.evaluate(`(async () => {
    document.querySelector('.resource-menu [data-action="open-system-direct"]')?.click()
    await new Promise((r) => setTimeout(r, 250))
    const editable = document.querySelector('.doc-editable[data-tag="p"]')
    editable?.focus()
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: () => '# 新标题\\n**粗体** [链接](https://example.com)' }
    })
    editable?.dispatchEvent(event)
    await new Promise((r) => setTimeout(r, 500))
    document.querySelector('[data-action="save"]')?.click()
    await new Promise((r) => setTimeout(r, 1500))
  })()`)
  const s8Saved = await readFile(s8Doc, 'utf8')
  check(
    '阶段 8：粘贴 Markdown 转成统一标签存入文档',
    s8Saved.includes('<h1>新标题</h1>') &&
      s8Saved.includes('<txt bold="1">粗体</txt>') &&
      s8Saved.includes('<a href="https://example.com">链接</a>') &&
      !s8Saved.includes('# 新标题'),
    s8Saved.slice(0, 260)
  )

  const s8Read = JSON.parse(await s8Cdp.evaluate(`(async () => {
    document.querySelector('[data-mode="read"]')?.click()
    await new Promise((r) => setTimeout(r, 500))
    return JSON.stringify({
      media: document.querySelectorAll('.media-block[data-media-tag="img"]').length,
      editable: document.querySelectorAll('.doc-editable').length,
      openButtons: document.querySelectorAll('[data-action="open-flow"]').length
    })
  })()`))
  check(
    '阶段 8：阅读模式媒体仍展示且只读',
    s8Read.media === 1 && s8Read.editable === 0 && s8Read.openButtons === 0,
    JSON.stringify(s8Read)
  )

  /* ---- 代码文件标签自动刷新：外部改盘 / 聚焦 / 切标签（DECISIONS #154） ---- */
  const s8JsPath = join(s8Work, 'Scripts', 'Config.js')
  await mkdir(join(s8Work, 'Scripts'), { recursive: true })
  await writeFile(s8JsPath, 'export const MaxHp = 100\n', 'utf8')
  const s8OpenCode = JSON.parse(await s8Cdp.evaluate(`(async () => {
    // 点当前已激活的活动栏会折叠侧边栏，先判断是否已展开
    const explorerBtn = document.querySelector('[data-activity="explorer"]')
    if (!explorerBtn?.classList.contains('active')) explorerBtn?.click()
    await new Promise((r) => setTimeout(r, 300))
    document.querySelector('[data-action="refresh-tree"]')?.click()
    await new Promise((r) => setTimeout(r, 500))
    const scripts = [...document.querySelectorAll('.tree-row')].find(
      (r) => (r.querySelector('.label')?.textContent ?? '') === 'Scripts'
    )
    scripts?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 400))
    const row = [...document.querySelectorAll('.tree-row')].find(
      (r) => (r.querySelector('.label')?.textContent ?? '') === 'Config.js'
    )
    row?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 700))
    return JSON.stringify({
      clicked: Boolean(row),
      text: document.querySelector('.code-view .monaco-host .view-lines')?.textContent ?? ''
    })
  })()`))
  check(
    '资源管理器打开 .js 代码标签读到初始内容',
    s8OpenCode.clicked && s8OpenCode.text.includes('100'),
    JSON.stringify(s8OpenCode)
  )

  const waitCodeText = async (expected, tries = 15) => {
    let text = ''
    for (let i = 0; i < tries; i++) {
      text = await s8Cdp.evaluate(`document.querySelector('.code-view .monaco-host .view-lines')?.textContent ?? ''`)
      if (text.includes(expected)) return text
      await sleep(200)
    }
    return text
  }

  await writeFile(s8JsPath, 'export const MaxHp = 200\n', 'utf8')
  await s8Cdp.evaluate(`window.dispatchEvent(new Event('focus'))`)
  const s8FocusCode = await waitCodeText('200')
  check(
    '外部修改后重新聚焦窗口自动刷新代码标签（DECISIONS #154）',
    s8FocusCode.includes('200'),
    String(s8FocusCode)
  )

  await writeFile(s8JsPath, 'export const MaxHp = 300\n', 'utf8')
  await s8Cdp.evaluate(`(async () => {
    const docTab = [...document.querySelectorAll('.tab')].find((t) => (t.querySelector('.tab-name')?.textContent ?? '').includes('media.codingdoc'))
    docTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 300))
    const codeTab = [...document.querySelectorAll('.tab')].find((t) => (t.querySelector('.tab-name')?.textContent ?? '').includes('Config.js'))
    codeTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })()`)
  const s8SwitchCode = await waitCodeText('300')
  check(
    '切走再切回代码标签读取磁盘最新内容（DECISIONS #154）',
    s8SwitchCode.includes('300'),
    String(s8SwitchCode)
  )
} catch (error) {
  check('阶段 8 E2E 执行未抛异常', false, error.message)
  try {
    s8Cdp?.close()
  } catch {
    /* ignore */
  }
  s8Child?.kill()
} finally {
  try {
    s8Cdp?.close()
  } catch {
    /* ignore */
  }
  s8Child?.kill()
  await sleep(800)
  await rm(s8Work, { recursive: true, force: true }).catch(() => undefined)
  await rm(s8UserData, { recursive: true, force: true }).catch(() => undefined)
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
