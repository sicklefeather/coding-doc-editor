/** 阶段 8：外部程序匹配、drawio 识别与资源信息（需求 8.1） */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import {
  appsForExtension,
  detectDrawioPng,
  detectDrawioSvg,
  drawioFeatures,
  normalizeExternalApps,
  renderArgs
} from '@shared/external'
import { locateResource, resourceInfo } from '../src/main/external/resource'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'codingdoc-external-'))
  await mkdir(join(root, 'Images'), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function pngWithText(keyword: string, text: string): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(data.length, 0)
    head.write(type, 4, 'ascii')
    const body = Buffer.concat([head, data, Buffer.alloc(4)])
    return body
  }
  const ihdr = chunk('IHDR', Buffer.alloc(13))
  const payload = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'latin1')])
  return new Uint8Array(
    Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ihdr, chunk('tEXt', payload), chunk('IEND', Buffer.alloc(0))])
  )
}

describe('外部程序配置（需求 8.1.3）', () => {
  it('按扩展名匹配，多程序收敛到打开方式子菜单', () => {
    const config = normalizeExternalApps({
      apps: [
        { id: 'a', name: 'Photoshop', command: 'ps.exe', args: '{path}', extensions: ['.PNG', '.psd'] },
        { id: 'b', name: 'drawio', command: 'drawio.exe', args: '{path}', extensions: ['.png'] },
        { id: 'c', name: '其他', command: 'x.exe', args: '{path}', extensions: ['.js'] }
      ]
    })
    expect(appsForExtension(config, 'Images/hero.png').map((app) => app.name)).toEqual(['Photoshop', 'drawio'])
    expect(appsForExtension(config, 'Scripts/a.js').map((app) => app.name)).toEqual(['其他'])
  })

  it('{path} 参数替换；无占位时把路径放最后', () => {
    expect(renderArgs('"{path}" --edit', 'C:\\项目\\a.png')).toEqual(['C:\\项目\\a.png', '--edit'])
    expect(renderArgs(undefined, '/tmp/a.png')).toEqual(['/tmp/a.png'])
    expect(renderArgs('--open', '/tmp/a.png')).toEqual(['--open', '"/tmp/a.png"'])
  })

  it('配置清洗：去空、去重、限扩展名格式', () => {
    const config = normalizeExternalApps({
      apps: [
        { name: 'A', command: 'a.exe', extensions: ['.PNG', 'png', '.png'] },
        { name: '', command: 'b.exe', extensions: ['.png'] }
      ]
    })
    expect(config.apps).toHaveLength(1)
    expect(config.apps[0].extensions).toEqual(['.png'])
  })

  it('资源按 base 定位且拒绝越出项目根', () => {
    expect(locateResource({ projectRoot: root, base: 'Assets/Resources', value: 'Icons/a.png' })).toBe(
      join(root, 'Assets', 'Resources', 'Icons', 'a.png')
    )
    expect(locateResource({ projectRoot: root, base: 'Assets/Resources', value: 'Assets/Resources/Icons/a.png' })).toBe(
      join(root, 'Assets', 'Resources', 'Icons', 'a.png')
    )
    expect(() => locateResource({ projectRoot: root, value: '../escape.png' })).toThrow()
  })
})

describe('drawio 特征识别（需求 8.1.4）', () => {
  it('PNG tEXt / zTXt 与 SVG 能识别；普通图片静默降级', () => {
    expect(detectDrawioPng(pngWithText('mxfile', 'compressed data'))).toBe(true)
    const compressed = pngWithText('mxfile', '')
    expect(detectDrawioSvg('<svg><g content="&lt;mxfile&gt;..."></g></svg>')).toBe(true)
    expect(detectDrawioSvg('<svg><circle /></svg>')).toBe(false)
    expect(detectDrawioPng(new Uint8Array([1, 2, 3]))).toBe(false)
    expect(drawioFeatures('<diagram id="1">')).toBe(true)
    expect(compressed.length).toBeGreaterThan(0)
  })

  it('zTXt 走注入的 inflate，解压失败不影响其它来源', () => {
    const raw = Buffer.from('mxfile host=drawio', 'utf8')
    const ztx = (() => {
      const keyword = Buffer.concat([Buffer.from('mxfile', 'latin1'), Buffer.from([0, 0]), deflateSync(raw)])
      const head = Buffer.alloc(8)
      head.writeUInt32BE(keyword.length, 0)
      head.write('zTXt', 4, 'ascii')
      return Buffer.concat([head, keyword, Buffer.alloc(4)])
    })()
    const ihdr = Buffer.alloc(25)
    ihdr.writeUInt32BE(13, 0)
    ihdr.write('IHDR', 4, 'ascii')
    const png = new Uint8Array(
      Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ihdr, ztx])
    )
    expect(detectDrawioPng(png, (data) => new Uint8Array(inflateSync(data)))).toBe(true)
    expect(detectDrawioPng(png, () => { throw new Error('bad') })).toBe(false)
  })
})

describe('打开后同步：mtime 变化（需求 8.1.5）', () => {
  it('资源信息带 URL 与 mtime；文件改写后 mtime 更新', async () => {
    const file = join(root, 'Images', 'hero.png')
    await writeFile(file, 'one', 'utf8')
    const first = await resourceInfo({ projectRoot: root, value: 'Images/hero.png' })
    expect(first.exists).toBe(true)
    expect(first.url).toContain('app://resource/')
    expect(first.mtimeMs).toBeGreaterThan(0)

    await utimes(file, new Date(2020, 0, 1), new Date(2020, 0, 1))
    const second = await resourceInfo({ projectRoot: root, value: 'Images/hero.png' })
    expect(second.mtimeMs).not.toBe(first.mtimeMs)
    expect(second.url).not.toBe(first.url)
  })

  it('文件不存在时返回 exists=false，不抛错', async () => {
    const result = await resourceInfo({ projectRoot: root, value: 'Images/missing.png' })
    expect(result.exists).toBe(false)
    expect(await readFile(join(root, 'Images', 'hero.png'), 'utf8').catch(() => null)).toBeNull()
  })
})
