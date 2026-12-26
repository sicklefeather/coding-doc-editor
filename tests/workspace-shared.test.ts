import { describe, expect, it } from 'vitest'
import { mediaKindOf } from '@shared/doc/snippets'
import {
  globToRegExp,
  isExcludedDir,
  isPathGlob,
  matchesGlobs
} from '@shared/workspace/globs'
import {
  basename,
  extensionOf,
  isSubPathOrEqual,
  parentDir,
  relativePath,
  samePath
} from '@shared/workspace/paths'
import { MEDIA_PICK } from '@shared/doc/snippets'
import {
  DEFAULT_WORKSPACE_SETTINGS,
  MEDIA_INCLUDE_GLOBS,
  migrateWorkspaceSettings,
  SETTINGS_DEFAULTS_VERSION,
  type WorkspaceSettings
} from '@shared/workspace/types'

describe('路径工具', () => {
  it('basename / parentDir 同时接受 / 与 \\', () => {
    expect(basename('C:\\p\\docs\\a.codingdoc')).toBe('a.codingdoc')
    expect(basename('C:/p/docs/a.codingdoc')).toBe('a.codingdoc')
    expect(parentDir('C:\\p\\docs\\a.codingdoc')).toBe('C:/p/docs')
    expect(parentDir('C:/a.codingdoc')).toBe('C:')
  })

  it('isSubPathOrEqual 大小写不敏感，且不会把 a-b 当成 a 的子路径', () => {
    expect(isSubPathOrEqual('C:/P/Docs/a.md', 'c:/p')).toBe(true)
    expect(isSubPathOrEqual('C:/p', 'c:/p/')).toBe(true)
    expect(isSubPathOrEqual('C:/p2/a.md', 'C:/p')).toBe(false)
  })

  it('relativePath 返回 / 分隔的相对路径', () => {
    expect(relativePath('C:\\p\\Scripts\\a.js', 'c:/p')).toBe('Scripts/a.js')
    expect(relativePath('C:/p', 'C:/p')).toBe('')
    expect(relativePath('C:/other/a.js', 'C:/p')).toBeNull()
  })

  it('samePath 忽略分隔符与大小写', () => {
    expect(samePath('C:\\p\\A.CODINGDOC', 'c:/p/a.codingdoc')).toBe(true)
  })

  it('extensionOf 取小写后缀', () => {
    expect(extensionOf('C:/p/A.CODINGDOC')).toBe('.codingdoc')
    expect(extensionOf('C:/p/noext')).toBe('')
  })
})

describe('glob → 正则', () => {
  it('* 只匹配单层', () => {
    const regex = globToRegExp('*.js')
    expect(regex.test('a.js')).toBe(true)
    expect(regex.test('a.ts')).toBe(false)
    expect(regex.test('dir/a.js')).toBe(false)
  })

  it('** 匹配任意层', () => {
    expect(globToRegExp('**/*.cs').test('Scripts/Sub/A.cs')).toBe(true)
    expect(globToRegExp('**/*.cs').test('A.cs')).toBe(true)
  })

  it('? 匹配单个字符', () => {
    expect(globToRegExp('a?c.json').test('abc.json')).toBe(true)
    expect(globToRegExp('a?c.json').test('abbc.json')).toBe(false)
  })

  it('特殊字符被转义', () => {
    expect(globToRegExp('a+b.json').test('a+b.json')).toBe(true)
    expect(globToRegExp('a+b.json').test('aab.json')).toBe(false)
  })

  it('大小写不敏感', () => {
    expect(globToRegExp('*.JS').test('main.js')).toBe(true)
  })
})

describe('白名单匹配（需求 4.8.2）', () => {
  const defaults = DEFAULT_WORKSPACE_SETTINGS.includeGlobs

  it('默认白名单命中 codingdoc / js / ts / cs / json 与文档支持的图片、视频、音频', () => {
    for (const name of ['a.codingdoc', 'a.js', 'a.ts', 'A.CS', 'data.json']) {
      expect(matchesGlobs(name, name, defaults), name).toBe(true)
    }
    for (const pick of Object.values(MEDIA_PICK)) {
      for (const ext of pick.extensions) {
        const name = `Assets/media.${ext}`
        expect(matchesGlobs(name, `media.${ext}`, defaults), name).toBe(true)
        expect(matchesGlobs(name.toUpperCase(), `MEDIA.${ext.toUpperCase()}`, defaults), name).toBe(true)
      }
    }
    expect(matchesGlobs('README.md', 'README.md', defaults)).toBe(false)
  })

  it('不含 / 的模式只按文件名匹配，深层目录也算命中', () => {
    expect(matchesGlobs('Scripts/Sub/a.js', 'a.js', ['*.js'])).toBe(true)
  })

  it('含 / 的模式按相对路径匹配', () => {
    expect(isPathGlob('Scripts/*.cs')).toBe(true)
    expect(matchesGlobs('Scripts/Foo.cs', 'Foo.cs', ['Scripts/*.cs'])).toBe(true)
    expect(matchesGlobs('Scripts/Sub/Foo.cs', 'Foo.cs', ['Scripts/*.cs'])).toBe(false)
    expect(matchesGlobs('Scripts/Sub/Foo.cs', 'Foo.cs', ['Scripts/**/*.cs'])).toBe(true)
  })

  it('空模式串不参与匹配', () => {
    expect(matchesGlobs('a.js', 'a.js', ['', '   '])).toBe(false)
  })
})

describe('排除目录', () => {
  const excludes = DEFAULT_WORKSPACE_SETTINGS.excludeDirs

  it('默认排除项大小写不敏感，且包含 .vs', () => {
    expect(isExcludedDir('.git', excludes)).toBe(true)
    expect(isExcludedDir('node_modules', excludes)).toBe(true)
    expect(isExcludedDir('.vs', excludes)).toBe(true)
    expect(isExcludedDir('.VS', excludes)).toBe(true)
    expect(isExcludedDir('Library', excludes)).toBe(true)
    expect(isExcludedDir('temp', excludes)).toBe(true)
    expect(isExcludedDir('Scripts', excludes)).toBe(false)
  })

  it('排除项可配置', () => {
    expect(isExcludedDir('Assets', [])).toBe(false)
    expect(isExcludedDir('Assets', ['assets'])).toBe(true)
  })
})

describe('媒体导入目录清洗（DECISIONS #110）', () => {
  it('保留合法相对目录、清理首尾斜杠', async () => {
    const { normalizeMediaDir } = await import('@shared/workspace/types')
    expect(normalizeMediaDir('Assets/Images')).toBe('Assets/Images')
    expect(normalizeMediaDir('/res/img/')).toBe('res/img')
    expect(normalizeMediaDir('  ')).toBe('images')
  })

  it('拒绝绝对路径与 .. 越界，退回默认', async () => {
    const { normalizeMediaDir } = await import('@shared/workspace/types')
    expect(normalizeMediaDir('C:/Windows')).toBe('images')
    expect(normalizeMediaDir('../escape')).toBe('images')
    expect(normalizeMediaDir('a/../b')).toBe('images')
  })
})

describe('默认设置增量迁移（DECISIONS #128）', () => {
  it('旧设置补齐 .vs 与媒体白名单，保留用户自定义与已有配置', () => {
    const legacy: WorkspaceSettings = {
      includeGlobs: ['*.codingdoc', '*.js', '*.cs', '*.json', '*.md'],
      excludeDirs: ['.git', 'node_modules', 'CustomCache'],
      mediaDir: 'Assets/Images'
    }
    const migrated = migrateWorkspaceSettings(legacy, 1)
    expect(migrated.settingsVersion).toBe(SETTINGS_DEFAULTS_VERSION)
    expect(migrated.mediaDir).toBe('Assets/Images')
    expect(migrated.includeGlobs).toEqual([
      '*.codingdoc', '*.js', '*.cs', '*.json', '*.md', ...MEDIA_INCLUDE_GLOBS, '*.ts'
    ])
    expect(migrated.excludeDirs).toContain('.vs')
    expect(migrated.excludeDirs).toContain('CustomCache')
    expect(migrated.excludeDirs).toContain('.git')
  })

  it('v2 配置增量补 *.ts，不重复追加媒体 glob（DECISIONS #153）', () => {
    const v2: WorkspaceSettings = {
      includeGlobs: ['*.codingdoc', '*.js', '*.cs', '*.json', ...MEDIA_INCLUDE_GLOBS],
      excludeDirs: [...DEFAULT_WORKSPACE_SETTINGS.excludeDirs],
      mediaDir: 'images'
    }
    const migrated = migrateWorkspaceSettings(v2, 2)
    expect(migrated.settingsVersion).toBe(3)
    expect(migrated.includeGlobs).toEqual([
      '*.codingdoc', '*.js', '*.cs', '*.json', ...MEDIA_INCLUDE_GLOBS, '*.ts'
    ])
  })

  it('已是当前版本则不重复追加', () => {
    const current = { ...DEFAULT_WORKSPACE_SETTINGS }
    expect(migrateWorkspaceSettings(current, SETTINGS_DEFAULTS_VERSION)).toEqual(current)
  })
})

describe('媒体类型识别（DECISIONS #138）', () => {
  it('按扩展名区分图片 / 音频 / 视频，大小写不敏感', () => {
    expect(mediaKindOf('Assets/hero.PNG')).toBe('img')
    expect(mediaKindOf('Assets/图.svg')).toBe('img')
    expect(mediaKindOf('Audio/bgm.mp3')).toBe('audio')
    expect(mediaKindOf('Video/demo.webm')).toBe('video')
    expect(mediaKindOf('Scripts/Config.js')).toBeNull()
    expect(mediaKindOf('README')).toBeNull()
  })
})
