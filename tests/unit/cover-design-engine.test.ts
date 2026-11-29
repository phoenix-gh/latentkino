/**
 * 多平台发布规范、实时字数校验与 LLM 封面排版落位引擎单元测试。
 */
import { describe, expect, test } from 'vitest';
import { linkAssetMentionsInPrompt } from '../../src/features/cover/cover-references';
import {
  applyCoverAiDesign,
  applyStyleToPlatformPlan,
  checkPublishLimit,
  COVER_PLATFORM_IDS,
  COVER_PLATFORMS,
  coverPosterPrompt,
  coverRefinePrompt,
  DEFAULT_COVER_DESIGN_PRESETS,
  defaultCoverTemplate,
  defaultPresetIdForPlatform,
  emptyVideoCover,
  migrateCoverTemplate,
  migrateVideoCover,
  patchPlatformPlan,
  resolveCoverDesignPresets,
  resolveCoverElements,
  resolveHeadlineEmphasis,
  resolvePlatformPlan,
  type CoverAiDesign,
  type CoverMeasure,
  type CoverTextElement,
} from '../../src/shared/cover';

const stubMeasure: CoverMeasure = (text, fontSize) => [...text].length * fontSize * 0.55;

describe('多平台规范与字数校验', () => {
  test('内置 5 个发布平台且各自画幅与字数上限正确', () => {
    expect(COVER_PLATFORM_IDS).toEqual(['youtube', 'bilibili', 'wechat', 'xiaohongshu', 'douyin']);
    expect(COVER_PLATFORMS.youtube.titleLimit.max).toBe(100);
    expect(COVER_PLATFORMS.bilibili.aspectRatios).toEqual(['16:9', '4:3']);
    expect(COVER_PLATFORMS.bilibili.titleLimit.max).toBe(80);
    expect(COVER_PLATFORMS.wechat.aspectRatios).toEqual(['3:4']);
    expect(COVER_PLATFORMS.wechat.titleLimit).toMatchObject({ min: 6, max: 16 });
    expect(COVER_PLATFORMS.xiaohongshu.titleLimit.max).toBe(20);
    expect(COVER_PLATFORMS.douyin.aspectRatios).toEqual(['3:4', '9:16']);
    expect(COVER_PLATFORMS.douyin.titleLimit.max).toBe(30);
  });

  test('视频号短标题 6–16 字状态判定（过短 / 正常 / 推荐警告 / 超限）', () => {
    const limit = COVER_PLATFORMS.wechat.titleLimit;
    expect(checkPublishLimit('太短了', limit).state).toBe('short');
    expect(checkPublishLimit('周末小摊开张啦！', limit).state).toBe('ok');
    expect(checkPublishLimit('周末小摊开张啦请帮我留一会儿', limit).state).toBe('ok');
    expect(checkPublishLimit('周末小摊开张啦请帮我留一会儿哦', limit).state).toBe('warn');
    expect(checkPublishLimit('这个视频号短标题明显超过了十六个字上限', limit).state).toBe('over');
  });

  test('小红书 20 字上限与抖音 30 字上限校验', () => {
    expect(
      checkPublishLimit('刚好十个字的小红书标题', COVER_PLATFORMS.xiaohongshu.titleLimit).state,
    ).toBe('ok');
    expect(
      checkPublishLimit(
        '这条小红书笔记标题写得太长超过了二十字限制',
        COVER_PLATFORMS.xiaohongshu.titleLimit,
      ).state,
    ).toBe('over');
    expect(
      checkPublishLimit(
        '这是一条三十一字以上的抖音作品标题用来测试超过上限时的红色报错提示',
        COVER_PLATFORMS.douyin.titleLimit,
      ).state,
    ).toBe('over');
  });
});

describe('中文与英文强调词解析', () => {
  test('按 emphasisTexts 精准定位中文单字下标', () => {
    const headline = resolveHeadlineEmphasis('请帮我留一会儿', [], ['留一会儿']);
    expect(headline).toEqual({
      text: '请帮我留一会儿',
      emphasis: [3, 4, 5, 6],
    });
  });

  test('按 emphasisTexts 定位英文单词下标且忽略大小写', () => {
    const headline = resolveHeadlineEmphasis('IS THAT RICE RAIN?', [], ['rice rain?']);
    expect(headline).toEqual({
      text: 'IS THAT RICE RAIN?',
      emphasis: [2, 3],
    });
  });
});

describe('排版落位引擎与多平台方案读写', () => {
  const template = migrateCoverTemplate(defaultCoverTemplate('Hello, Wonder!'), stubMeasure);
  const cover = migrateVideoCover(emptyVideoCover(template, '第10集'), template, stubMeasure);

  test('AI 完整设计结果正确落位到 3:4 视频号海报风并设置双色主标题、暗化遮罩与合规文案', () => {
    const { plan } = resolvePlatformPlan(cover, 'wechat');
    const design: CoverAiDesign = {
      scene: '顶部 1/3 暗绿树荫虚化留白，下方 2/3 水獭与浣熊在木质集市摊位前看着蓝鸟木雕',
      characters: ['小水獭', '小浣熊'],
      layout: 'top',
      style: 'poster',
      scrim: { position: 'top', strength: 0.55, coverage: 0.42 },
      typography: {
        brandText: 'Hello, Wonder!\n你好，奇遇',
        subtitleText: '周末开张啦！',
        badgeText: '第10集',
        headline: { text: '请帮我留一会儿', emphasis: [3, 4, 5, 6] },
        headlines: [
          { text: '请帮我留一会儿', emphasis: [3, 4, 5, 6] },
          { text: '周末小摊开张啦', emphasis: [0, 1] },
        ],
        palette: {
          headlineFill: '#FFFDF5',
          emphasisFill: '#FFE45E',
          subtitleFill: '#FFFDF5',
          badgeFill: '#000000',
          badgeText: '#F7E7B4',
        },
      },
      publish: {
        title: '周末集市开张啦！请帮我留一会儿',
        description: '集市摊位刚摆好，小浣熊一眼看中了蓝鸟木雕！\n#你好奇遇 #英语启蒙 #动画短片',
      },
      rationale: '采用 3:4 电影海报风，上文字下主体。',
    };

    const applied = applyCoverAiDesign({ template, plan, design, scope: 'all' });
    expect(applied.layout).toBe('top');
    expect(applied.style).toBe('poster');
    expect(applied.scrim).toEqual({ position: 'top', strength: 0.55, coverage: 0.42 });
    expect(applied.headline).toEqual({ text: '请帮我留一会儿', emphasis: [3, 4, 5, 6] });
    expect(applied.publishTitle).toBe('周末集市开张啦！请帮我留一会儿');
    expect(applied.characterNames).toEqual(['小水獭', '小浣熊']);

    const resolved = resolveCoverElements(template, {
      ...cover,
      elements: applied.elements,
      overrides: applied.overrides,
    });
    const byRole = new Map<string, CoverTextElement>();
    for (const { element } of resolved) {
      if (element.kind === 'text' && element.role) byRole.set(element.role, element);
    }
    expect(byRole.get('headline')?.style.strokeWidth).toBe(0);
    expect(byRole.get('headline')?.emphasisFill).toBe('#FFE45E');
    expect(byRole.get('badge')?.text).toBe('第10集');
    expect(byRole.get('badge')?.background?.opacity).toBeCloseTo(0.45);
    expect(byRole.get('badge')?.background?.borderWidth).toBe(2);
    // 顶部文字层次从上到下递增且互不重叠
    expect(byRole.get('brand')!.y).toBeLessThan(byRole.get('subtitle')!.y);
    expect(byRole.get('subtitle')!.y).toBeLessThan(byRole.get('headline')!.y);
  });

  test('抖音 9:16 底部版式自动抬高文字，避开底部 22% 字幕与交互区', () => {
    const { plan } = resolvePlatformPlan(cover, 'douyin');
    const styled = applyStyleToPlatformPlan({
      template,
      plan,
      aspectRatio: '9:16',
      layout: 'bottom',
      style: 'poster',
    });
    const headline = styled.elements?.find(
      (element) => element.kind === 'text' && element.role === 'headline',
    );
    expect(headline).toBeDefined();
    expect(headline!.y).toBeLessThan(0.75);
  });

  test('scope=publish 只更新发布文案，保留封面文字与画面', () => {
    const { plan } = resolvePlatformPlan(cover, 'xiaohongshu');
    const design: CoverAiDesign = {
      scene: '新画面',
      characters: ['新角色'],
      layout: 'top',
      style: 'minimal',
      scrim: { position: 'top', strength: 0.4, coverage: 0.4 },
      typography: {
        brandText: '',
        subtitleText: '',
        badgeText: '',
        headline: { text: '不会覆盖的标题', emphasis: [] },
        headlines: [],
        palette: {
          headlineFill: '#FFFFFF',
          emphasisFill: '#FDE047',
          subtitleFill: '#FFFFFF',
          badgeFill: '#000000',
          badgeText: '#FFFFFF',
        },
      },
      publish: {
        title: '小红书爆款短标题',
        description: '正文内容 #小红书话题',
      },
    };
    const next = applyCoverAiDesign({ template, plan, design, scope: 'publish' });
    expect(next.publishTitle).toBe('小红书爆款短标题');
    expect(next.publishDescription).toBe('正文内容 #小红书话题');
    expect(next.scene).toBe(plan.scene);
    expect(next.headline).toEqual(plan.headline);
  });

  test('尚未设计过的平台（B 站 / 小红书 / 抖音）返回空内容，不继承 YouTube 主封面或文案', () => {
    const richCover = {
      ...cover,
      scene: 'YouTube 英文海报提示词',
      characterNames: ['Zara', 'Milo'],
      assetId: 'yt-asset',
      backgroundVersionId: 'yt-ver',
      publishTexts: {
        en: { title: 'YouTube Title', description: 'YouTube Desc' },
        'zh-Hans': { title: '旧中文标题', description: '旧中文简介' },
      },
    };
    for (const platform of ['bilibili', 'xiaohongshu', 'douyin'] as const) {
      const { plan, initialized } = resolvePlatformPlan(richCover, platform);
      expect(initialized).toBe(false);
      expect(plan.scene).toBe('');
      expect(plan.imagePrompt).toBeUndefined();
      expect(plan.characterNames).toEqual([]);
      expect(plan.assetId).toBeUndefined();
      expect(plan.backgroundVersionId).toBeUndefined();
      expect(plan.publishTitle).toBe('');
      expect(plan.publishDescription).toBe('');
    }
    const { plan: ytPlan } = resolvePlatformPlan(richCover, 'youtube');
    expect(ytPlan.scene).toBe('YouTube 英文海报提示词');
    expect(ytPlan.assetId).toBe('yt-asset');
  });

  test('patchPlatformPlan 修改 youtube 同步顶层兼容字段，修改 wechat 不污染主封面', () => {
    const withWechat = patchPlatformPlan(cover, 'wechat', {
      scene: '视频号 3:4 画面',
      publishTitle: '视频号短标题测试',
    });
    expect(withWechat.platforms?.wechat?.scene).toBe('视频号 3:4 画面');
    expect(withWechat.scene).toBe(cover.scene);

    const withYoutube = patchPlatformPlan(withWechat, 'youtube', {
      scene: 'YouTube 16:9 画面',
    });
    expect(withYoutube.scene).toBe('YouTube 16:9 画面');
    expect(withYoutube.platforms?.wechat?.scene).toBe('视频号 3:4 画面');
  });

  test('coverPosterPrompt 合并精确引号文字、视觉风格、平台安全区与局部微调指令', () => {
    const { plan } = resolvePlatformPlan(cover, 'wechat');
    const designed = applyCoverAiDesign({
      template,
      plan,
      design: {
        scene: '上方留出深绿树荫虚化区域，下方水獭与浣熊在摊位前看着蓝鸟木雕',
        characters: ['小水獭', '小浣熊'],
        layout: 'top',
        style: 'poster',
        visualStyle: '圆润无描边奶油白大字配暖黄强调词，右上半透明细金边胶囊角标',
        scrim: { position: 'top', strength: 0.55, coverage: 0.42 },
        typography: {
          brandText: 'Hello, Wonder! / 你好，奇遇',
          subtitleText: '周末开张啦！',
          badgeText: '第10集',
          headline: { text: '请帮我留一会儿', emphasis: [3, 4, 5, 6] },
          headlines: [{ text: '请帮我留一会儿', emphasis: [3, 4, 5, 6] }],
        },
        publish: {
          title: '周末集市开张啦！',
          description: '摊位刚开张 #你好奇遇',
        },
      },
    });
    expect(designed.posterTexts).toEqual({
      brand: 'Hello, Wonder! / 你好，奇遇',
      subtitle: '周末开张啦！',
      badge: '第10集',
      headline: '请帮我留一会儿',
      emphasis: '留一会儿',
    });
    expect(designed.visualStyle).toContain('半透明细金边胶囊');

    const freshPrompt = coverPosterPrompt({
      template,
      plan: designed,
      aspectRatio: '3:4',
      useSampleReference: true,
    });
    expect(freshPrompt).toContain('"Hello, Wonder! / 你好，奇遇"');
    expect(freshPrompt).toContain('"第10集"');
    expect(freshPrompt).toContain('"周末开张啦！"');
    expect(freshPrompt).toContain('"请帮我留一会儿"（其中 "留一会儿" 用醒目亮色突出强调）');
    expect(freshPrompt).toContain('参考附带的系列示例封面');

    const refinePrompt = coverPosterPrompt({
      template,
      plan: designed,
      aspectRatio: '3:4',
      refineInstruction: '把角标改成第11集，人物稍微放大',
    });
    expect(refinePrompt).toContain('基于第一张参考封面图进行局部微调重绘');
    expect(refinePrompt).toContain('把角标改成第11集，人物稍微放大');
    expect(refinePrompt).toContain('"请帮我留一会儿"');
  });

  test('封面设计预设支持按平台选默认、项目级覆盖和微调提示词拼接', () => {
    expect(DEFAULT_COVER_DESIGN_PRESETS.map((item) => item.id)).toEqual([
      'movie-poster',
      'youtube-impact',
      'magazine-minimal',
      'story-drama',
    ]);
    expect(defaultPresetIdForPlatform('wechat')).toBe('movie-poster');
    expect(defaultPresetIdForPlatform('youtube')).toBe('youtube-impact');
    expect(defaultPresetIdForPlatform('douyin')).toBe('story-drama');

    const customized = resolveCoverDesignPresets({
      ...template,
      designPresets: [
        { id: 'movie-poster', name: '电影海报', prompt: '用户自定义电影海报预设提示词' },
      ],
    });
    expect(customized.find((item) => item.id === 'movie-poster')?.prompt).toBe(
      '用户自定义电影海报预设提示词',
    );
    expect(customized).toHaveLength(4);

    const refined = coverRefinePrompt('原海报提示词：请帮我留一会儿', '把角标改成第11集');
    expect(refined).toContain('把角标改成第11集');
    expect(refined).toContain('原海报提示词：请帮我留一会儿');
  });

  test('linkAssetMentionsInPrompt 自动关联素材名称且不重复嵌套已有标签', () => {
    const linked = linkAssetMentionsInPrompt(
      '右侧的 Milo 拿着铁盒，左侧 @[Zara](v-zara) 看着 Zara 的雨伞。',
      [
        { id: 'v-milo', label: 'Milo' },
        { id: 'v-zara', label: 'Zara' },
      ],
    );
    expect(linked).toBe(
      '右侧的 @[Milo](v-milo) 拿着铁盒，左侧 @[Zara](v-zara) 看着 @[Zara](v-zara) 的雨伞。',
    );
  });
});
