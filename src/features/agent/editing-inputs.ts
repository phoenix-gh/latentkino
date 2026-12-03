import { z } from 'zod';
import { CANVAS_RATIOS, MAX_CANVAS_SCALE, MIN_CANVAS_SCALE } from '../editing/output-canvas';
import { MIN_SUBTITLE_BACKGROUND_OPACITY, MIN_SUBTITLE_WIDTH } from '../editing/subtitle-style';
import { graphicCanvasSchema, MAX_CANVAS_SIDE, MAX_LAYER_SIZE } from '../editing/graphic-canvas';
import {
  DEFAULT_MOTION_FPS,
  graphicMotionSchema,
  MAX_MOTION_FPS,
  MIN_MOTION_FPS,
  motionAssetsRecordSchema,
  motionPropFieldSchema,
  motionPropsRecordSchema,
} from '../editing/graphic-motion';
import { listMotionPresets } from '../editing/motion-presets';
import { GRAPHIC_FONTS, MAX_GRAPHIC_TRACKS, type GraphicFont } from '../editing/graphics';
import { MAX_TRANSITION_US, MIN_TRANSITION_US } from '../editing/transitions';
import { VARIANT_RATIOS } from '../editing/variants';

/** MCP 和后台路由共用的剪辑输入约定；剪辑工程的修订号由服务读取最新值，调用方不必传。 */
export const editVideoInput = z.object({ videoId: z.uuid().describe('本集视频 ID') });
export const importEditMediaInput = editVideoInput.extend({
  path: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('本机媒体文件的绝对路径；与 sharedAssetId 二选一'),
  title: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe('可选；导入本机媒体时的自定义显示名称，省略时优先取关联音乐名，否则用文件名'),
  sharedAssetId: z
    .uuid()
    .optional()
    .describe(
      '项目共享 BGM 或音效素材 ID（来自 list_assets 或 get_edit_timeline.sharedAudioAssets）；与 path 二选一，不复制磁盘文件',
    ),
  versionId: z
    .uuid()
    .optional()
    .describe('仅配合 sharedAssetId 使用：指定该音频素材的某个历史版本 ID，省略时使用当前采纳版本'),
  kind: z
    .enum(['video', 'audio'])
    .optional()
    .describe('video 为视频素材，audio 为音频（配乐、音效）；传入 sharedAssetId 时默认为 audio'),
  placeAsMusic: z
    .boolean()
    .optional()
    .describe(
      '仅音频：导入或引用后铺到配乐轨，从 startSeconds（默认 0）开始、裁到成片时长；会替换配乐轨上已有的片段',
    ),
  placeAsSfx: z
    .boolean()
    .optional()
    .describe(
      '仅音频：导入或引用后铺到音效轨，在 startSeconds（默认 0）处追加一条音效片段，不覆盖已有音效',
    ),
  startSeconds: z
    .number()
    .min(0)
    .optional()
    .describe('铺到配乐轨或音效轨时的起始时间（秒），默认 0'),
  volume: z
    .number()
    .min(0)
    .max(2)
    .optional()
    .describe('铺到配乐或音效轨时的音量，1 为原音量，默认 1'),
});
export const generateSubtitlesInput = editVideoInput.extend({
  secondLanguage: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('需要双语字幕时填第二行的语言代码（如 en），需配置文本模型；省略则只生成原声字幕'),
});
export const renderVideoInput = editVideoInput.extend({
  purpose: z.enum(['preview', 'export']).describe('preview 为预览，export 为正式成片'),
  includeSubtitles: z
    .boolean()
    .optional()
    .describe('是否烧录字幕；默认有字幕时烧录，没有字幕时不烧录'),
  variantId: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe(
      '指定要渲染的版式 ID（来自 get_edit_timeline 的 variants[].id）；省略时渲染当前激活版式',
    ),
});
export const cancelRenderInput = editVideoInput.extend({
  outputId: z.uuid().describe('render_video 或 get_edit_timeline 返回的输出 ID'),
});

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, '颜色格式应为 #RRGGBB');

/** 字幕样式局部补丁：单项传 null 表示清除覆盖、回退到内置默认值。 */
const subtitleStylePatch = z.object({
  positionX: z
    .number()
    .min(0)
    .max(1)
    .nullable()
    .optional()
    .describe('水平中心比例（0–1），null 恢复自动居中'),
  positionY: z
    .number()
    .min(0)
    .max(1)
    .nullable()
    .optional()
    .describe('文字下沿比例（0–1），null 恢复自动底边距'),
  maxWidth: z
    .number()
    .min(MIN_SUBTITLE_WIDTH)
    .max(1)
    .nullable()
    .optional()
    .describe('字幕区域最大宽度比例（0.3–1），null 恢复默认 0.88'),
  color: hexColor.nullable().optional().describe('文字颜色 #RRGGBB，null 恢复默认白色 #FFFFFF'),
  background: z
    .union([z.literal('none'), hexColor])
    .nullable()
    .optional()
    .describe('背景色 #RRGGBB 或 none（无背景），null 恢复默认 none'),
  backgroundOpacity: z
    .number()
    .min(MIN_SUBTITLE_BACKGROUND_OPACITY)
    .max(1)
    .nullable()
    .optional()
    .describe('背景不透明度（0.1–1），null 恢复默认 0.6'),
  backgroundRadius: z
    .number()
    .min(0)
    .max(1)
    .nullable()
    .optional()
    .describe('背景圆角（0 直角到 1 半圆），null 恢复默认 0'),
});

const canvasPatch = z.object({
  ratio: z
    .enum(CANVAS_RATIOS)
    .optional()
    .describe(`输出画幅比例：${CANVAS_RATIOS.join(' / ')}（source 表示跟随视频原规格）`),
  scale: z
    .number()
    .min(MIN_CANVAS_SCALE)
    .max(MAX_CANVAS_SCALE)
    .optional()
    .describe(`画面缩放倍率（${MIN_CANVAS_SCALE}–${MAX_CANVAS_SCALE}），默认 1`),
  x: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('水平对齐比例（0 左 / 0.5 居中 / 1 右），默认 0.5'),
  y: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('垂直对齐比例（0 顶 / 0.5 居中 / 1 底），默认 0.5'),
});

export const updateEditSettingsInput = editVideoInput.extend({
  canvas: canvasPatch
    .nullable()
    .optional()
    .describe('修改剪辑输出画布规格（只覆写传入字段）；传 null 重置为跟随原视频规格'),
  subtitleStyle: subtitleStylePatch
    .nullable()
    .optional()
    .describe('修改原声字幕默认样式（只覆写传入字段）；传 null 重置为内置默认样式'),
  translationSubtitleStyle: subtitleStylePatch
    .nullable()
    .optional()
    .describe('修改双语译文轨默认样式（只覆写传入字段，需已有译文轨）；传 null 重置为内置默认样式'),
  hiddenTracks: z
    .array(z.string().trim().min(1).max(30))
    .max(20)
    .nullable()
    .optional()
    .describe(
      '当前版式中要隐藏的视觉轨道 ID 列表（如 video、video2、video3、graphic-1、graphic-2、subtitle、translation）；传 null 或空数组恢复全部显示',
    ),
});

export const manageEditVariantsInput = editVideoInput.extend({
  action: z
    .enum(['add', 'switch', 'remove'])
    .describe('add 新增画幅版式并切换过去；switch 切换当前激活版式；remove 删除指定版式'),
  ratio: z
    .enum(VARIANT_RATIOS as [string, ...string[]])
    .optional()
    .describe(`仅 action=add 时必填：目标画幅比例（${VARIANT_RATIOS.join(' / ')}）`),
  variantId: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe('action=switch 或 remove 时必填：版式 ID（来自 get_edit_timeline 的 variants[].id）'),
});

const GRAPHIC_FONT_FAMILIES = GRAPHIC_FONTS.map((font) => font.family) as [
  GraphicFont,
  ...GraphicFont[],
];

/** 文字图文的文字行定义（每行可单独设置相对图文开始的延迟出现时刻）。 */
const graphicLineInputSchema = z.object({
  id: z.string().min(1).optional().describe('行 ID；省略时自动生成'),
  text: z.string().max(300).describe('该行文字内容（可用 \\n 手动换行）'),
  atSeconds: z
    .number()
    .min(0)
    .optional()
    .describe('相对图文开始的出现时刻（秒），默认 0（与图文同时出现）'),
});

/** 对子画布整体属性（名称、尺寸）的局部修改。 */
const graphicCanvasPatchSchema = z.object({
  name: z.string().trim().min(1).max(100).optional().describe('子画布图文名称'),
  width: z
    .number()
    .int()
    .min(32)
    .max(MAX_CANVAS_SIDE)
    .optional()
    .describe(`子画布宽度（像素，32–${MAX_CANVAS_SIDE}）`),
  height: z
    .number()
    .int()
    .min(32)
    .max(MAX_CANVAS_SIDE)
    .optional()
    .describe(`子画布高度（像素，32–${MAX_CANVAS_SIDE}）`),
});

/** 对子画布中某个图层的局部修改、重排或删除：可用 layerId 或 matchText（文字图层内容）定位。 */
const graphicLayerUpdateSchema = z.object({
  layerId: z
    .uuid()
    .optional()
    .describe('要修改的图层 ID（来自 get_edit_timeline 的 graphics[].canvas.layers[].id）'),
  matchText: z
    .string()
    .min(1)
    .optional()
    .describe('按当前文字内容精确匹配文字图层（如 "It\'s upside down"），无需手动查 layerId'),
  remove: z
    .boolean()
    .optional()
    .describe('设为 true 从子画布删除该图层（子画布最终需至少保留 1 个图层）'),
  order: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('将该图层移动到指定层级索引（0 为最底层，越大越靠上）'),
  text: z.string().max(2000).optional().describe('文字图层的新正文'),
  fill: hexColor.optional().describe('文字或线条图层的新颜色 #RRGGBB'),
  size: z.number().min(1).max(600).optional().describe('文字字号'),
  font: z.string().min(1).max(100).optional().describe('文字字体名称'),
  bold: z.boolean().optional().describe('文字是否粗体'),
  align: z.enum(['left', 'center', 'right']).optional().describe('文字对齐方式'),
  x: z.number().finite().optional().describe('图层 X 坐标（子画布像素）'),
  y: z.number().finite().optional().describe('图层 Y 坐标（子画布像素）'),
  width: z.number().positive().max(MAX_LAYER_SIZE).optional().describe('图层宽度（子画布像素）'),
  height: z
    .number()
    .positive()
    .max(MAX_LAYER_SIZE)
    .optional()
    .describe('线条图层高度（子画布像素）'),
  name: z.string().max(200).optional().describe('图片图层的显示名称'),
  fileId: z.uuid().optional().describe('图片图层引用的项目内图片文件 ID'),
  aspect: z.number().finite().positive().optional().describe('图片图层的宽高比（width / height）'),
});

const graphicLayerAddCommon = {
  id: z.uuid().optional().describe('可选图层 UUID，省略时自动生成'),
  index: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('插入的层级索引（0 为最底层）；省略时放到最上层'),
  x: z.number().finite().describe('图层 X 坐标（子画布像素）'),
  y: z.number().finite().describe('图层 Y 坐标（子画布像素）'),
  width: z.number().positive().max(MAX_LAYER_SIZE).describe('图层宽度（子画布像素）'),
};

/** 在现有或复制的子画布中新增图层（文字、分隔线或项目图片）。 */
const graphicLayerAddSchema = z.discriminatedUnion('kind', [
  z.object({
    ...graphicLayerAddCommon,
    kind: z.literal('text'),
    text: z.string().max(2000).describe('文字内容'),
    size: z.number().min(1).max(600).describe('字号'),
    fill: hexColor.describe('文字颜色 #RRGGBB'),
    font: z
      .string()
      .min(1)
      .max(100)
      .default('Microsoft YaHei')
      .describe('字体名称，默认 Microsoft YaHei'),
    bold: z.boolean().default(true).describe('是否粗体，默认 true'),
    align: z.enum(['left', 'center', 'right']).default('left').describe('对齐方式，默认 left'),
  }),
  z.object({
    ...graphicLayerAddCommon,
    kind: z.literal('line'),
    height: z.number().positive().max(MAX_LAYER_SIZE).describe('线条高度（子画布像素）'),
    fill: hexColor.describe('线条颜色 #RRGGBB'),
  }),
  z.object({
    ...graphicLayerAddCommon,
    kind: z.literal('image'),
    fileId: z.uuid().describe('项目内图片文件 ID'),
    name: z.string().max(200).default('图片').describe('图片名称'),
    aspect: z.number().finite().positive().describe('图片宽高比（width / height）'),
  }),
]);

const GRAPHIC_MOTION_PRESET_IDS = listMotionPresets('graphic').map((preset) => preset.id) as [
  string,
  ...string[],
];
const TRANSITION_MOTION_PRESET_IDS = listMotionPresets('transition').map((preset) => preset.id) as [
  string,
  ...string[],
];

/** 新建或整份替换动态图文（类 Remotion：HTML/CSS + 确定性 window.renderFrame(state) 脚本）。 */
const graphicMotionInputSchema = graphicMotionSchema
  .omit({ videoFileId: true, renderHash: true })
  .describe(
    '动态图文定义（HTML/CSS + 定义 window.renderFrame(state) 的 JS 脚本，内置 window.motion.interpolate / spring / clamp / easeOutCubic 等）；与 copyFrom/sharedGraphicId/canvas/imagePath 互斥',
  );

/** 对已有或复制的动态图文局部修改代码、画布尺寸、帧率或资源映射。 */
const graphicMotionPatchSchema = z.object({
  name: z.string().trim().min(1).max(100).optional().describe('动态图文名称'),
  width: z
    .number()
    .int()
    .min(32)
    .max(MAX_CANVAS_SIDE)
    .optional()
    .describe(`逻辑画布宽度（32–${MAX_CANVAS_SIDE}）`),
  height: z
    .number()
    .int()
    .min(32)
    .max(MAX_CANVAS_SIDE)
    .optional()
    .describe(`逻辑画布高度（32–${MAX_CANVAS_SIDE}）`),
  fps: z
    .number()
    .int()
    .min(MIN_MOTION_FPS)
    .max(MAX_MOTION_FPS)
    .optional()
    .describe(`渲染帧率（${MIN_MOTION_FPS}–${MAX_MOTION_FPS}，默认 ${DEFAULT_MOTION_FPS}）`),
  html: z.string().max(40_000).optional().describe('HTML / SVG 结构'),
  css: z.string().max(40_000).optional().describe('内联 CSS 样式'),
  script: z
    .string()
    .trim()
    .min(1)
    .max(60_000)
    .optional()
    .describe('定义 window.renderFrame(state) 的脚本'),
  propSchema: z.array(motionPropFieldSchema).max(30).optional().describe('属性面板参数表单定义'),
  assets: motionAssetsRecordSchema.optional().describe('引用的项目内图片文件 ID 映射'),
});

export const saveEditGraphicInput = editVideoInput.extend({
  graphicId: z.uuid().optional().describe('已有图文 ID；传入时原地更新，省略时新增一条图文'),
  copyFrom: z
    .object({
      videoId: z.uuid().describe('来源视频 ID（同一项目内，如已做好标题栏的 EP1）'),
      graphicId: z.uuid().describe('来源视频中的图文 ID'),
    })
    .optional()
    .describe('从同项目另一集的图文复制内容、样式和位置/缩放设置（支持文字、图片与子画布图文）'),
  sharedGraphicId: z
    .uuid()
    .optional()
    .describe('从项目共享图文库复制（来自 get_edit_timeline 的 sharedGraphics[].id）'),
  template: z
    .enum(['card', 'corner', 'title', 'image'])
    .optional()
    .describe(
      '图文模板：card（文字卡）/ corner（角标）/ title（标题）/ image（图片或子画布）。新建文字图文默认 card，传入 canvas 或 imagePath 时自动为 image',
    ),
  lines: z
    .array(graphicLineInputSchema)
    .min(1)
    .max(12)
    .optional()
    .describe('文字图文（card / corner / title）的文字行列表（1–12 行）'),
  font: z
    .enum(GRAPHIC_FONT_FAMILIES)
    .nullable()
    .optional()
    .describe(
      `文字图文字体（${GRAPHIC_FONT_FAMILIES.join(' / ')}）；传 null 恢复默认（Arial / 微软雅黑）`,
    ),
  color: z
    .enum(['yellow', 'white', 'purple', 'custom'])
    .optional()
    .describe('文字卡（card）底色预设：yellow / white / purple / custom（搭配 background）'),
  background: hexColor
    .nullable()
    .optional()
    .describe('文字卡自定义底色 #RRGGBB（传入时自动启用 custom 底色；传 null 清除自定义底色）'),
  textColor: hexColor
    .nullable()
    .optional()
    .describe('文字卡自定义文字颜色 #RRGGBB；传 null 恢复按底色自动选黑或白'),
  backgroundOpacity: z
    .number()
    .min(0)
    .max(1)
    .nullable()
    .optional()
    .describe('文字卡背景不透明度（0 无背景到 1 不透明）；传 null 恢复默认 1'),
  imagePath: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      '本机图片绝对路径（PNG/JPG/WebP/GIF/APNG），用于新建或替换普通图片图文；与 canvas 互斥',
    ),
  scale: z
    .number()
    .min(0.05)
    .max(1)
    .optional()
    .describe('普通图片图文宽度占成片宽度的比例（0.05–1），省略时沿用来源或默认 0.14'),
  canvasScale: z
    .number()
    .min(0.05)
    .max(1)
    .optional()
    .describe('子画布图文相对完整入画尺寸的比例（0.05–1），省略时沿用来源或默认 0.8'),
  opacity: z
    .number()
    .min(0.1)
    .max(1)
    .nullable()
    .optional()
    .describe('图片或子画布图文的不透明度（0.1–1）；传 null 恢复默认 1'),
  canvas: graphicCanvasSchema
    .optional()
    .describe(
      '直接传入完整子画布定义（新建或整份替换时使用）；与 copyFrom/sharedGraphicId/imagePath 互斥',
    ),
  canvasPatch: graphicCanvasPatchSchema
    .optional()
    .describe('在复制或已有子画布基础上局部修改子画布名称、宽度或高度'),
  layerUpdates: z
    .array(graphicLayerUpdateSchema)
    .min(1)
    .optional()
    .describe('在复制或已有子画布基础上局部修改、重排或删除图层（如替换每集标题文字）'),
  addLayers: z
    .array(graphicLayerAddSchema)
    .min(1)
    .optional()
    .describe('在复制或已有子画布基础上新增文字、分隔线或图片图层'),
  motion: graphicMotionInputSchema.optional(),
  motionPresetId: z
    .enum(GRAPHIC_MOTION_PRESET_IDS)
    .optional()
    .describe(
      `使用内置动态图文预设（${GRAPHIC_MOTION_PRESET_IDS.join(' / ')}），可配合 motionProps 覆写文案/颜色/数字，免手写脚本；与 copyFrom/sharedGraphicId/canvas/motion/imagePath 互斥`,
    ),
  motionPatch: graphicMotionPatchSchema
    .optional()
    .describe('在复制或已有动态图文基础上局部修改名称、尺寸、帧率、HTML/CSS/脚本或资源映射'),
  motionProps: motionPropsRecordSchema
    .optional()
    .describe('在复制或已有动态图文基础上局部修改可调参数 props（无需重传脚本）'),
  includePreviewFrames: z
    .boolean()
    .default(true)
    .optional()
    .describe(
      '仅动态图文重新渲染时生效：是否在返回结果中附带 15% / 50% / 85% 时刻预览图供视觉自检（默认 true）',
    ),
  track: z
    .number()
    .int()
    .min(1)
    .max(MAX_GRAPHIC_TRACKS)
    .optional()
    .describe(`图文轨编号（1–${MAX_GRAPHIC_TRACKS}），省略时沿用来源或默认 1`),
  startSeconds: z.number().min(0).optional().describe('开始时间（秒），新建时默认 0'),
  endSeconds: z.number().positive().optional().describe('结束时间（秒），新建时默认铺满整集时长'),
  position: z
    .enum(['top-left', 'top-right', 'bottom-left', 'bottom-right', 'left', 'center', 'right'])
    .optional()
    .describe('位置预设；仅传 position 而未同时传 center 时会清除自定义 center 使预设生效'),
  center: z
    .object({
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
    })
    .nullable()
    .optional()
    .describe(
      '图文中心在成片画布中的相对位置（0–1）；传 null 清除自定义位置、恢复按 position 预设摆放',
    ),
});

export const removeEditGraphicInput = editVideoInput.extend({
  graphicId: z.uuid().describe('要移除的图文 ID（来自 get_edit_timeline 的 graphics[].id）'),
});

export const setEditTransitionInput = editVideoInput.extend({
  clipId: z
    .uuid()
    .describe('V1 主视频轨上的片段 ID（来自 get_edit_timeline.tracks 中 video 轨片段 id）'),
  type: z
    .enum(['flash', 'dip', 'zoom', 'dissolve', 'slide', 'wipe', 'motion'])
    .nullable()
    .describe(
      '转场类型：flash（闪白）/ dip（黑场）/ zoom（推近）/ dissolve（叠化）/ slide（滑动）/ wipe（擦除）/ motion（类 Remotion 动态过场，挂在两段视频接缝上全屏覆盖，不占图文轨）；传 null 移除转场',
    ),
  durationSeconds: z
    .number()
    .min(MIN_TRANSITION_US / 1e6)
    .max(MAX_TRANSITION_US / 1e6)
    .optional()
    .describe('转场时长（秒，0.1–3.0），省略时使用该转场类型的默认时长（motion 默认 0.8 秒）'),
  sound: z
    .enum(['whoosh', 'ding'])
    .nullable()
    .optional()
    .describe('转场音效：whoosh（嗖）/ ding（叮）；传 null 取消音效'),
  soundVolume: z.number().min(0).max(1).optional().describe('转场音效音量（0–1），默认 0.6'),
  motion: graphicMotionInputSchema
    .optional()
    .describe('仅 type=motion 时使用：自定义动态过场定义（HTML/CSS + window.renderFrame(state)）'),
  motionPresetId: z
    .enum(TRANSITION_MOTION_PRESET_IDS)
    .optional()
    .describe(
      `仅 type=motion 时使用：使用内置动态过场预设（${TRANSITION_MOTION_PRESET_IDS.join(' / ')}），可配合 motionProps 调色/方向，免手写脚本；与 motion 互斥`,
    ),
  motionPatch: graphicMotionPatchSchema
    .optional()
    .describe('仅 type=motion 时使用：在已有动态过场基础上局部修改代码/尺寸/帧率'),
  motionProps: motionPropsRecordSchema
    .optional()
    .describe('仅 type=motion 时使用：在已有动态过场基础上局部修改可调参数 props'),
  includePreviewFrames: z
    .boolean()
    .default(true)
    .optional()
    .describe('仅 type=motion 重新渲染时生效：是否附带 15% / 50% / 85% 时刻预览图（默认 true）'),
});

export const manageEditAudioInput = editVideoInput.extend({
  action: z
    .enum(['rename_source', 'remove_source', 'rename_clip', 'remove_clip'])
    .describe(
      'rename_source 重命名本地导入的音频素材（传 title，空字符串回退显示文件名）；remove_source 删除未在时间轴使用的本地导入音频（清理孤立文件）；rename_clip 修改配乐/音效轨片段名称（传 name，空字符串回退素材名）；remove_clip 从时间轴移除配乐/音效片段',
    ),
  sourceId: z
    .uuid()
    .optional()
    .describe(
      'action=rename_source 或 remove_source 时必填（来自 get_edit_timeline.audioSources[].sourceId）',
    ),
  clipId: z
    .uuid()
    .optional()
    .describe(
      'action=rename_clip 或 remove_clip 时必填（来自 get_edit_timeline.tracks 中 music/sfx 片段 id）',
    ),
  title: z
    .string()
    .max(100)
    .optional()
    .describe('action=rename_source 时必填；传空字符串清除自定义名称并回退显示原始文件名'),
  name: z
    .string()
    .max(100)
    .optional()
    .describe('action=rename_clip 时必填；传空字符串清除自定义片段名并回退显示素材名'),
});
