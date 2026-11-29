/**
 * 封面文字方案：AI 按剧本写画面描述、出场角色和标题备选；模板与本集封面的默认值和保存。
 */
import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { CoverService } from '../../src/features/cover/service';
import { AuthoringService } from '../../src/features/authoring/service';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

function coverService(fixture: Fixture, reply = '', seen: unknown[] = []) {
  const settings = { resolveModel: () => ({ provider: {}, model: {} }) } as any;
  const llm = {
    generate: async (_provider: unknown, _model: unknown, messages: unknown) => {
      seen.push(messages);
      return reply;
    },
  } as any;
  return new CoverService(fixture.db, fixture.projects, fixture.assets, settings, llm, {} as any);
}

function saveScript(fixture: Fixture, script: string) {
  const old = fixture.projects.workspace(fixture.video.id).video;
  fixture.db.put('video', old.id, { ...old, productionMode: 'storyboard' }, old.revision);
  new AuthoringService(fixture.db, fixture.projects, {} as never, {} as never).save({
    videoId: fixture.video.id,
    stage: 'script',
    content: script,
  });
}

test('编写封面方案', async () =>
  withContinuousFixture(async (fixture) => {
    saveScript(fixture, '[00-02s] 走廊\n画面：Leo 吓得发抖，女巫追过来。');
    const reply = [
      '```json',
      JSON.stringify({
        scene: 'Leo 在昏暗走廊里吓得发抖，女巫从背后扑来',
        characters: ['Leo', '女巫'],
        headlines: [
          { text: 'LEO NEEDS OUT NOW!', emphasis: [3] },
          { text: 'RUN LEO RUN!', emphasis: [2] },
          { text: 'WHO IS BEHIND YOU?', emphasis: [3] },
        ],
      }),
      '```',
    ].join('\n');
    const seen: unknown[] = [];
    const service = coverService(fixture, reply, seen);
    const template = service.getTemplate({ projectId: fixture.project.id });
    service.saveTemplate({
      projectId: fixture.project.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).project.revision,
      template: { ...template, brandText: 'SLOW ENGLISH' },
    });
    const brief = await service.writeBrief({ videoId: fixture.video.id });
    expect(brief.scene).toContain('走廊');
    expect(brief.characterNames).toEqual(['Leo', '女巫']);
    expect(brief.headlines).toHaveLength(3);
    const request = JSON.stringify(seen[0]);
    expect(request).toContain('Leo 吓得发抖');
    expect(request).toContain('SLOW ENGLISH');
  }));

test('强调词越界被忽略', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    const cover = service.get({ videoId: fixture.video.id });
    service.save({
      videoId: fixture.video.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).video.revision,
      cover: { ...cover, headline: { text: 'A B C', emphasis: [7, 1, 1] } },
    });
    expect(service.get({ videoId: fixture.video.id }).headline.emphasis).toEqual([1]);
  }));

test('未保存时给默认值', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    const template = service.getTemplate({ projectId: fixture.project.id });
    expect(template.brandText).toBe(fixture.project.name.toUpperCase());
    expect(service.get({ videoId: fixture.video.id }).layout).toBe(template.defaultLayout);
  }));

test('编写封面方案使用当前版式的构图要求', async () =>
  withContinuousFixture(async (fixture) => {
    const reply = JSON.stringify({
      scene: 'Leo 在右半边',
      characters: [],
      headlines: [{ text: 'RUN LEO RUN!', emphasis: [] }],
    });
    const seen: unknown[] = [];
    const service = coverService(fixture, reply, seen);
    const cover = service.get({ videoId: fixture.video.id });
    service.save({
      videoId: fixture.video.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).video.revision,
      cover: { ...cover, layout: 'left' },
    });
    await service.writeBrief({ videoId: fixture.video.id });
    expect(JSON.stringify(seen[0])).toContain('左侧竖排');
    expect(JSON.stringify(seen[0])).toContain('人物主体放在画面右半边');
    await service.writeBrief({ videoId: fixture.video.id, layout: 'right' });
    expect(JSON.stringify(seen[1])).toContain('右侧竖排');
    expect(service.get({ videoId: fixture.video.id }).layout).toBe('left');
  }));

test('封面保存保留各版式提示词，当前描述优先并校验历史描述类型', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    const cover = service.get({ videoId: fixture.video.id });
    const saved = service.save({
      videoId: fixture.video.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).video.revision,
      cover: {
        ...cover,
        scene: '当前底部描述',
        scenesByLayout: { bottom: '旧底部描述', left: '左侧描述' },
      },
    });
    expect(service.get({ videoId: fixture.video.id }).scenesByLayout).toEqual({
      bottom: '当前底部描述',
      left: '左侧描述',
    });
    expect(() =>
      service.save({
        videoId: fixture.video.id,
        expectedRevision: saved.revision,
        cover: { ...saved.cover!, scenesByLayout: { left: 42 as unknown as string } },
      }),
    ).toThrow('封面数据不正确');
  }));

test('模板保存有版本检查', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    const template = service.getTemplate({ projectId: fixture.project.id });
    expect(() =>
      service.saveTemplate({
        projectId: fixture.project.id,
        expectedRevision: fixture.project.revision + 5,
        template,
      }),
    ).toThrow(/内容已在其他位置更新/);
  }));

test('只有创意简介时请求带上简介', async () =>
  withContinuousFixture(async (fixture) => {
    const old = fixture.projects.workspace(fixture.video.id).video;
    fixture.db.put('video', old.id, { ...old, brief: '奶奶的毛衣被拆成了线团' }, old.revision);
    const reply = JSON.stringify({
      scene: '奶奶举着破毛衣',
      characters: [],
      headlines: [{ text: 'WHAT DID YOU MAKE?', emphasis: [3] }],
    });
    const seen: unknown[] = [];
    await coverService(fixture, reply, seen).writeBrief({ videoId: fixture.video.id });
    expect(JSON.stringify(seen[0])).toContain('奶奶的毛衣被拆成了线团');
  }));

test('保存不覆盖后台写入的字段', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    const stale = service.get({ videoId: fixture.video.id });
    const video = fixture.projects.workspace(fixture.video.id).video;
    fixture.db.put(
      'video',
      video.id,
      { ...video, cover: { ...stale, assetId: 'server-asset', adoptedFileId: 'server-file' } },
      video.revision,
    );
    service.save({
      videoId: fixture.video.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).video.revision,
      cover: { ...stale, assetId: 'client-asset', scene: '新画面' },
    });
    const saved = service.get({ videoId: fixture.video.id });
    expect(saved.scene).toBe('新画面');
    expect(saved.assetId).toBe('server-asset');
    expect(saved.adoptedFileId).toBe('server-file');
  }));

test('designPlatform 按目标平台规范生成完整设计与中文强调下标', async () =>
  withContinuousFixture(async (fixture) => {
    saveScript(fixture, '[00-03s] 集市木摊\n画面：小水獭和小浣熊看着蓝鸟木雕。');
    const reply = JSON.stringify({
      scene: '上方留出深绿树荫虚化区域，下方小水獭和小浣熊站在摊位前欣赏蓝鸟木雕',
      characters: ['小水獭', '小浣熊'],
      layout: 'top',
      style: 'poster',
      visualStyle: '圆润无描边双色大字配顶部暗化渐变与半透明细金边胶囊',
      scrim: { position: 'top', strength: 0.55, coverage: 0.42 },
      typography: {
        brandText: 'Hello, Wonder!\n你好，奇遇',
        subtitleText: '周末开张啦！',
        badgeText: '第10集',
        headline: { text: '请帮我留一会儿', emphasisTexts: ['留一会儿'] },
        headlines: [
          { text: '请帮我留一会儿', emphasisTexts: ['留一会儿'] },
          { text: '周末小摊开张啦', emphasisTexts: ['开张啦'] },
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
        title: '周末小摊开张啦请帮我留一会',
        description: '小摊刚开张就被盯上了！\n#你好奇遇 #英语启蒙',
      },
      rationale: '3:4 海报风',
    });
    const seen: unknown[] = [];
    const service = coverService(fixture, reply, seen);
    const design = await service.designPlatform({
      videoId: fixture.video.id,
      platform: 'wechat',
      aspectRatio: '3:4',
      instruction: '要温暖治愈的电影海报风',
    });
    expect(design.style).toBe('poster');
    expect(design.layout).toBe('top');
    expect(design.visualStyle).toContain('半透明细金边胶囊');
    expect(design.typography.headline).toEqual({
      text: '请帮我留一会儿',
      emphasis: [3, 4, 5, 6],
    });
    expect(design.typography.headlines[1]).toEqual({
      text: '周末小摊开张啦',
      emphasis: [4, 5, 6],
    });
    expect(design.publish.title).toBe('周末小摊开张啦请帮我留一会');
    const requestText = JSON.stringify(seen[0]);
    expect(requestText).toContain('视频号');
    expect(requestText).toContain('要温暖治愈的电影海报风');
  }));

test('designPlatform 支持 LLM 直接输出完整 imagePrompt 并带入自定义预设提示词', async () =>
  withContinuousFixture(async (fixture) => {
    saveScript(fixture, '[00-03s] 集市木摊\n画面：小水獭和小浣熊看着蓝鸟木雕。');
    const reply = JSON.stringify({
      imagePrompt:
        '3:4 竖版动画电影海报：上方 1/3 深绿树荫暗区，居中白色小品牌 "Hello, Wonder! / 你好，奇遇"，右上半透明金边胶囊 "第10集"，大号无描边双色圆体主标题 "请帮我留一会儿"（"留一会儿"为暖黄色），下方 2/3 小水獭与小浣熊在木摊前惊喜看着蓝鸟木雕。',
      characters: ['小水獭', '小浣熊'],
      publish: {
        title: '周末集市开张啦！',
        description: '小摊刚开张就被盯上了！\n#你好奇遇 #英语启蒙',
      },
      rationale: '按电影海报预设直接生成完整出图提示词。',
    });
    const seen: unknown[] = [];
    const service = coverService(fixture, reply, seen);
    const design = await service.designPlatform({
      videoId: fixture.video.id,
      platform: 'wechat',
      aspectRatio: '3:4',
      presetId: 'movie-poster',
      presetPrompt: '我自定义的暖色调电影海报规则',
      instruction: '右上角标写第10集',
    });
    expect(design.imagePrompt).toContain('"请帮我留一会儿"');
    expect(design.characters).toEqual(['小水獭', '小浣熊']);
    expect(design.publish.title).toBe('周末集市开张啦！');
    const requestText = JSON.stringify(seen[0]);
    expect(requestText).toContain('我自定义的暖色调电影海报规则');
    expect(requestText).toContain('右上角标写第10集');
  }));

test('多平台采用封面各自记录 adoptedFileId，互不覆盖', async () =>
  withContinuousFixture(async (fixture) => {
    const service = coverService(fixture);
    const ytFile = await fixture.assets.media.writeBuffer(Buffer.from('yt'), '.png');
    const wechatFile = await fixture.assets.media.writeBuffer(Buffer.from('wx'), '.png');
    const first = service.adopt({
      videoId: fixture.video.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).video.revision,
      fileId: ytFile.id,
      platform: 'youtube',
    });
    const second = service.adopt({
      videoId: fixture.video.id,
      expectedRevision: first.revision,
      fileId: wechatFile.id,
      platform: 'wechat',
    });
    expect(second.cover?.adoptedFileId).toBe(wechatFile.id);
    expect(second.cover?.platforms?.youtube?.adoptedFileId).toBe(ytFile.id);
    expect(second.cover?.platforms?.wechat?.adoptedFileId).toBe(wechatFile.id);
  }));
