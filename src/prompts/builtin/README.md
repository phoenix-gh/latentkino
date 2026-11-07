# 系统内置提示词

这里是应用内置提示词的唯一来源。直接编辑这些 Markdown 文件即可修改内置内容，不需要改代码。

## 修改后会发生什么

- 开发模式下保存文件，构建插件会重新生成 `files.generated.ts`（请勿手工修改），应用自动重新构建并正常重启。没有运行开发模式时可执行 `npm run prompts:build`；`npm run check` 也会先重新生成。
- 这些文件是只读的默认提示词。用户在“设置 → 提示词模板”中修改后，修改保存在数据库中并覆盖对应文件；“重置”即删除修改（见 docs/adr/0003-prompt-template-overrides.md）。
- 没有被修改的模板直接使用文件的最新内容；被修改过的模板在文件更新后会提示“内置提示词已更新”。
- 修改后运行 `npm run check`：`tests/unit/builtin-prompts.test.ts` 会检查格式、环节名称和占位符，写错会直接报出文件名。

## 目录

```
schemes/<方案>/            创作方案：各制作环节的创作模板（general 通用、ad 产品广告、anime-series 动画单元剧、adventure-serial 冒险追逐连续剧、english-sitcom 英语情景剧）
  _scheme.md               方案名称与说明（只有元信息）
  script.md                故事脚本
  storyboard.md            分镜设计
  assets.md                素材方案
  storyboard-image.md      分镜图片提示词
  continuous-*.md          持续镜头各环节
  asset-<类型>-design.md               资产美术设计（角色 / 场景 / 道具）
  asset-<类型>-image-prompt.md         资产图片提示词（每个类型一份，用 {{composition}} 引用构图）
compositions/<类型>/        内置构图：一段纯文字，按角色 / 场景 / 道具分目录（ADR-0005）
tools/                     工具环节：翻译、AI 工作流绑定
adapters/<适配器>/          模型适配：把中文描述改写为目标模型的提示词
  _adapter.md              名称、说明、支持的生成类型
  rewrite.md               所有类型共用的改写模板
  T2VA.md、I2VA.md …       单个类型单独指定（优先于 rewrite.md）
```

## 文件格式

```markdown
---
operation: script
name: 故事脚本
---

## 系统提示词

你是视频制作策划。……

## 任务提示词

{{context_json}}
```

- 开头 `---` 之间是元信息，每行写成 `名称: 值`，列表写成 `[a, b]`。
- 正文必须依次包含 `## 系统提示词` 和 `## 任务提示词` 两节；每节首尾的空行会被去掉，中间的换行原样保留。
- 素材图片提示词模板（`asset-<类型>-image-prompt.md`）例外：不经过文字模型，填好占位符后整段直接发给图片模型，所以正文只有 `## 图片提示词` 一节，只写给图片模型看的画面要求，不写给人看的解释。
- `operation` 必须是已登记的环节；`{{...}}` 只能使用该环节支持的占位符（可在应用的模板编辑器“插入 → 占位符”中查看）。
- 资产模板另需 `template`（固定编号，如 `builtin:asset:character:design`）与 `description`。其他方案用自己的前缀并保持同样的段数，如 `builtin-ad:asset:prop:design`。
- 构图文件只有元信息和一段正文，没有两节：元信息写 `id`（`builtin:composition:<类型>:<文件名>`）、`name`、`assetType`。构图只写排版、视角与景别，方案自己的背景、布光等要求写在方案的图片提示词模板里。方案在 `_scheme.md` 用 `characterComposition`、`sceneComposition`、`propComposition` 指定各类型的默认构图。
- 镜头时间全应用只用一种写法：两位秒数加 s，需要时带一位小数，如 `00-02s`、`02-03.5s`。剧本的每个镜头写成 `[00-02s] 名称`，从 `00s` 开始、首尾相接，最后一镜结束于目标时长；分镜段的镜头是结构化数组 `shots: [{ start, end, text }]`（声音写进 text 的动作里），description 是本段故事简述，ambience 是整段环境声，transition 是衔接说明（宫格故事板一个镜头一格，见 ADR-0006）；交给视频写法时由程序排成 `00-02s：画面` 的时间线文字。`tests/unit/builtin-prompts.test.ts` 会检查方案与工具模板中的时间写法。模型适配器里的 `00:00.000` 是目标模型要求的格式，不受此限。
- `{{output_requirements}}` 是与结果解析配套的输出格式约定，由程序填入。需要 JSON 等固定返回结构的环节必须包含它；普通文本环节无需使用。保存固定结构模板时若缺少该占位符，程序会在任务提示词末尾补入并提示。
