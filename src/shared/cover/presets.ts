/** 版式：生图时画面留白的说明，以及“套用版式”时内置元素的摆放。 */
import { resolveCoverElements } from './elements';
import { switchCoverSceneLayout } from './scenes';
import { legacyRoleElements } from './migrate';
import type { CoverMeasure } from './text-layout';
import type {
  CoverAspectRatio,
  CoverDesignPreset,
  CoverDesignStyle,
  CoverElementPatch,
  CoverLayoutId,
  CoverPlatformId,
  CoverPlatformPlan,
  CoverTemplate,
  CoverTextElement,
  CoverTextRole,
  CoverTextStyle,
  VideoCover,
} from './types';

/** 内置 4 类封面设计预设提示词；用户可在界面直接修改并保存到当前项目，也可随时恢复默认。 */
export const DEFAULT_COVER_DESIGN_PRESETS: CoverDesignPreset[] = [
  {
    id: 'movie-poster',
    name: '电影海报',
    description:
      '顶部暗化虚化 + 精致双语小品牌、金边胶囊角标、无描边双色圆润大字 + 下方 2/3 电影感主体',
    prompt:
      '采用动画电影海报构图：画面上方 1/3 为深色柔和虚化背景（如深绿树荫/室内景深暗区），顶部居中放克制小号系列品牌字（可中英双语加微星芒与细分割线），右上角放半透明暗底细金边全圆角胶囊角标（如第几集），其下居中排布中号引题与超大号无描边圆润双色主标题（奶油白字为主，核心关键词用暖亮黄高亮，带柔和自然投影）；画面下方 2/3 完整展现主角清晰生动的互动表情与核心道具，整体光线温暖有电影景深质感。',
  },
  {
    id: 'youtube-impact',
    name: '爆款强对比',
    description: '高饱和撞色粗描边大字 + 夸张情绪特写 + 强戏剧光影，适合横版高点击缩略图',
    prompt:
      '采用高点击率横版缩略图构图：人物近景或中近景特写，面部表情夸张有强情绪张力，动作直指核心道具或冲突点；背景简洁虚化并形成冷暖强对比；文字采用超大号厚重粗黑体配清晰深色外描边与高饱和撞色高亮关键词（如亮黄配青蓝），一眼抓人；严格避开右下角平台时长角标区域。',
  },
  {
    id: 'magazine-minimal',
    name: '杂志极简',
    description: '高级留白 + 现代无衬线清爽排版 + 温柔氛围光影，适合小红书与知识审美向内容',
    prompt:
      '采用清爽杂志封面构图：画面主体精致饱满、配色克制高级、留白通透有呼吸感；文字采用干净现代的无衬线或纤细圆体排版（无厚重黑描边），主副标题字号对比鲜明、对齐工整、仅用少量点缀色突出关键词，整体自然融于柔和氛围光影中。',
  },
  {
    id: 'story-drama',
    name: '悬念故事',
    description: '定格剧情反转或冲突瞬间 + 张力手绘大字，适合抖音竖屏与强叙事短视频',
    prompt:
      '采用强故事悬念构图：定格本集最具反转感或好奇心的关键瞬间，通过镜头视角与明暗对比强化戏剧张力；标题用极具表现力的手绘感大字配醒目重点色，放置在画面中上部视觉清晰区，9:16 竖屏时严格避开底部 22% 字幕区与右侧互动按钮区。',
  },
];

/** 判断预设是否为内置封面设计预设。 */
export function isBuiltinCoverPreset(id: string): boolean {
  return DEFAULT_COVER_DESIGN_PRESETS.some((item) => item.id === id);
}

/** 合并内置预设与项目自定义修改，保证内置 4 类始终可用且保留用户编辑内容。 */
export function resolveCoverDesignPresets(template?: CoverTemplate): CoverDesignPreset[] {
  const customMap = new Map((template?.designPresets ?? []).map((item) => [item.id, item]));
  const merged = DEFAULT_COVER_DESIGN_PRESETS.map((builtin) => {
    const custom = customMap.get(builtin.id);
    if (!custom) return builtin;
    customMap.delete(builtin.id);
    return {
      ...builtin,
      ...custom,
      prompt: custom.prompt,
    };
  });
  return [...merged, ...customMap.values()];
}

export function defaultPresetIdForPlatform(platform: CoverPlatformId): string {
  if (platform === 'youtube' || platform === 'bilibili') return 'youtube-impact';
  if (platform === 'douyin') return 'story-drama';
  return 'movie-poster';
}

/** 基于已有封面图和原提示词生成局部微调重绘提示词。 */
export function coverRefinePrompt(
  basePrompt: string | undefined,
  refineInstruction: string,
): string {
  return [
    '请基于第一张参考封面图进行局部微调重绘，保持原有角色外观、整体画风质感、构图和未提及的文字不变。',
    `本次修改要求：${refineInstruction.trim()}`,
    basePrompt?.trim() ? `原封面设计参考：\n${basePrompt.trim()}` : '',
    '严格保证画面文字清晰端正、无错别字、无多余乱码或水印。',
  ]
    .filter(Boolean)
    .join('\n\n');
}
import type { LegacyTextStyle } from './legacy-layout';

const RESET_TRANSFORM = { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 };

function legacyStyle(style: CoverTextStyle): LegacyTextStyle {
  return {
    font: style.font,
    ...(style.fontFileId ? { fontFileId: style.fontFileId } : {}),
    fill: style.fill,
    stroke: style.stroke,
    strokeRatio: style.strokeWidth,
    shadow: style.shadow,
  };
}

/**
 * 套用版式：按该版式把内置元素（品牌标题、副标题、等级角标、本集标题）摆回位置，
 * 旋转缩放斜切归零；系列元素的新位置记为本集调整，自加元素不动。
 * 位置按当前文字内容用旧版式算出，与迁移规则一致。
 */
export function applyLayoutPreset(input: {
  template: CoverTemplate;
  cover: VideoCover;
  layout: CoverLayoutId;
  measure: CoverMeasure;
}): VideoCover {
  const { template, cover, layout, measure } = input;
  const current = new Map<CoverTextRole, CoverTextElement>();
  for (const { element } of resolveCoverElements(template, { ...cover, overrides: {} }))
    if (element.kind === 'text' && element.role) current.set(element.role, element);
  const brand = current.get('brand');
  const subtitle = current.get('subtitle');
  const badge = current.get('badge');
  const headline = current.get('headline');
  const legacyLike: CoverTemplate = {
    ...template,
    brandText: brand?.text ?? '',
    subtitleText: subtitle?.text ?? '',
    badgeText: badge?.text ?? '',
    ...(brand ? { brandStyle: legacyStyle(brand.style) } : {}),
    ...(subtitle ? { subtitleStyle: legacyStyle(subtitle.style) } : {}),
    ...(headline ? { headlineStyle: legacyStyle(headline.style) } : {}),
    ...(badge
      ? {
          badgeFill: badge.background?.fill ?? template.badgeFill,
          badgeTextColor: badge.style.fill,
        }
      : {}),
    elementTransforms: undefined,
  };
  const placed = legacyRoleElements(legacyLike, { headline: cover.headline, layout }, measure);
  const position = (role: CoverTextRole, element: CoverTextElement) => {
    const target = placed[role];
    if (!target) return undefined;
    return {
      x: target.x,
      y: target.y,
      ...RESET_TRANSFORM,
      ...(target.maxWidth ? { maxWidth: target.maxWidth } : {}),
      style: { ...element.style, align: target.style.align },
    };
  };
  const overrides: Record<string, CoverElementPatch> = { ...cover.overrides };
  for (const element of template.elements ?? []) {
    if (element.kind !== 'text' || !element.role || element.role === 'headline') continue;
    const effective = resolveCoverElements(template, cover).find(
      (item) => item.element.id === element.id,
    )?.element as CoverTextElement | undefined;
    const patch = position(element.role, effective ?? element);
    if (patch) overrides[element.id] = { ...overrides[element.id], ...patch };
  }
  const elements = (cover.elements ?? []).map((element) => {
    if (element.kind !== 'text' || element.role !== 'headline') return element;
    const patch = position('headline', element);
    return patch ? { ...element, ...patch } : element;
  });
  return { ...switchCoverSceneLayout(cover, layout), elements, overrides };
}

export const COVER_LAYOUTS: Record<CoverLayoutId, { label: string; emptyArea: string }> = {
  bottom: {
    label: '底部横排',
    emptyArea: '画面下方三分之一保持简洁、没有重要内容，人物主体放在画面中上部',
  },
  left: {
    label: '左侧竖排',
    emptyArea: '画面左侧约一半保持简洁、没有重要内容，人物主体放在画面右半边',
  },
  right: {
    label: '右侧竖排',
    emptyArea: '画面右侧约一半保持简洁、没有重要内容，人物主体放在画面左半边',
  },
  top: {
    label: '顶部横排',
    emptyArea: '画面上方约一半保持简洁、没有重要内容，人物主体放在画面下半部分',
  },
};

const VERTICAL_EMPTY_AREAS: Record<CoverLayoutId, string> = {
  top: '画面上方约三分之一保留深色或简洁虚化背景作为标题留白区，人物主体和核心道具完整放在画面中下方三分之二',
  bottom:
    '画面下方约三分之一保留简洁、低对比度背景作为标题留白区，人物主体和核心道具完整放在画面中上部三分之二',
  left: '画面左侧保持简洁留白，人物主体完整放在画面中右侧，构图适合竖版海报展示',
  right: '画面右侧保持简洁留白，人物主体完整放在画面中左侧，构图适合竖版海报展示',
};

const STYLE_TYPOGRAPHY_GUIDES: Record<CoverDesignStyle, string> = {
  poster:
    '电影海报级排版：文字与画面自然融合，主标题采用超大号圆润饱满的无描边手写/圆体字配柔和自然阴影，关键强调词用温暖亮黄色区分；品牌标识克制小号居中，角标做成半透明暗底细金边全圆角胶囊；文字区背景柔和暗化虚化，清晰易读。',
  impact:
    '高点击率卡通缩略图排版：超大号粗黑体主标题配清晰深色外描边与高对比撞色强调词，立体感强，一眼抓人；构图紧凑，人物表情夸张有冲击力。',
  minimal:
    '极简杂志风排版：干净现代的无衬线或纤细圆体文字，无厚重描边，留白克制、层次清爽、呼吸感强。',
};

const LAYOUT_TEXT_ZONES: Record<CoverLayoutId, string> = {
  top: '文字整体排布在画面上方约 1/3 的简洁/暗化虚化区域，人物主体与核心道具完整放置在画面中下方约 2/3。',
  bottom: '文字整体排布在画面下方约 1/3 区域，人物主体与核心道具放在画面中上部约 2/3。',
  left: '文字整体排布在画面左侧区域，人物主体与核心道具放在画面右半侧。',
  right: '文字整体排布在画面右侧区域，人物主体与核心道具放在画面左半侧。',
};

/**
 * 纯 AI 全绘制成品封面提示词：
 * 适用于 GPT-Image、Nano Banana（Gemini Image）、Seedream 等现代文生图/图生图模型，
 * 将画面构图、精确引号文字、字体排版与平台安全区合并为完整海报提示词；
 * 传入 refineInstruction 时切换为基于当前封面图的局部微调指令。
 */
export function coverPosterPrompt(input: {
  template: CoverTemplate;
  plan: Pick<
    CoverPlatformPlan,
    'scene' | 'layout' | 'style' | 'aspectRatio' | 'posterTexts' | 'visualStyle' | 'headline'
  >;
  aspectRatio?: CoverAspectRatio;
  refineInstruction?: string;
  useSampleReference?: boolean;
}): string {
  const { template, plan } = input;
  const aspectRatio = input.aspectRatio ?? plan.aspectRatio ?? '16:9';
  const texts = plan.posterTexts ?? { headline: plan.headline.text };
  const textLines: string[] = [];
  if (texts.brand?.trim()) {
    textLines.push(`- 品牌标识（小号克制居中）："${texts.brand.trim()}"`);
  }
  if (texts.badge?.trim()) {
    textLines.push(`- 角落标签（右上角小胶囊）："${texts.badge.trim()}"`);
  }
  if (texts.subtitle?.trim()) {
    textLines.push(`- 引题/副标题（中号居中）："${texts.subtitle.trim()}"`);
  }
  if (texts.headline.trim()) {
    const emphasis = texts.emphasis?.trim();
    textLines.push(
      emphasis
        ? `- 核心大主标题（最大号视觉焦点）："${texts.headline.trim()}"（其中 "${emphasis}" 用醒目亮色突出强调）`
        : `- 核心大主标题（最大号视觉焦点）："${texts.headline.trim()}"`,
    );
  }

  const ratioNote =
    aspectRatio === '9:16'
      ? '9:16 竖屏短视频封面构图；画面最底部 22% 与右侧边缘保持简洁留白，避开平台字幕和点赞按钮遮挡。'
      : aspectRatio === '3:4'
        ? '3:4 竖版电影海报构图，视觉精致饱满，适合手机竖屏信息流直接展示。'
        : aspectRatio === '4:3'
          ? '4:3 横版封面构图，核心主体与文字尽量居中不贴左右边缘，右下角避开时长角标。'
          : '16:9 宽屏视频封面构图，主体与大字居中偏左或均衡构图，右下角避开平台时长角标。';

  if (input.refineInstruction?.trim()) {
    return [
      '请基于第一张参考封面图进行局部微调重绘，保持原有的角色外观、画风质感、整体构图和未提及的文字不变。',
      `本次修改要求：${input.refineInstruction.trim()}`,
      textLines.length ? `画面中应保留并精准渲染的文字清单：\n${textLines.join('\n')}` : '',
      '严格保证所有文字清晰端正、无错别字、无多余乱码或水印。',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  const parts = [
    template.imageStyle.trim() ? `系列画面风格：${template.imageStyle.trim()}` : '',
    `画幅与安全区：${ratioNote} ${LAYOUT_TEXT_ZONES[plan.layout]}`,
    `画面主体与场景：${plan.scene.trim()}`,
    `排版与字体风格：${plan.visualStyle?.trim() || STYLE_TYPOGRAPHY_GUIDES[plan.style]}`,
    textLines.length
      ? [
          '画面文字内容（请严格按引号内字面内容精准绘制，不可错字、漏字或篡改）：',
          ...textLines,
          '除上述明确列出的文字外，不要添加任何额外文字、字母、Logo 或水印。',
        ].join('\n')
      : '画面中不要出现任何文字、字母、标志或水印。',
    input.useSampleReference
      ? '系列视觉参考：参考附带的系列示例封面的整体排版质感、字体气质与色调氛围，但画面内容与文字必须完全替换为上述本集新设计。'
      : '',
  ];
  return parts.filter(Boolean).join('\n\n');
}

/** 生图提示词（旧版无字底图接口，保留兼容）：模板画面风格 + 本集画面 + 对应画幅与布局留白 + 不要文字。 */
export function coverImagePrompt(
  template: CoverTemplate,
  cover: Pick<VideoCover, 'scene' | 'layout'>,
  aspectRatio: CoverAspectRatio = '16:9',
): string {
  const composition =
    aspectRatio === '9:16'
      ? `构图：竖屏 9:16 海报构图，${VERTICAL_EMPTY_AREAS[cover.layout]}；画面最底部 22% 与右侧边缘保持简洁，避开短视频字幕与互动按钮区域。`
      : aspectRatio === '3:4'
        ? `构图：竖版 3:4 海报构图，${VERTICAL_EMPTY_AREAS[cover.layout]}。`
        : aspectRatio === '4:3'
          ? `构图：横版 4:3，${COVER_LAYOUTS[cover.layout].emptyArea}。`
          : `构图：横版 16:9，${COVER_LAYOUTS[cover.layout].emptyArea}。`;
  return [
    template.imageStyle.trim(),
    `画面：${cover.scene.trim()}`,
    composition,
    '画面中不要出现任何文字、字母、标志或水印。',
  ]
    .filter(Boolean)
    .join('\n');
}
