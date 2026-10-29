# 系统内置提示词

这里是应用内置提示词的唯一来源。直接编辑这些 Markdown 文件即可修改内置内容，不需要改代码。

## 修改后会发生什么

- 开发模式下保存文件，构建插件会重新生成 `files.generated.ts`（请勿手工修改），应用自动重新构建并正常重启。没有运行开发模式时可执行 `npm run prompts:build`；`npm run check` 也会先重新生成。
- 这些文件是只读的默认提示词。用户在“设置 → 提示词模板”中修改后，修改保存在数据库中并覆盖对应文件；“重置”即删除修改（见 docs/adr/0003-prompt-template-overrides.md）。
- 没有被修改的模板直接使用文件的最新内容；被修改过的模板在文件更新后会提示“内置提示词已更新”。
- 修改后运行 `npm run check`：`tests/unit/builtin-prompts.test.ts` 会检查格式、环节名称和占位符，写错会直接报出文件名。

## 目录

```
schemes/<方案>/            创作方案：各制作环节的创作模板（general 通用、ad 产品广告）
  _scheme.md               方案名称与说明（只有元信息）
  script.md                故事脚本
  storyboard.md            分镜设计
  assets.md                素材方案
  prompt-generation.md     段落中文描述（分镜制作，两步方式第一步）
  storyboard-image.md      分镜图片提示词
  continuous-*.md          持续镜头各环节
  asset-<类型>-design.md               资产美术设计（角色 / 场景 / 道具）
  asset-<类型>-image-prompt[-变体].md   资产图片提示词及展示方式变体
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
- `operation` 必须是已登记的环节；`{{...}}` 只能使用该环节支持的占位符（可在应用的模板编辑器“插入 → 占位符”中查看）。
- 资产模板另需 `template`（固定编号，如 `builtin:asset:character:design`）与 `description`。展示方式变体在编号后追加名称，如 `builtin:asset:character:imagePrompt:portrait`。其他方案用自己的前缀并保持同样的段数，如 `builtin-ad:asset:prop:design`；程序按段数区分基础模板与变体。
- `{{output_requirements}}` 是与结果解析配套的输出格式约定，由程序填入。需要 JSON 等固定返回结构的环节必须包含它；普通文本环节无需使用。保存固定结构模板时若缺少该占位符，程序会在任务提示词末尾补入并提示。

