# CodingDoc Editor

独立桌面编辑器：打开 `.codingdoc` 纯文本文件，提供「源代码模式 / 编辑模式 / 阅读模式」三视图，
把自定义标签渲染成可编辑控件，用户改完保存后，把改动**精确同步回真实 JS / C# 源文件**。

- 当前版本：**v0.1.1**（`0.1.x` 只做小修小补、功能不变；较大变动从 `0.2.x` 起）
- 仓库地址：GitHub [sicklefeather/coding-doc-editor](https://github.com/sicklefeather/coding-doc-editor) ｜ Gitee [x_aop_ng/coding-doc-editor](https://gitee.com/x_aop_ng/coding-doc-editor)
- 需求（做什么）：[需求文档](./docs/需求文档/需求文档.md)
- **读 / 改 .codingdoc 前先看**：[标签速查：源码 ↔ 显示](#tag-cheatsheet) —— 源码标签 ↔ 界面实际显示的映射（本文件下方，AI 尤其要看）
- **需求来源与取舍（改代码前先看）**：[docs/需求文档/需求来源与取舍.md](./docs/需求文档/需求来源与取舍.md)
- 功能设计（怎么实现，代码照此实施）：[功能设计文档](./docs/功能设计文档.md)
- 未完成 / 已知问题：[docs/待办事项.md](./docs/待办事项.md)
- 设计决定记录：[docs/DECISIONS.md](./docs/DECISIONS.md)

---

## 快速开始

```bash
cd coding-doc-editor
npm install

npm run dev      # 开发模式：开窗口（Vite HMR + Electron）
npm run build    # 类型检查 + 构建 + 打包 → release/CodingDoc-0.1.1-setup.exe
npm test         # 单元测试 / 集成测试（引擎 + IPC 服务 + 目录扫描 + 布局状态机 + 大纲 + 编辑引擎 + 渲染）
npm run e2e      # 端到端冒烟：真实 Electron，跑「新建→落盘→打开→探测」「改值→写回」「两个文档→分屏→重启恢复」「编辑模式加粗→保存→阅读只读」
```

> 若 shell 里设置了 `ELECTRON_RUN_AS_NODE=1`（部分 IDE / 助手终端会设），Electron 会退化成 Node 而开不了窗口。
> 此时用 `env -u ELECTRON_RUN_AS_NODE npm run dev` 启动。

演示：用 `npm run dev` 从菜单「文件 ▸ 新建文档…」（`Ctrl+N`）新建一份文档，
或用「打开文档…」打开 `samples/demo-project/docs/demo.codingdoc`；
弹窗里会探测到 `DemoProject.csproj` 所在目录，确认后切到「编辑模式」即可改数值 / 排版并写回。


<a id="tag-cheatsheet"></a>

## 标签速查：源码 ↔ 显示（读改 .codingdoc 前先看）

> **这一章是源码 ↔ 显示的速查手册**（尤其给 AI 看），不是产品需求。它回答一个问题：`.codingdoc` 里的一行**原始文本**，在编辑器界面上**实际长什么样、能怎么改、改了写到哪里**。
> 当你要修改 `.codingdoc` 文档、或理解用户描述的界面现象时，先查这里，把「源码标签」翻译成「用户看到的东西」，避免把标签当成普通 HTML、或改错地方。
>
> 产品需求见[《需求文档》](./docs/需求文档/需求文档.md)，需求来源与取舍见[《需求来源与取舍》](./docs/需求文档/需求来源与取舍.md)，实现细节见[《功能设计文档》](./docs/功能设计文档.md)，决策论证见 [DECISIONS.md](./docs/DECISIONS.md)。

---

### 0. 三条必须先记住的规则

1. **`.codingdoc` 不是 HTML，是自有标签语法**：小写标签、属性双引号、必须闭合、自闭合写 `<tag ... />`。整体是「标签树 + 文本节点」。浏览器不会直接渲染它，是本应用解析后再渲染。
2. **三种模式看到的东西不同**：
   - **源代码模式**：看到的就是下面的原始文本，标签可见，可直接改；
   - **编辑模式**：标签变成控件，策划/程序员在这里改数值、填表、编辑正文，**所有写回都发生在这个模式**；
   - **阅读模式**：和编辑模式显示相同，但全部只读，不写回。
3. **「编辑控件里改属性」和「改文本/数值」写到不同地方**：
   - 改标签属性（name/path/lang/readwrite 等）→ 写回 **`.codingdoc` 里的标签**；
   - 改数值/正文/表格 → 保存时写回**真实的 JS / C# 源文件**或导出 JSON。
   这个区分是理解一切现象的关键。

---

### 1. 排版类标签（源码 ↔ 显示）

| 源码 | 编辑 / 阅读模式显示 | 可编辑？| 备注 |
| --- | --- | --- | --- |
| `<h1>标题</h1>` ~ `<h6>` | 对应级别的标题文字 | 编辑模式可改文字 | 六级标题，工具栏 H1~H6 按钮 |
| `<p>正文</p>` | 一个可编辑段落 | 编辑模式可直接改文字、回车分段 | 含关联胶囊时仍可编辑（#86） |
| `<ul> / <ol>` + `<li>` | 无序 / 有序列表，屏幕上的圆点 / 数字列表项 | 编辑模式可改每项文字 | 可嵌套 |
| `<txt bold="1">加粗</txt>` | 加粗文字 | 随所在段落编辑 | 行内样式标签，属性：`bold` `italic` `underline` `strike` `color` `bg` `size` `font` |
| `<txt color="#d93025">红</txt>` | 红色文字 | 同上 | `color`/`bg` 支持 `$变量` > 命名色 > 色值 |
| `<code inline="1">代码</code>` | 行内代码小片段（等宽字、浅灰底） | 编辑模式可切换行内代码 | 不与源码联动 |
| `<code lang="c#"><![CDATA[ ... ]]></code>` | 带语法高亮的代码块 | **不可在编辑模式改**，需在源代码模式 / 外部 IDE 改 | 纯展示，不写回任何文件；内部是原文（CDATA / raw-text） |
| `<a href="...">链接</a>` | 可点击的超链接 | 阅读模式可点 | 多由 Markdown 粘贴 / 导入转换产生 |
| `<quote>引用</quote>` | 引用块（左侧竖条的引用样式） | 随段落 | 多由 Markdown 转换产生 |

> **重要**：常规文档里，普通正文就是 `<p>` 里的裸文本；`<txt>` 只包需要特殊样式的片段，不是每段都要包。

---

### 2. 代码关联类标签（最容易看错的一组）

这类标签是「文档里引用真实代码」的锚点，**必须自闭合**。用户看到的不是标签本身，而是渲染出的卡片 / 胶囊 / 代码视图。

#### 2.1 `linkfield` —— 关联一个字段 / 常量 / 属性（行内胶囊）

```xml
<p>初始最大生命：<linkfield readwrite="rw" name="MyProject.GameConfig.MaxHp" lang="c#" /></p>
<p>小游戏最大生命：<linkfield readwrite="rw" path="Scripts/Config.js" name="Config.MaxHp" lang="js" /></p>
```

**显示**：嵌在正文里的一枚浅蓝色**行内胶囊**，显示该字段的当前值（如 `100`）；鼠标悬停弹出**悬浮信息卡**（显示属性、类型、解析状态、当前值）。

| 属性 | 含义 | AI 修改时要点 |
| --- | --- | --- |
| `name` | C# 用全限定名 `命名空间.类型.成员`；JS 用导出名（如 `Config.MaxHp`） | C# **不要写 path**；JS 用 `name="default"` 表示 `export default` |
| `path` | 仅 JS 用，相对项目根 | C# 场景不要加 |
| `lang` | `c#` 或 `js` | 决定定位方式与类型显示 |
| `readwrite` | `r` 只读（默认）、`rw` 读写 | `rw` 才能改值写回源码；`r` 胶囊只读 |

**能改什么**：
- 编辑模式胶囊里直接改**值**（rw 且简单字面量）→ 保存写回 JS/C# 源码的那一行；
- 悬浮卡里改 `name`/`path`/`lang`/`readwrite` → 写回 **`.codingdoc` 标签属性**；
- 光标可停在胶囊左右两侧，胶囊是「不可编辑原子」（占 1 个光标位置）。

**特殊状态**：值显示「解析中…」= C# 符号表后台扫描未完成（只读占位，稍后自动刷新）；「未找到」= 定位不到符号（不阻塞）。

#### 2.2 `linkfile` —— 关联整个文件（块级代码视图）

```xml
<linkfile readwrite="rw" path="Scripts/Player.js" lang="js" />
```

**显示**：一个**块级卡片**，头部是 `linkfile` 标签 + path + `读写/只读` 徽章，下面是该文件的 Monaco 代码视图。

- `rw`：编辑模式可直接改代码，保存时**整文件覆盖**回去；
- `r`：只读展示；
- 编辑模式头部可直接改 `path` / `lang`（改的是 `.codingdoc` 的属性，改 path 会立刻重新读文件）。

#### 2.3 `linkclass` / `linkstruct` / `linkenum` —— 关联类 / 结构体 / 枚举（仅 C#）

```xml
<linkclass name="MyProject.Player" lang="c#" readwrite="r" />
<linkstruct name="Todo.Item" lang="c#" />
<linkenum name="MyProject.Direction" lang="c#" />
```

**显示**：和 linkfile 类似的**块级卡片**，头部是标签名 + 解析到的名字 + 类型/文件说明 + 读写徽章，下面是该声明的源码片段。靠 C# 符号表按 `name` 全限定名定位，**不写 path**。

- 写回区间是「含修饰符的声明到右花括号」，只替换那一段；
- C# 符号表扫描中时显示全限定名 +「解析中」，只读。

#### 2.4 关联标签的共性

- 所有关联元素都带 `readwrite`：`r` 只读、`rw` 读写；阅读模式一律只读；
- `path` 一律相对**项目根**，项目根不写进文档（存编辑器本地缓存）；
- 「关联卡片里的代码 / 数值」和「`.codingdoc` 里的标签属性」是两个不同的修改目标，别混。

---

### 3. 表格与数值配置类标签

#### 3.1 `datadef` —— 数据结构定义（DSL 代码块）

```xml
<datadef name="Item" lang="c#">
// 物品数据结构
string id(control="combo", source="本Mod=data:items.id", allowCustom=true); // ID
string name;
int price;
string rarity(control="select", options="common,rare,epic");
image icon(base="Assets/Resources", keepExt=false);
</datadef>
```

**显示**：一个带 `datadef` 标签的 **Monaco 代码编辑器块**，字段声明有语法高亮 / 补全 / 实时校验；有错误时下方列出可点「跳到该行」。

- 内容是 **DSL 原文**（raw-text），里面的 `//` 注释、`List<int>` 不是标签，按原文处理；
- `lang` 决定可用字段类型：C# 有 `int/long/float/double/decimal/enum:X`，JS 只有 `number/bool/string`/资源类型；
- `locked="1"` 整段锁定，编辑模式可临时解锁；
- 字段选项常见：`control`（combo/select）、`source`、`options`、`allowCustom`、`base`、`keepExt`。

#### 3.2 `data` —— 数据表（可视化表格）

```xml
<data class="Item" name="items" readwrite="rw" lang="c#">
| id    | name | price | rarity | icon           |
| ----- | ---- | ----- | ------ | -------------- |
| it_1  | 木剑 | 10    | common | Icons/wood.png |
| it_2  | 铁剑 | 50    | rare   | Icons/iron.png |
</data>
```

**显示**：一个**可视化表格**——表头是 datadef 里定义的字段，单元格是按字段类型渲染的输入框 / 下拉 / 资源选择器。表头有 `data` 标签、`class`、行数、`读写/只读` 徽章、导出路径输入框、导出 / 全屏 / 展开按钮。

- `class` 指向 datadef 的 `name`，表头要与字段一一对应；
- 单元格改动 → 保存时写回这段 Markdown 表格原文；
- 超过 10 行默认折叠（点「展开全部 N 行」展开）；可全屏查看（Esc 退出），都只影响显示；
- 顶部 `path` 是导出路径，点「导出」生成 JSON。

#### 3.2.1 `table` —— 普通富文本表格（不是数值表）

```xml
<table>
  <tr><th>方案</th><th>优点</th></tr>
  <tr><td>A</td><td><txt bold="1">快</txt>、<code inline="1">x86</code></td></tr>
  <tr><td>B</td><td>值：<linkfield name="A.B" lang="c#" readwrite="rw" /> <img path="icons/a.png" /></td></tr>
</table>
```

**显示**：一个普通可视化表格，用于需求说明里的对比表 / 说明表。表头信息条显示 `table` 标签、行列数与「全屏」按钮（阅读 / 编辑都可全屏看大表、Esc 退出）；编辑模式**右键单元格**弹出菜单（上/下插入行、左/右插入列、上/下移行、左/右移列、删除该行/列/该表格），所有行列操作都在这里。

- **单元格是富文本**：和正文段落用同一套行内元素——`<txt>`（加粗 / 颜色 / 字号等）、`<code inline="1">`、`<linkfield>` 胶囊、`<img>` 图片都能放，编辑模式可直接改文字。
- **与 `<data>` 的关键区别**：`table` 不绑定 datadef、不做类型控件 / 候选、**不参与导出、不写回代码文件**——只改 `.codingdoc` 自身文本。`<data>` 是数值配置表，要写回源码 / 导出 JSON。
- 结构固定为 `table > tr > th/td`；不要写 Markdown 管道表格（`| --- |`），那不是本标签的语法。

#### 3.3 `exportscript` —— 导出转换脚本

```xml
<exportscript>
// transform(input) 返回要导出的对象
</exportscript>
```

**显示**：一个带 `exportscript` 标签的 **Monaco JS 编辑器块**（语法高亮、括号匹配、语义校验）。

- 脚本在隔离运行时执行（无 DOM / 网络 / 文件访问）；
- 只有需要自定义导出逻辑时才写，简单情况 `data` 直转即可。

---

### 4. 流程图与媒体类标签

#### 4.1 `flow` —— 结构化流程图

```xml
<flow name="Flow1" nodetype="Node" path="Data/flow.json" lang="c#">
{
  "nodes": [],
  "edges": []
}
</flow>
```

**显示**：一块**流程图缩略图**（SVG）+ 头部 `flow` 标签、导出路径输入框、「打开画布」/「导出」按钮。

- 编辑模式点「打开画布」进入 Vue Flow 全屏画布（拖节点、连线、缩放、平移）+ 右侧 inspector；阅读模式只有缩略图、不能打开；
- 内部是**独立的 JSON 原文**（raw-text），节点/边字段由 `datadef` 定义；数字保留原始字面量以保证精度；
- 导出结构化 JSON，不只存 PNG。

#### 4.2 `img` / `audio` / `video` —— 媒体

```xml
<img path="Images/hero.png" width="320" align="right" caption="主角立绘" />
<audio path="audio/bgm.mp3" controls="1" />
<video path="video/intro.mp4" width="480" controls="1" />
```

**显示**：按路径内联展示的真实媒体——图片按 `width`/`height` 和 `align`（left/center/right）排版，`caption` 是图注；音频/视频带播放控件（`controls="1"`）。

- 路径相对项目根；文件不存在显示占位提示，不报错中断；
- 用 `app://resource` 协议加载，文件 mtime 变化自动刷新预览；
- xmind / drawio 文件不当结构化数据，只当图片展示或交给外部程序打开。

---

### 5. 属性速查（跨标签通用）

| 属性 | 出现于 | 作用 |
| --- | --- | --- |
| `readwrite` | 所有 `link*`、`data`、`flow` | `r` 只读 / `rw` 读写；默认 `r` |
| `lang` | 所有 `link*`、`datadef`、`data`、`flow`、`code` | `c#` / `js`（代码块可其它语言名） |
| `path` | `linkfile`、JS `linkfield`、`img/audio/video`、导出相关 | 相对项目根的路径；C# 关联不写 |
| `name` | `linkfield`/`linkclass`/`linkstruct`/`linkenum`、`datadef`、`data` | 符号定位名 / 结构名 / 表名 |
| `class` | `data` | 指向 datadef 的 name |
| `locked` | `datadef`、`data` | `1` 锁定防误改，编辑模式可临时解锁 |
| `bold`/`italic`/`underline`/`strike`/`color`/`bg`/`size`/`font` | `txt` | 行内样式 |
| `inline` | `code` | `1` 表示为行内代码而非代码块 |
| `width`/`height`/`align`/`caption`/`controls` | 媒体 | 显示尺寸 / 对齐 / 图注 / 播放控件 |

> 解析器只认[《需求文档》](./docs/需求文档/需求文档.md)定义的标签与属性。未知标签不会被静默丢弃，而是在界面显示成「未知标签 … 已按原文保留」的提示块。

---

### 6. AI 改文档时的高频坑

1. **别把 `<txt>` 当成必须的包浆**：普通文字直接写在 `<p>` 里即可；只有需要样式才用 `<txt>` 包。
2. **C# 关联别写 `path`**：`linkfield`/`linkclass` 等 C# 标签用 `name` 全限定名靠符号表定位；写 `path` 是 JS 的用法。
3. **改属性 ≠ 改值**：悬浮卡里改 `name`/`rw` 等是改 `.codingdoc` 文本；改胶囊里的数值是改 JS/C# 源文件。用户说「改关联指向哪个字段」通常是前者。
4. **`code` / `datadef` / `data` / `flow` / `exportscript` 内部是原文（raw-text）**：里面的 `<`、`//`、`List<int>` 等不是标签，别当 XML 去解析或转义；代码块内容用 CDATA 包。
5. **自闭合标签写法**：关联标签、媒体标签必须 `<tag ... />`；写不成对标签会导致解析诊断报错。
6. **文本转义**：正文里的 `&` / `<` 写回时会转义（`&amp;` / `&lt;`），渲染时解转义；看到源码里的转义实体不要以为是 bug。
7. **含 linkfield 的段落是可编辑块**（#86）：胶囊是行内原子，光标可停两侧、回车分段按光标左右落点、块首 Backspace 可并到上一段——这些是刻意设计，见《需求来源与取舍》24~24d。
8. **项目根不入文档**：所有 `path` 相对项目根，根由编辑器本地缓存，不要往 `.codingdoc` 里写绝对路径或根路径。

---

### 7. 一个完整的最小文档范例

把下面这段存成 `xxx.codingdoc` 打开，就能看到绝大多数标签的实际效果（对应 `src/main/templates/blank.codingdoc`）：

```xml
<h1>未命名文档</h1>
<p>这是需求说明，也是能写回代码的数值配置。</p>

<h2>一、关联字段</h2>
<p>C# 全限定名（不写 path）：<linkfield readwrite="rw" name="MyProject.GameConfig.MaxHp" lang="c#" /></p>
<p>JS 用 path + 导出名：<linkfield readwrite="rw" path="Scripts/Config.js" name="Config.MaxHp" lang="js" /></p>

<h2>二、数据结构与数据表</h2>
<datadef name="Item" lang="c#">
string id;
string name;
int price;
</datadef>
<data class="Item" name="items" readwrite="rw" lang="c#">
| id    | name | price |
| ----- | ---- | ----- |
| it_1  | 木剑 | 10    |
</data>

<h2>三、其它</h2>
<p>行内样式：<txt bold="1">加粗</txt>、<txt color="#e5484d">红色</txt>、<code inline="1">行内代码</code></p>
<img path="Images/icon.png" width="200" caption="图标" />
```

---

## 目录结构（对应任务书「三、架构」三层）

```
coding-doc-editor/
├─ src/main/                 # 主进程（Node）：文件读写、项目根探测与弹窗、写回、缓存
│  ├─ index.ts               #   窗口 / app:// 协议 / 关闭拦截
│  ├─ ipc.ts                 #   最小 API 的 IPC 实现
│  ├─ rootDialog.ts          #   「选择项目根目录」模态窗口
│  ├─ menu.ts                #   应用菜单（只发动作给渲染进程）
│  ├─ store.ts               #   electron-store 单例（项目根缓存 / 设置 / UI 状态）
│  ├─ newDocument.ts         #   新建文档：模板落盘 + 覆盖确认
│  ├─ workspace/tree.ts      #   资源管理器目录扫描（glob 白名单 + 排除目录）
│  ├─ templates/blank.codingdoc  # 基础模板（`?raw` 打进产物）
│  ├─ fsx.ts                 #   UTF-8 读取 + 原子写入
│  ├─ project/               #   探测 / 缓存 / 确认服务
│  └─ links/                 #   符号扫描 + 关联读取与写回
├─ src/preload/index.ts      # contextBridge 暴露的最小 API（无 nodeIntegration）
├─ src/renderer/             # 渲染进程（Chromium + Vue 3 + TS）
│  └─ src/
│     ├─ App.vue             #   工具栏 + 活动栏 + 侧边栏 + 编辑器组 + 状态栏
│     ├─ stores/workspace.ts #   工作区：标签 / 组布局 / 侧边栏 / 资源管理器 / 持久化
│     ├─ stores/doc.ts       #   单个文档会话（模式 / 编辑历史 / 唯一可信来源 = 磁盘 + 待写区）
│     ├─ dom/caret.ts        #   浏览器选区 ↔ 块内文本偏移
│     ├─ components/         #   NodeView、EditableBlock、EditToolbar、LinkFileBlock、Monaco 封装
│     ├─ components/workspace/ #  活动栏、资源管理器树、大纲、编辑器组、代码标签
│     ├─ RootDialog.vue      #   项目根确认弹窗页面
│     └─ monaco.ts           #   Monaco 初始化 + 只读高亮
├─ src/shared/               # 共享核心引擎（TS，被主进程与渲染进程共同引用）
│  ├─ doc/                   #   标签解析器 / 序列化 / 关联提取 / 大纲 / 编辑引擎 / 插入骨架
│  ├─ code/                  #   JS / C# 轻量解析、符号表、字面量识别
│  ├─ workspace/             #   glob 白名单、路径工具、标签 / 组布局状态机
│  └─ sync/rewrite.ts        #   只替换初始值字面量的纯函数
├─ tests/                    # vitest：解析器 / C# 与 JS 定位写回 / 项目根 / 同步服务 / 新建 / 编辑引擎 / UI 渲染
├─ scripts/e2e-smoke.mjs     # 真实 Electron 端到端验证（CDP 驱动）
└─ samples/demo-project/     # 可直接打开演示的 Unity/小游戏式示例项目
```

依赖均为宽松协议：Electron(MIT)、Vue(MIT)、Monaco(MIT)、Vue Flow(MIT)、electron-store(MIT)、electron-vite/electron-builder(MIT)、vitest(MIT)。

---

## 已实现（阶段 0 ~ 8）

### 阶段 0 工程骨架
- Electron + Vue 3 + TypeScript（Composition API / `<script setup>`）、electron-vite 构建、electron-builder 打包；
- 主进程 / preload / 渲染进程 / 共享核心引擎四块拆分，渲染进程不碰 `fs`，只走 preload 最小 API；
- `npm run dev` 开窗口；`npm run build` 产物：`release/CodingDoc-0.1.1-setup.exe`。

### 阶段 1 文档与项目根
- **新建文档（任务书 6.1）**：菜单「文件 ▸ 新建文档…」（`Ctrl+N`）→ 系统保存对话框选目录 + 文件名
  （默认 `未命名.codingdoc`，限 `.codingdoc`）→ **立即把基础模板写到磁盘** → 按打开流程加载它并走项目根探测 / 弹窗 / 缓存；
  - 目标已存在时**覆盖前二次确认**，取消则整个流程中止、磁盘不动；
  - 写入用原子写，失败显式报错且**不留空文件**（已有文件也保持原样）；
  - 不引入「未命名草稿 / 内存文档」状态，不做「另存为」；
  - 模板是随应用打包的静态资源（`?raw` 内联），含 `<h1>` / `<p>` / `linkfield`（C# 与 JS 两种写法）/ `datadef` + `data` 骨架，
    占位符号找不到属正常。
- 打开 / 保存 `.codingdoc`（UTF-8）；
- 源代码模式（Monaco，标签可见）/ 阅读模式（渲染）随时切换；
- 项目根三机制（需求 4.3）：
  - 从文档所在目录**逐级向上**探测：工程文件（`*.sln` / `*.csproj` / `package.json` / `project.godot`）→ `.git` → 无候选；
  - 三种情况复用**同一个「选择项目根目录」弹窗**，只是预填值不同；探测只作建议，必须用户确认；
  - 确认结果写入编辑器本地缓存（electron-store，`%APPDATA%/coding-doc-editor/`），**不写进文档、不放进项目目录、不随 Git**；
  - 取消 / 未选择 → 以文档所在目录兜底并在状态栏提示；缓存失效 → 视为无缓存，重新探测确认；
  - 每次打开只校验「缓存键是否对得上 + 项目根是否还有效」，不用单独判断谁移动了（需求 4.3.5）。

### 阶段 2 MVP 同步闭环
- 排版标签渲染：`p` / `h1`~`h6` / `ul` / `ol` / `li` / `code`（代码块按原文处理、CDATA 支持、语法高亮）；
- `linkfile`：`rw` 可编辑、保存时**整文件覆盖**；`r` 只读不写回；
  在正文里打字只会改变节点偏移，关联结果会同步迁移到新偏移，**代码块不会折叠 / 不会无谓重读**；
  编辑模式块头部可直接改 `path` / `lang`（写回 `.codingdoc` 标签属性并立即重定位），阅读模式只展示路径；
- `linkfield`：C# 用**全限定名**（不写 `path`，靠扫描项目内 `.cs` 建符号表定位）、JS 用 **`path` + `name`**；
  写回**只替换 `=` 右侧的初始值字面量**，其他成员 / 方法体 / 注释 / 空格换行一个字节都不动；
  - 支持整型/浮点、布尔、字符串（保留原引号并转义）、枚举成员与常量引用；
  - 初始值是表达式 / 方法调用 / 多行对象 → **只读**并提示到 IDE 修改；
  - 同一行多个字段（`int a = 1, b = 2;`）精确落到目标字段；
  - 写回前校验类型、检测外部修改冲突（mtime），原子写入，失败不留半成品；
- 手动保存：编辑只进内存待写区，点「保存」才写盘 + 写回；关闭窗口 / 切换文档时有未保存提醒（保存 / 丢弃 / 取消）；
- 基本错误提示：目标不存在、属性缺失（JS 缺 `path`）、类型不匹配、路径越出项目根，均给出明确文案，不静默失败。

> 一点取舍：MVP 的 C# 符号表是**同步扫描**（任务书五明确允许），后台扫描 + 「解析中」降级留给阶段 3。

### 阶段 2.5 工作区界面（需求 4.8）
- **活动栏 + 侧边栏**：资源管理器 / 大纲两个按钮，点当前项再点一次折叠侧边栏；宽度可拖拽，
  活动按钮 / 宽度 / 折叠状态存本地缓存，重启恢复；
- **资源管理器**：主进程按文件夹扫描后回传文件树（渲染进程不碰 fs）；
  - 顶层节点 = 已确认的项目根（否则退回文档 / 代码文件所在目录），该节点异色 + 「项目根」徽标，普通文件夹不冒充项目根；
  - 显示所有 `.codingdoc` + 命中编辑器级 glob 白名单的文件（默认 `*.codingdoc` / `*.js` / `*.cs` / `*.json`），
    排除 `.git` / `node_modules` / `dist` / `out` / `bin` / `obj` / `.vscode` / `.idea` / `Library` / `Temp`，都能在侧边栏设置里改；
  - 文件夹在前、文件在后，同类按名称排序（大小写不敏感）；提供手动刷新；
  - `.codingdoc` 点击走既有打开流程；其他白名单文件用 Monaco **只读**打开；
- **大纲**：只跟随全局活动的 `.codingdoc`，列出 `h1`~`h6` 并层级折叠；点击跳转（阅读模式滚动并高亮当前标题，源代码模式定位到行）；
  切换标签随之切换，代码标签显示空状态；
- **编辑器标签与组**：同组拖拽排序；拖到组的上 / 下 / 左 / 右边缘拆成新组（本阶段上限 2 组）；拖回另一组中间移动 / 合并；
  每组建自己的标签顺序与活动标签，全局活动组跟随最近点击；未保存标记与关闭提醒沿用既有规则，
  **关闭窗口时把所有未保存文档汇总成一次提醒**；
- **持久化**：标签 / 组布局 / 活动标签 / 侧边栏状态存 electron-store，重启按缓存恢复（只存 UI，不存文档内容）；
- 命令行 / 关联启动传入的文件（`codingdoc.exe a.codingdoc b.codingdoc`）会打开成标签。


### 阶段 2.6 编辑模式（需求 4.1 / 4.9）
- **三模式**：源代码（Monaco，标签可见）/ 编辑（Typora 式）/ 阅读（纯只读）；
  阅读模式不再接受任何数值、文本、结构修改，也不会产生写回（`linkfield` 只展示值、`linkfile` 的 Monaco 强制只读）；
- **编辑模式**复用同一套渲染组件：段落 / 标题 / 列表项换成 `contenteditable` 块，
  顶部工具栏提供行内样式（加粗 / 斜体 / 下划线 / 删除线 / 颜色 / 背景色 / 字号 / 字体，对应 `<txt>` 属性）、
  块级操作（`h1`~`h6` **六级齐全** / 无序 / 有序列表 / 普通段落 / 代码块）、行内代码（`<code inline="1">`，见 5.4.1）
  以及撤销 / 重做 / 保存；撤销与重做同时支持 `Ctrl/Cmd+Z`、`Ctrl/Cmd+Shift+Z`、`Ctrl+Y`，与按钮共用一个栈；
- 可编辑块**不加聚焦装饰**（没有左侧蓝色竖条），回车分段后的空行也**不显示「输入文本…」占位**（只保留行高，仍可点进去输入）；
- **插入菜单**按「排版 / 关联 / 数据 / 媒体 / 其他」插入 `linkfile` / `linkclass` / `linkstruct` / `linkenum` / `linkfield`、
  `datadef` / `data` / `table`（普通静态表格，不绑 datadef、不导出）、`img` / `audio` / `video`、`flow` / `exportscript` 的骨架（带最小合法属性与占位值），
  关联找不到按 7.5 提示、不阻塞编辑；
- **`linkfield` 行内胶囊 + 悬浮信息卡**（需求 5.9.1）：胶囊是行内小圆角矩形（类似 Markdown 行内代码），
  内直接显示当前值；编辑模式下 `rw` + 简单字面量时就是输入框，`r` / 复杂表达式 / 未就绪时只读，阅读模式一律只读；
  悬停弹出信息卡，显示标签属性、**类型**（C# 按源码声明类型，JS 按输入推导）、解析到的符号与源文件、
  当前值、读写状态、未保存与加载 / 错误状态；
  编辑模式卡内可直接改 `name` / `path` / `lang` / `readwrite`，改的是**文档里的标签属性**（保存时才落盘），改完立即重新定位关联；
- **AST 才是真相**：输入、样式、分段、块级转换、插入都先改 AST 再序列化回 `.codingdoc`，
  只替换目标节点自己的区间（其余字节原样保留）；DOM 只是输入缓冲，绝不以「改完 DOM」当作已保存；
- **回车分段**按光标位置拆块（标题仍是同级标题、列表项仍是列表项、段内行内样式保留）；
  分段后方向键可以跨块移动光标（块首 `←` / `↑` 回上一段，块尾 `→` / `↓` 去下一段，上下尽量保持同一列）；
  分段产生的空行按 `Backspace` 即删掉该行、光标回到上一段末尾（非空块的块首仍不跨块合并）；
- 撤销 / 重做基于源码快照（连续输入合并为一步），只在编辑模式内使用；手动保存时机不变。


### 阶段 3 完整代码关联（需求 4.6.1 / 4.6.4 / 5.6~5.8 / 7.3~7.5）
- **`linkclass` / `linkstruct` / `linkenum`**：
  - C# 用全限定名 `name`（不写 `path`，靠符号表定位），JS `linkclass` 用 `path` + `name`（`export default` 写 `default`）；
  - 渲染为代码块（Monaco），编辑模式 `rw` 可改；保存时**只替换该符号的定义区间**（含 `public` 等修饰符到右花括号），其余字节不动；
  - `linkstruct` / `linkenum` 仅 C#，JS 用这两个标签会给出明确错误；
  - 种类不符（如 struct 写成 `linkenum`）报 `kind-mismatch`；找不到报 `symbol-not-found`，都只读不写回；
- **C# 符号表后台扫描（需求 4.6.4）**：打开文档 / 读关联不再阻塞；
  - 未就绪：四种关联（`linkclass` / `linkstruct` / `linkenum` / `linkfield`）返回 `pending` —— 显示声明里的全限定名 +「解析中」，
    **只读、不显示源码值、不参与写回**（写回时若仍未就绪返回 `not-ready`，绝不会用占位覆盖源码）；
  - 扫描完成：主进程推事件 `links:index-ready`，渲染进程自动重读受影响文档的关联，无需手动刷新或重开文档；
  - 「解析中」是临时加载态，不标红、不算错误；项目根变更会重新扫描并自动刷新；
- **冲突检测（需求 7.4）**：三种新标签的写回同样带 `expectedMtimeMs`，编辑期间源文件被外部改动则报 `conflict` 并跳过；
- **三模式边界不变**：后台扫描只更新展示与可编辑性；所有编辑与写回仍只在编辑模式发生，阅读模式一律只读。


### 阶段 4 自定义数据结构（需求 4.5.3 / 6.2~6.5 / 6.8）
- `datadef` / `data` 内容是 raw-text：DSL 注释、`List<int>`、`string[]` 不再被当标签解析；
- `datadef` 用 Monaco 纯代码编辑（高亮 / 按 lang 裁剪的类型与字段补全 / 实时校验与错误跳行）；类型按 lang 裁剪，数组 / 嵌套结构可声明但本期表格不填；切 lang 给出转换建议；
- `data` 渲染为可编辑 / 只读表格：表头与字段声明校验、按类型渲染勾选框 / 数字框 / 文本框 / 下拉 / combo / 资源选择；
- combo + source 支持 C# 静态类 / 枚举、JS 导出名 + sourcepath、`data:表.列`、`options` 四类来源，按标签分组、去重、失效降级；`data:` 候选随表格编辑实时更新，C# 源复用阶段 3 符号表与 `links:index-ready`；
- `locked="1"` 整体锁定结构定义 / 数据表，编辑模式可临时解锁（不写回文档），阅读模式始终只读。


### 阶段 5 数据导出（需求 4.5.3 / 6.7）
- `<data>` 按 datadef 字段直转 JSON：`{ 表名: [行对象] }`，只导出运行时字段；资源字段按 `base` / `keepExt` 转成字符串路径；
- 数字保留原始十进制文本：大整数 / decimal 用 RawNumber + 占位符序列化写出裸数字字面量，脚本里的 BigInt 同样展开；
- `<exportscript>` 内联 JS 在隔离 vm 运行 `transform(input)`，只返回数据、由导出器统一原子写盘；Monaco 提供高亮 / 补全 / 校验跳行；
- 导出路径 `path` 写在标签上、相对项目根；首次导出弹窗确认并写回属性；保存 `.codingdoc` 自动导出所有声明 path 的表与脚本；
- 产物附 `_source` 内容哈希，编辑器启动 / 命令行比对，过期显示提示；失败显式报错、不留半成品；
- 命令行：`codingdoc export <文档.codingdoc> [项目根]`（或 `npm run export -- <文档> [项目根]`）。


### 阶段 6 编辑器体验增强（需求 4.5.3 / 5.3.2）
- `<txt color/bg>` 支持 `$主题变量 > 命名色 > 色值`，内置 `$danger/$warn/$ok/$info/$accent` 与浅色 / 深色 / 自定义主题；主题配置存编辑器本地，不写进文档；未定义变量回退中性色并提示；
- 阅读模式与编辑模式共用同一套属性 → CSS 映射，切换主题全文即时生效；
- `exportscript` 在阶段 5 的语法高亮 / 补全 / 语法错误标红基础上，补齐不存在的表名 / 字段名语义校验，错误点击跳行；
- DSL 的四类补全与三类诊断逐项核对齐全，不重写既有能力；仍不做跳转定义与代码片段模板。


### 阶段 7 流程图（需求 8.2.2 ~ 8.2.5）
- `<flow>` 内嵌 JSON 按 raw-text 保存；`nodetype` / `edgetype` 指向 datadef，字段 / 控件 / 显示开关复用阶段 4 的 DSL；
- 编辑模式显示缩略图与打开入口，模态窗口用 Vue Flow 画布（拖拽 / 连线 / 缩放 / 平移）+ 右侧 inspector；`shownode` 控制画布标签、`showinspector` 控制表单字段；
- 应用写回只替换 `<flow>` 正文区间、进同一撤销栈；导出 JSON 含节点字段与连线条件，走阶段 5 的 `path` / `_source` / 原子写入机制；阅读模式只读缩略图；
- xmind / 思维导图不当结构化数据解析、不导出，只按媒体展示 / 外部程序打开。


### 阶段 8 外围能力（需求 5.0.4 / 5.10 / 8.1 / 8.2.6）
- `<img>/<audio>/<video>` 真实渲染，按属性控制像素 / 百分比尺寸、left/center/right 对齐与 caption；文件缺失显示占位提示；外部程序保存后按 mtime 刷新预览；
- 资源字段与 `linkfile` 右键「打开方式 ▸」两层菜单，外部程序在编辑器设置里配置（名称 / 命令 / `{path}` 参数模板 / 扩展名），支持系统默认打开；
- PNG tEXt / zTXt 与 SVG 内嵌数据识别 drawio，识别成功才显示顶层智能项，失败静默降级；
- 粘贴纯文本 Markdown 或导入 `.md` 时转成统一标签后入库；富文本粘贴不做自动转换；xmind 只展示 / 外部打开、不解析节点。

---

## 按需求边界明确不做

- xmind 内部格式不解析、不导出；更多语言、多人协同不在功能规格内。
- 富文本粘贴不自动转标签（需求 4.9 边界）；媒体不支持拖拽调整 / 浮动 / 绝对定位。

Vue Flow（MIT）已用于阶段 7 画布，默认署名保留。

---

## 已知限制

- `linkfield` 的 JS 侧支持「导出对象成员」与「`export const` 常量」；`class` 静态字段暂不支持（会明确报「找不到导出符号」，不会误改）；
- C# 轻量解析覆盖常见声明形态；`#region`、原始字符串等已做跳过处理，但极复杂表达式一律标只读；
- 冲突检测用 mtime 精确比较，未做内容哈希（阶段 3 增强）；
- **数据结构**：DSL 可声明数组 / 嵌套结构，但本期数据表不填这些列；资源选择会返回相对项目根的完整路径与相对 base 的显示值，不移动磁盘文件；
  `combo` 的代码候选项来自当前项目根，外部原版项目路径配置属阶段 6 之前的本地配置、尚未实现；
- 生产环境未启用 CSP（Monaco 会注入内联样式，贸然收紧有风险），见 docs/DECISIONS.md；
- **工作区**：本阶段最多 2 个编辑器组（任务书 6.2）；资源管理器不监听文件变化，需要时点「刷新」；
  代码 / 数据标签是只读视图，改动仍只能通过 .codingdoc 的关联标签完成；
  目录树只显示「递归包含可显示文件」的目录（空目录不铺出来，见 DECISIONS #23）。
- **符号表**：每个项目根只扫一次，保存写回后不清空（写回不改符号名）；**新增 `.cs` 文件需要重开应用或切换项目根后才会被扫到**。
- **编辑模式**：只对「纯行内内容的段落 / 标题 / 列表项」做可视化编辑；`linkfield` 胶囊作为不可编辑的**行内原子**嵌入段落，
  同一段里的普通文字可正常编辑、光标可停在胶囊左右（胶囊占 1 个光标位置，见 DECISIONS #86、#87）。
  嵌套列表的块仍按只读渲染。普通代码块内容不在编辑模式内改（走源代码模式 / 外部 IDE），
  块首 Backspace 会把当前块并入上一块（含胶囊块，见 DECISIONS #89）；Shift+Enter 不插入软换行、Tab 不做列表缩进（见 DECISIONS #39）。

---

## 打包排错

`npm run build` 会先清空 `release/win-unpacked`。若该目录里的文件被外部程序（杀毒扫描、预览器、上次启动的应用）占用，
electron-builder 会报 `The process cannot access the file ... app.asar`。此时关掉占用程序（或重启）后删掉 `release/` 重新打包即可。
`out/` 与 `release/` 都是可再生产物，删掉不影响源码。
