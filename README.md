# CodingDoc Editor

独立桌面编辑器：打开 `.codingdoc` 纯文本文件，提供「源代码模式 / 编辑模式 / 阅读模式」三视图，
把自定义标签渲染成可编辑控件，用户改完保存后，把改动**精确同步回真实 JS / TS / C# 源文件**。

- 当前版本：**v0.2.0**（`0.1.x` 已冻结于 `v0.1.5`；`0.2.x` 起按新版本文档实施）
- 主题：工具栏「主题」下拉切浅色 / 深色，整个界面（含源码编辑器）跟随切换；无自定义主题（见 DECISIONS #121）
- 仓库地址：GitHub [sicklefeather/coding-doc-editor](https://github.com/sicklefeather/coding-doc-editor) ｜ Gitee [x_aop_ng/coding-doc-editor](https://gitee.com/x_aop_ng/coding-doc-editor)
- 需求（做什么）：[0.2 需求文档](./docs/0.2/需求文档.md)（0.1 线已冻结：[0.1 需求文档](./docs/需求文档/需求文档.md)）
- **读 / 改 .codingdoc 前先看**：[标签速查：源码 ↔ 显示](#tag-cheatsheet) —— 源码标签 ↔ 界面实际显示的映射（本文件下方，AI 尤其要看）
- **需求来源与取舍（改代码前先看）**：[docs/需求文档/需求来源与取舍.md](./docs/需求文档/需求来源与取舍.md)（0.1 线索引；0.2 变更见 0.2 需求文档与 DECISIONS #142）
- 功能设计（怎么实现，代码照此实施）：[0.2 功能设计文档](./docs/0.2/功能设计文档.md)（0.1 线：[0.1 功能设计文档](./docs/功能设计文档.md)）
- 未完成 / 已知问题：[docs/待办事项.md](./docs/待办事项.md)
- 设计决定记录：[docs/DECISIONS.md](./docs/DECISIONS.md)

---

## 快速开始

```bash
cd coding-doc-editor
npm install

npm run dev      # 开发模式：开窗口（Vite HMR + Electron）
npm run build    # 类型检查 + 构建 + 打包 → release/CodingDoc-0.2.0-setup.exe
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
> 产品需求见[《0.2 需求文档》](./docs/0.2/需求文档.md)，历史需求来源与取舍见[《需求来源与取舍》](./docs/需求文档/需求来源与取舍.md)，实现细节见[《0.2 功能设计文档》](./docs/0.2/功能设计文档.md)，决策论证见 [DECISIONS.md](./docs/DECISIONS.md)。

---

### 0. 三条必须先记住的规则

1. **`.codingdoc` 不是 HTML，是自有标签语法**：小写标签、属性双引号、必须闭合、自闭合写 `<tag ... />`。整体是「标签树 + 文本节点」。浏览器不会直接渲染它，是本应用解析后再渲染。
2. **三种模式看到的东西不同**：
   - **源代码模式**：看到的就是下面的原始文本，标签可见，可直接改；
   - **编辑模式**：标签变成控件，策划/程序员在这里改数值、填表、编辑正文，**所有写回都发生在这个模式**；
   - **阅读模式**：和编辑模式显示相同，但全部只读，不写回。
3. **「编辑控件里改属性」和「改文本/数值」写到不同地方**：
   - 改标签属性（name/path/lang/readwrite 等）→ 写回 **`.codingdoc` 里的标签**；
   - 改数值/正文/表格 → 保存时写回**真实的 JS / TS / C# 源文件**或导出 JSON。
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

下面所有示例都基于同一个项目根（所有 `path` 相对它，项目根本身不写进文档）：

```text
项目根/
├─ docs/demo.codingdoc          ← 下面的 .codingdoc 片段都在这个文件里
├─ Scripts/GameConfig.cs        ← C# 数值配置
├─ Scripts/Player.cs            ← C# 类 / 枚举
├─ Scripts/Config.js            ← JS 配置
├─ Scripts/Config.ts            ← TS 配置
├─ Scripts/Player.js            ← JS 类
└─ Scripts/Player.ts            ← TS 类
```

#### 2.1 `linkfield` —— 关联一个字段 / 常量 / 属性（行内胶囊）

**显示**：嵌在正文里的一枚浅蓝色**行内胶囊**，显示该字段的当前值（如 `100`）；鼠标悬停弹出**悬浮信息卡**（显示属性、类型、解析状态、当前值）。

**示例 1：C# 字段（`name` 是全限定名，不写 `path`）**

`.codingdoc` 里写：

```xml
<p>初始最大生命：<linkfield readwrite="rw" name="MyProject.GameConfig.MaxHp" lang="c#" /></p>
<p>默认武器图标：<linkfield readwrite="rw" name="MyProject.GameConfig.Icon" lang="c#" /></p>
<p>初始等级：<linkfield readwrite="rw" name="MyProject.GameConfig.StartLevel" lang="c#" /></p>
<p>最大法力（表达式，只读）：<linkfield readwrite="r" name="MyProject.GameConfig.MaxMp" lang="c#" /></p>
```

对应的 `Scripts/GameConfig.cs`（由后台扫描项目内所有 `.cs` 建符号表，按全限定名找到）：

```csharp
namespace MyProject
{
    public class GameConfig
    {
        public const int MaxHp = 100;                      // ← name="MyProject.GameConfig.MaxHp"
        public const string Icon = "sword";                // ← name="MyProject.GameConfig.Icon"
        public static int StartGold = 50, StartLevel = 1;  // ← name="MyProject.GameConfig.StartLevel"
        public static int MaxMp = MaxHp / 2;               // 初始值是表达式 → 胶囊只读
    }
}
```

在编辑模式把 `MaxHp` 胶囊的 `100` 改成 `120` 并保存，`.cs` 文件只发生这一处变化：

```diff
-        public const int MaxHp = 100;
+        public const int MaxHp = 120;
```

注释、引号、同行另一个字段、其余所有字节都不动；改 `Icon` 时字符串引号也会保留（`"bow"`）。

**示例 2：JS / TS 导出常量与对象成员（`path` 必填 + `name` 是导出名）**

`.codingdoc` 里写：

```xml
<p>JS 对象成员：<linkfield readwrite="rw" path="Scripts/Config.js" name="Config.MaxHp" lang="js" /></p>
<p>JS 顶层常量：<linkfield readwrite="rw" path="Scripts/Config.js" name="VERSION" lang="js" /></p>
<p>TS 顶层常量（带类型注解）：<linkfield readwrite="rw" path="Scripts/Config.ts" name="MaxHp" lang="ts" /></p>
<p>TS 对象成员（不需要接口）：<linkfield readwrite="rw" path="Scripts/Config.ts" name="Config.Icon" lang="ts" /></p>
```

对应的 `Scripts/Config.js`：

```javascript
export const Config = {
  MaxHp: 100,          // ← path="Scripts/Config.js" name="Config.MaxHp"
  Enabled: true,
  Icon: "sword"
}
export const VERSION = "1.0.0"   // ← name="VERSION"
```

对应的 `Scripts/Config.ts`：

```typescript
export const Config = { MaxHp: 100, Icon: "sword" }  // ← name="Config.Icon"，不需要 interface
export const MaxHp: number = 100;                    // ← name="MaxHp"，类型显示 number
export const Rates = { Attack: 1.5 } as const;       // ← name="Rates.Attack"
```

`interface` / `type` 注解是**可选的**：写成 `interface IConfig { MaxHp: number; Icon: string }` 加 `export const Config: IConfig = { ... }` 时，悬浮卡的类型会优先显示声明类型（`number` / `string`）；不写接口、或接口是从别的文件 import 来的，定位和写回都不受影响，只是类型显示退回按输入推导。

同样把 `Config.MaxHp` 从 `100` 改成 `120` 并保存，只替换 `100` 这个字面量：

```diff
-  MaxHp: 100,          // ← path="Scripts/Config.js" name="Config.MaxHp"
+  MaxHp: 120,          // ← path="Scripts/Config.js" name="Config.MaxHp"
```

TS 里改 `MaxHp` 会保留 `: number` 注解（`export const MaxHp: number = 120;`），`as const` / `satisfies` 同样原样保留；`export default {...}` 则用 `name="default"` 或 `name="default.MaxHp"` 定位。

| 属性 | 含义 | AI 修改时要点 |
| --- | --- | --- |
| `name` | C# 用全限定名 `命名空间.类型.成员`；JS/TS 用导出名（如 `Config.MaxHp`、`MaxHp`） | C# **不要写 path**；JS/TS 的 `export default` 写 `name="default"` |
| `path` | 仅 JS/TS 用，相对项目根 | C# 场景不要加 |
| `lang` | `c#`、`js` 或 `ts` | 决定定位方式与类型显示；`ts` 优先显示声明注解，无注解按输入推导 |
| `readwrite` | `r` 只读（默认）、`rw` 读写 | `rw` 才能改值写回源码；`r` 胶囊只读 |

**能改什么 / 写回边界**：
- 编辑模式胶囊里直接改**值**（`rw` 且初始值是数字 / 字符串 / 布尔 / 枚举成员等简单字面量）→ 保存只替换等号右边那一个字面量，写回 JS/TS/C# 源码；
- 初始值是表达式 / 方法调用 / 多行对象（如 `MaxHp / 2`）→ 胶囊只读，提示去 IDE 改；
- C# 按 `declaredType` 校验类型（给 `int` 填 `"abc"` 会拒绝）；JS/TS 允许换类型；TS 类型显示优先取声明注解或 `interface` 成员注解，没有则按当前输入推导（`number` / `string` / `bool` / `ref`）；
- 悬浮卡里改 `name`/`path`/`lang`/`readwrite` → 写回 **`.codingdoc` 标签属性**，不是改源码；
- 光标可停在胶囊左右两侧，胶囊是「不可编辑原子」（占 1 个光标位置）。

**特殊状态**：值显示「解析中…」= C# 符号表后台扫描未完成（只读占位，稍后自动刷新）；「未找到」= 定位不到符号（不阻塞）。

#### 2.2 `linkfile` —— 关联整个文件（块级代码视图）

```xml
<linkfile readwrite="rw" path="Scripts/Player.js" lang="js" />
<linkfile readwrite="rw" path="Scripts/Config.ts" lang="ts" />
```

**显示**：一个**块级卡片**，头部是 `linkfile` 标签 + path + `读写/只读` 徽章，下面是该文件的 Monaco 代码视图。

- `rw`：编辑模式可直接改代码，保存时**整文件覆盖**回去；
- `r`：只读展示；
- 编辑模式头部可直接改 `path` / `lang`（改的是 `.codingdoc` 的属性，改 path 会立刻重新读文件）。

#### 2.3 `linkclass` / `linkstruct` / `linkenum` —— 关联类 / 结构体 / 枚举（C# 全支持；JS/TS 仅 `linkclass`）

**显示**：和 linkfile 类似的**块级卡片**，头部是标签名 + 解析到的名字 + 类型/文件说明 + 读写徽章，下面是该声明的源码片段。卡片里是一段 Monaco 代码编辑器（不是一行胶囊），`rw` 时改完保存会**局部替换整个声明区间**。

**示例 1：C#（`name` 是全限定名，不写 `path`）**

`.codingdoc` 里写：

```xml
<linkclass name="MyProject.Player" lang="c#" readwrite="rw" />
<linkenum name="MyProject.DamageType" lang="c#" readwrite="r" />
```

对应的 `Scripts/Player.cs`（靠后台扫描 `.cs` 建的符号表定位，全限定名 = 命名空间 + 类型名，嵌套类型用 `.` 连接）：

```csharp
using System;

namespace MyProject
{
    public class Player
    {
        public int Hp = 100;
        public void Heal(int v) { Hp += v; }
    }

    public enum DamageType
    {
        Physical,
        Fire,
        Ice
    }
}
```

在 `linkclass` 卡片里给 `Player` 加一个方法并保存，`Player.cs` 只替换 `public class Player` 的 `public` 起至它对应的右花括号 `}` 这一段：

```diff
  namespace MyProject
  {
      public class Player
      {
          public int Hp = 100;
          public void Heal(int v) { Hp += v; }
+         public void Reset() { Hp = 100; }
      }

      public enum DamageType
      {
          Physical,
          Fire,
          Ice
      }
  }
```

`using`、`namespace` 行、`DamageType` 枚举与文件其余字节完全不动。标签与符号种类必须匹配：`linkclass` 对应 `class`/`record`，`linkstruct` 对应 `struct`，`linkenum` 对应 `enum`，否则报 `kind-mismatch` 并提示该用哪个标签。

**示例 2：JS / TS 的 `linkclass`（`path` 必填 + `name` 是导出类名）**

`.codingdoc` 里写：

```xml
<linkclass path="Scripts/Player.js" name="Player" lang="js" readwrite="rw" />
<linkclass path="Scripts/Player.ts" name="Player" lang="ts" readwrite="rw" />
<linkclass path="Scripts/Player.js" name="default" lang="js" readwrite="r" />
```

对应的 `Scripts/Player.js`：

```javascript
export class Player {
  constructor() { this.hp = 100 }
  heal(v) { this.hp += v }
}

export default class Enemy {         // ← name="default"（具名时写 "Enemy" 也可以）
  constructor() { this.atk = 10 }
}
```

对应的 `Scripts/Player.ts`：

```typescript
export class Player {
  hp: number = 100
  heal(v: number): void { this.hp += v }
}
```

`export default class` 在文档里写 `name="default"`（具名 `export default class Player` 写 `Player` 也可以）。写回区间是**含 `export` 起至右花括号 `}`**，类外的 import / 常量 / 其它导出原样保留。

- C# 符号表扫描中时显示全限定名 +「解析中」，只读；
- `linkstruct` / `linkenum` 仅用于 C#（JS/TS 写这两种会明确报 `bad-attributes`）。

#### 2.4 关联标签的共性

- 所有关联元素都带 `readwrite`：`r` 只读、`rw` 读写；阅读模式一律只读；
- `path` 一律相对**项目根**，项目根不写进文档（存编辑器本地缓存）；
- 「关联卡片里的代码 / 数值」和「`.codingdoc` 里的标签属性」是两个不同的修改目标，别混；
- 保存写回前会核对源文件 `mtime`，若编辑期间外部程序改过该文件，会跳过写回并报「冲突」，避免覆盖掉外部改动。

**从源码反推标签写法（AI 速查）**

| 想关联的源码 | `.codingdoc` 写法 |
| --- | --- |
| `Scripts/GameConfig.cs` 里的 `MyProject.GameConfig.MaxHp` | `<linkfield name="MyProject.GameConfig.MaxHp" lang="c#" />` |
| `Scripts/Config.js` 里导出对象 `Config` 的 `MaxHp` | `<linkfield path="Scripts/Config.js" name="Config.MaxHp" lang="js" />` |
| `Scripts/Config.ts` 里 `export const MaxHp: number = 100` | `<linkfield path="Scripts/Config.ts" name="MaxHp" lang="ts" />` |
| `Scripts/Script.js` 里 `export default { MaxHp: 100 }` 的 `MaxHp` | `<linkfield path="Scripts/Script.js" name="default.MaxHp" lang="js" />` |
| `Scripts/Player.cs` 里的 `MyProject.Player` 类 | `<linkclass name="MyProject.Player" lang="c#" />` |
| `Scripts/Player.js` 里的 `export class Player` | `<linkclass path="Scripts/Player.js" name="Player" lang="js" />` |
| `Scripts/Player.ts` 里的 `export default class` | `<linkclass path="Scripts/Player.ts" name="default" lang="ts" />` |
| 整个 `Scripts/Player.js` 文件 | `<linkfile path="Scripts/Player.js" lang="js" />` |

---

### 3. 表格与数值配置类标签

#### 3.1 `datadef` —— 数据结构定义（DSL 代码块）

```xml
<datadef name="Item" lang="c#">
// 物品数据结构
string id(control="combo", source="本Mod=data:items.id", allowCustom=true); // ID
string name(label="名称"); // 中文显示名，表头显示「名称(name)」，只影响显示
int price;
string rarity(options="普通:common,稀有:rare,史诗:epic"); // 选项显示名：冒号左显示、右为值
image icon(base="Assets/Resources", keepExt=false);
</datadef>
```

**显示**：一个带 `datadef` 标签的 **Monaco 代码编辑器块**，字段声明有语法高亮 / 补全 / 实时校验；有错误时下方列出可点「跳到该行」。

- 内容是 **DSL 原文**（raw-text），里面的 `//` 注释、`List<int>` 不是标签，按原文处理；
- `lang` 决定可用字段类型：C# 有 `int/long/float/double/decimal/enum:X`，JS/TS 只有 `number/bool/string`/资源类型；
- `locked="1"` 整段锁定，编辑模式可临时解锁；
- 字段选项常见：`control`（combo/select）、`source`、`options`（支持 `显示名:值`，如 `普通:common`，界面显示「普通(common)」、写入与导出只写 `common`）、`allowCustom`、`base`、`keepExt`、`label`（中文显示名，只影响界面表头）。

#### 3.2 `datatable` —— 数据表（可视化表格）

```xml
<datatable class="Item" name="items" readwrite="rw" lang="c#">
  <header>
    <cell>id</cell>
    <cell>name</cell>
    <cell>price</cell>
    <cell>rarity</cell>
    <cell>icon</cell>
  </header>
  <row>
    <cell>it_1</cell>
    <cell>木剑</cell>
    <cell>10</cell>
    <cell>common</cell>
    <cell>Icons/wood.png</cell>
  </row>
</datatable>
```

**显示**：一个**可视化表格**——表头是 datadef 里定义的字段，单元格是按字段类型渲染的输入框 / 下拉 / 资源选择器。表头有 `datatable` 标签、`class` 下拉（可切换 datadef）、行数、`读写/只读` 徽章、导出路径输入框、导出 / 全屏 / 展开按钮。

- `class` 指向 datadef 的 `name`，`<header>` 要与字段一一对应；编辑模式插入 / 切换 datadef 时自动按字段生成表头；表头显示 datadef 的 `label` 中文名（鼠标悬停看英文原名），源码表头与导出键仍是英文；
- `image` 类型字段在单元格里显示缩略图与路径（编辑模式可改路径 / 选文件），点缩略图可放大查看原图；
- 内部是 XML 表格（`<header>/<row>/<cell>`，由标签树解析），单元格改动 → 保存时写回这段 XML 原文；`<cell null="1" />` 表示 null（导出 JSON 为 `null`），`<cell></cell>` 表示空字符串；右键单元格可「设为 null / 取消 null」以及上/下插入行、上/下移行、删除该行、删除该表格；
- 左侧显示行号（表头 `#`、数据行 1…N）；超过 10 行默认折叠（点「展开全部 N 行」展开）；可全屏查看（Esc 退出），都只影响显示；
- 顶部 `path` 是导出路径，点「导出」生成 JSON。

#### 3.2.1 `table` —— 普通富文本表格（不是数值表）

```xml
<table>
  <tr><th>方案</th><th>优点</th></tr>
  <tr><td>A</td><td><txt bold="1">快</txt>、<code inline="1">x86</code></td></tr>
  <tr><td>B</td><td>值：<linkfield name="A.B" lang="c#" readwrite="rw" /> <img path="icons/a.png" /></td></tr>
</table>
```

**显示**：一个普通可视化表格，用于需求说明里的对比表 / 说明表。左侧显示行号（表头 `#`、数据行 1…N）；表头信息条显示 `table` 标签、行列数与「全屏」按钮（阅读 / 编辑都可全屏看大表、Esc 退出）；编辑模式**右键单元格**弹出菜单（上/下插入行、左/右插入列、上/下移行、左/右移列、删除该行/列/该表格），所有行列操作都在这里。

- **单元格是富文本**：和正文段落用同一套行内元素——`<txt>`（加粗 / 颜色 / 字号等）、`<code inline="1">`、`<linkfield>` 胶囊、`<img>` 图片都能放，编辑模式可直接改文字。
- **与 `<datatable>` 的关键区别**：`table` 不绑定 datadef、不做类型控件 / 候选、**不参与导出、不写回代码文件**——只改 `.codingdoc` 自身文本。`<datatable>` 是数值配置表，要写回源码 / 导出 JSON。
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

- **编辑模式插入 / 更换媒体都会弹文件选择框**（按类型过滤图片 / 音频 / 视频），选中后自动填相对项目根的 `path`；已插入的媒体右键「更换文件…」可重选；
- 从项目外选的文件会自动复制进项目的媒体导入目录再引用（同名加序号），保证文档可移植；该目录默认 `images/`，可在左下角齿轮「设置 ▸ 媒体导入目录」里改；
- 插入的媒体默认居中对齐（`align="center"`，也可右键改成左 / 右）；
- 编辑模式**右键图片**弹出 Windows 风格菜单：「对齐 ▸」「大小 ▸」「图注 ▸」子菜单里选，当前项打勾，带「…」的项才弹输入框；改完写回标签属性。阅读模式右键只有打开方式；
- 路径相对项目根；文件不存在显示占位提示，不报错中断；
- 用 `app://resource` 协议加载，文件 mtime 变化自动刷新预览；
- xmind / drawio 文件不当结构化数据，只当图片展示或交给外部程序打开：drawio 导出的 PNG/SVG 右键会出现「使用 drawio 打开」，优先用左下角齿轮「设置 ▸ 外部程序」里登记的程序（「选择…」直接挑 exe，免安装版也支持），未登记则自动探测本机各盘常见安装位置；「打开方式 ▸」也会自动列出已安装的 Krita。找不到时明确提示，不会退回系统默认打开。

---

### 5. 属性速查（跨标签通用）

| 属性 | 出现于 | 作用 |
| --- | --- | --- |
| `readwrite` | 所有 `link*`、`datatable`、`flow` | `r` 只读 / `rw` 读写；默认 `r` |
| `lang` | 所有 `link*`、`datadef`、`datatable`、`flow`、`code` | `c#` / `js` / `ts`（代码块可其它语言名） |
| `path` | `linkfile`、JS/TS `linkfield`、`img/audio/video`、导出相关 | 相对项目根的路径；C# 关联不写 |
| `name` | `linkfield`/`linkclass`/`linkstruct`/`linkenum`、`datadef`、`datatable` | 符号定位名 / 结构名 / 表名 |
| `class` | `datatable` | 指向 datadef 的 name |
| `locked` | `datadef`、`datatable` | `1` 锁定防误改，编辑模式可临时解锁 |
| `bold`/`italic`/`underline`/`strike`/`color`/`bg`/`size`/`font` | `txt` | 行内样式 |
| `inline` | `code` | `1` 表示为行内代码而非代码块 |
| `width`/`height`/`align`/`caption`/`controls` | 媒体 | 显示尺寸 / 对齐 / 图注 / 播放控件 |

> 解析器只认[《0.2 需求文档》](./docs/0.2/需求文档.md)与冻结的 [0.1 需求文档](./docs/需求文档/需求文档.md)定义的标签与属性。未知标签不会被静默丢弃，而是在界面显示成「未知标签 … 已按原文保留」的提示块。

---

### 6. AI 改文档时的高频坑

1. **别把 `<txt>` 当成必须的包浆**：普通文字直接写在 `<p>` 里即可；只有需要样式才用 `<txt>` 包。
2. **C# 关联别写 `path`**：`linkfield`/`linkclass` 等 C# 标签用 `name` 全限定名靠符号表定位；写 `path` 是 JS/TS 的用法。
3. **改属性 ≠ 改值**：悬浮卡里改 `name`/`rw` 等是改 `.codingdoc` 文本；改胶囊里的数值是改 JS/TS/C# 源文件。用户说「改关联指向哪个字段」通常是前者。
4. **`code` / `datadef` / `datatable` / `flow` / `exportscript` 内部是原文（raw-text）**：里面的 `<`、`//`、`List<int>` 等不是标签，别当 XML 去解析或转义；代码块内容用 CDATA 包。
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
<p>TS 用 path + 导出名：<linkfield readwrite="rw" path="Scripts/Config.ts" name="MaxHp" lang="ts" /></p>

<h2>二、数据结构与数据表</h2>
<datadef name="Item" lang="c#">
string id;
string name;
int price;
</datadef>
<datatable class="Item" name="items" readwrite="rw" lang="c#">
  <header>
    <cell>id</cell>
    <cell>name</cell>
    <cell>price</cell>
  </header>
  <row>
    <cell>it_1</cell>
    <cell>木剑</cell>
    <cell>10</cell>
  </row>
</datatable>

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
│  ├─ workspace/fileOps.ts   #   资源移动 / 重命名 + .codingdoc 路径同步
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
│  ├─ code/                  #   JS / TS / C# 轻量解析、符号表、字面量识别
│  ├─ workspace/             #   glob 白名单、路径工具、标签 / 组布局状态机
│  └─ sync/rewrite.ts        #   只替换初始值字面量的纯函数
├─ tests/                    # vitest：解析器 / C# 与 JS/TS 定位写回 / 项目根 / 同步服务 / 新建 / 编辑引擎 / UI 渲染
├─ scripts/e2e-smoke.mjs     # 真实 Electron 端到端验证（CDP 驱动）
└─ samples/demo-project/     # 可直接打开演示的 Unity/小游戏式示例项目
```

依赖均为宽松协议：Electron(MIT)、Vue(MIT)、Monaco(MIT)、Vue Flow(MIT)、electron-store(MIT)、electron-vite/electron-builder(MIT)、vitest(MIT)。

---

## 按需求边界明确不做

- xmind 内部格式不解析、不导出；更多语言、多人协同不在功能规格内。
- 富文本粘贴不自动转标签（需求 4.9 边界）；媒体不支持拖拽调整 / 浮动 / 绝对定位。

Vue Flow（MIT）已用于流程图画布，默认署名保留。

---

## 已知限制

- `linkfield` 的 JS/TS 侧支持「导出对象成员」与「`export const` 常量」（TS 兼容类型注解、`as const` / `satisfies`，跳过 `type` / `interface`）；`class` 静态字段、TS `enum` 与泛型实例暂不支持（会明确报「找不到导出符号」，不会误改）；
- C# 轻量解析覆盖常见声明形态；`#region`、原始字符串等已做跳过处理，但极复杂表达式一律标只读；
- 冲突检测用 mtime 精确比较，未做内容哈希；
- **数据结构**：DSL 可声明数组 / 嵌套结构，但本期数据表不填这些列；资源选择会返回相对项目根的完整路径与相对 base 的显示值，不移动磁盘文件；
  `combo` 的代码候选项来自当前项目根，外部原版项目路径配置尚未实现；
- 生产环境未启用 CSP（Monaco 会注入内联样式，贸然收紧有风险），见 docs/DECISIONS.md；
- **工作区**：当前最多 2 个编辑器组；资源管理器支持 F2 / 右键重命名文件与文件夹、右键「移动到…」或拖拽到目录移动，并自动同步改写工作区内 `.codingdoc` 中对应的相对路径（见 DECISIONS #123），非编辑区按 **Ctrl+Z** 可撤销最近一次移动 / 重命名（见 DECISIONS #124）；不实时监听外部文件变化，但窗口重新聚焦、切回代码标签或文档保存写回后会自动重读已打开的代码 / 媒体标签（见 DECISIONS #154），资源管理器仍可点「刷新」；
  点开图片 / 音视频走媒体预览（图片支持滚轮 / 按钮围绕中心缩放、拖拽平移、双击切换适应与原始尺寸），点开代码 / 数据文件才是只读视图，改动仍只能通过 .codingdoc 的关联标签完成；
  目录树显示所有未被排除的目录（包含空目录，见 DECISIONS #125）；默认跳过 `.vs` 等目录，默认显示文档支持的图片 / 视频 / 音频（见 DECISIONS #128）；依赖 / 构建等目录与显示的文件类型均可在左下角「设置」里配置，旧设置会自动补齐新增默认项。
- **符号表**：每个项目根只扫一次，保存写回后不清空（写回不改符号名）；**新增 `.cs` 文件需要重开应用或切换项目根后才会被扫到**。
- **编辑模式**：只对「纯行内内容的段落 / 标题 / 列表项」做可视化编辑；`linkfield` 胶囊作为不可编辑的**行内原子**嵌入段落，
  同一段里的普通文字可正常编辑、光标可停在胶囊左右（胶囊占 1 个光标位置，见 DECISIONS #86、#87）。
  普通代码块内容不在编辑模式内改（走源代码模式 / 外部 IDE），
  块首 Backspace 会把当前块并入上一块（含胶囊块，见 DECISIONS #89）；空列表项按 Enter 或 Backspace 都先退出列表变成空段落（Enter 与 Backspace 一致，见 DECISIONS #117/#120），再按 Backspace 才删掉该行；列表项按 Tab 缩进成上一个兄弟项的子列表（见 DECISIONS #118）；嵌套列表每一级的文字都可编辑，像 Typora 一样（见 DECISIONS #119）；Shift+Enter 不插入软换行（见 DECISIONS #39）。

---

## 打包排错

`npm run build` 会先清空 `release/win-unpacked`。若该目录里的文件被外部程序（杀毒扫描、预览器、上次启动的应用）占用，
electron-builder 会报 `The process cannot access the file ... app.asar`。此时关掉占用程序（或重启）后删掉 `release/` 重新打包即可。
`out/` 与 `release/` 都是可再生产物，删掉不影响源码。
