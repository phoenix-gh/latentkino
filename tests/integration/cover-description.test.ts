/**
 * 视频简介：AI 按剧本、封面标题和系列简介要求，为选中的每种语言写发布用的标题与简介。
 * 回复按 “=== 语言代码 ===” 分段，每段首行为标题、其余为简介。
 */
import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { CoverService } from '../../src/features/cover/service';
import { AuthoringService } from '../../src/features/authoring/service';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

function coverService(fixture: Fixture, reply: string, seen: unknown[] = []) {
  const settings = { resolveModel: () => ({ provider: {}, model: {} }) } as any;
  const llm = {
    generate: async (_provider: unknown, _model: unknown, messages: unknown) => {
      seen.push(messages);
      return reply;
    },
  } as any;
  return new CoverService(fixture.db, fixture.projects, fixture.assets, settings, llm, {} as any);
}

function withBrief(fixture: Fixture) {
  const old = fixture.projects.workspace(fixture.video.id).video;
  fixture.db.put('video', old.id, { ...old, brief: '蔬菜大战' }, old.revision);
}

const ENGLISH = [
  "Leo Didn't Like Mom's Vegetable Dish... Will He Change His Mind?! | Slow English (A2)",
  '',
  'What happens when Leo refuses to eat the vegetables?',
  '',
  '---',
  '',
  '📚 What you can learn in this video:',
  '',
  '✅ Vocabulary for vegetables',
].join('\n');

const CHINESE = [
  'Leo 不爱吃蔬菜，他会改变主意吗？| 慢速英语 (A2)',
  '',
  'Leo 不肯吃妈妈做的蔬菜……',
].join('\n');

test('按剧本和系列简介要求写多种语言的标题与简介', async () =>
  withContinuousFixture(async (fixture) => {
    const old = fixture.projects.workspace(fixture.video.id).video;
    fixture.db.put('video', old.id, { ...old, productionMode: 'storyboard' }, old.revision);
    new AuthoringService(fixture.db, fixture.projects, {} as never, {} as never).save({
      videoId: fixture.video.id,
      stage: 'script',
      content: '[00-02s] 餐桌\n画面：Leo 把蔬菜推开。',
    });
    const seen: unknown[] = [];
    const reply = ['=== en ===', ENGLISH, '', '=== zh-Hans ===', CHINESE].join('\n');
    const service = coverService(fixture, reply, seen);
    const template = service.getTemplate({ projectId: fixture.project.id });
    service.saveTemplate({
      projectId: fixture.project.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).project.revision,
      template: { ...template, descriptionGuide: '频道名 Grace Daily English' },
    });
    const cover = service.get({ videoId: fixture.video.id });
    service.save({
      videoId: fixture.video.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).video.revision,
      cover: { ...cover, headline: { text: 'LEO HATES VEGGIES!', emphasis: [] } },
    });

    const result = await service.writeDescription({
      videoId: fixture.video.id,
      languages: ['en', 'zh-Hans'],
    });
    expect(result.en?.title).toBe(
      "Leo Didn't Like Mom's Vegetable Dish... Will He Change His Mind?! | Slow English (A2)",
    );
    expect(result.en?.description.startsWith('What happens when Leo')).toBe(true);
    expect(result.en?.description.endsWith('✅ Vocabulary for vegetables')).toBe(true);
    expect(result['zh-Hans']?.title).toBe('Leo 不爱吃蔬菜，他会改变主意吗？| 慢速英语 (A2)');
    expect(result['zh-Hans']?.description).toBe('Leo 不肯吃妈妈做的蔬菜……');
    const request = JSON.stringify(seen[0]);
    expect(request).toContain('Leo 把蔬菜推开');
    expect(request).toContain('Grace Daily English');
    expect(request).toContain('LEO HATES VEGGIES!');
    expect(request).toContain('zh-Hans（简体中文）');
  }));

test('只要一种语言时，回复没有分段标记也能解析，代码块会去掉', async () =>
  withContinuousFixture(async (fixture) => {
    withBrief(fixture);
    const service = coverService(fixture, ['```text', ENGLISH, '```'].join('\n'));
    const result = await service.writeDescription({ videoId: fixture.video.id, languages: ['en'] });
    expect(result.en?.title).toContain('| Slow English (A2)');
    expect(result.en?.description.endsWith('✅ Vocabulary for vegetables')).toBe(true);
  }));

test('缺了某种语言或只有标题时报错', async () =>
  withContinuousFixture(async (fixture) => {
    withBrief(fixture);
    const missing = coverService(fixture, ['=== en ===', ENGLISH].join('\n'));
    await expect(
      missing.writeDescription({ videoId: fixture.video.id, languages: ['en', 'ja'] }),
    ).rejects.toMatchObject({ code: 'INVALID_VIDEO_DESCRIPTION' });
    const titleOnly = coverService(fixture, 'Only A Title');
    await expect(
      titleOnly.writeDescription({ videoId: fixture.video.id, languages: ['en'] }),
    ).rejects.toMatchObject({ code: 'INVALID_VIDEO_DESCRIPTION' });
  }));

test('语言为空或不支持时不调用模型', async () =>
  withContinuousFixture(async (fixture) => {
    withBrief(fixture);
    const seen: unknown[] = [];
    const service = coverService(fixture, ENGLISH, seen);
    await expect(
      service.writeDescription({ videoId: fixture.video.id, languages: [] }),
    ).rejects.toMatchObject({ code: 'INVALID_LANGUAGE' });
    await expect(
      service.writeDescription({ videoId: fixture.video.id, languages: ['xx'] }),
    ).rejects.toMatchObject({ code: 'INVALID_LANGUAGE' });
    expect(seen).toHaveLength(0);
  }));

test('没有剧本也没有创意简介时不调用模型', async () =>
  withContinuousFixture(async (fixture) => {
    const old = fixture.projects.workspace(fixture.video.id).video;
    fixture.db.put('video', old.id, { ...old, brief: '' }, old.revision);
    const seen: unknown[] = [];
    const service = coverService(fixture, ENGLISH, seen);
    await expect(
      service.writeDescription({ videoId: fixture.video.id, languages: ['en'] }),
    ).rejects.toMatchObject({ code: 'SCRIPT_MISSING' });
    expect(seen).toHaveLength(0);
  }));

test('其他语言按简体中文的标题和简介翻译', async () =>
  withContinuousFixture(async (fixture) => {
    const seen: unknown[] = [];
    const reply = [
      '=== en ===',
      ENGLISH,
      '',
      '=== ja ===',
      'レオは野菜が嫌い？！',
      '',
      'レオは……',
    ].join('\n');
    const service = coverService(fixture, reply, seen);
    const cover = service.get({ videoId: fixture.video.id });
    service.save({
      videoId: fixture.video.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).video.revision,
      cover: {
        ...cover,
        publishTexts: {
          'zh-Hans': { title: 'Leo 不爱吃蔬菜？！', description: 'Leo 不肯吃蔬菜……' },
        },
      },
    });
    const result = await service.translateDescription({
      videoId: fixture.video.id,
      languages: ['en', 'ja'],
    });
    expect(result.ja).toEqual({ title: 'レオは野菜が嫌い？！', description: 'レオは……' });
    expect(result.en?.title).toContain('| Slow English (A2)');
    const request = JSON.stringify(seen[0]);
    expect(request).toContain('Leo 不肯吃蔬菜……');
    expect(request).toContain('ja（日语）');
  }));

test('简体中文还没写好时不能翻译，不调用模型', async () =>
  withContinuousFixture(async (fixture) => {
    const seen: unknown[] = [];
    const service = coverService(fixture, ENGLISH, seen);
    await expect(
      service.translateDescription({ videoId: fixture.video.id, languages: ['en'] }),
    ).rejects.toMatchObject({ code: 'SOURCE_MISSING' });
    await expect(
      service.translateDescription({ videoId: fixture.video.id, languages: ['zh-Hans'] }),
    ).rejects.toMatchObject({ code: 'INVALID_LANGUAGE' });
    expect(seen).toHaveLength(0);
  }));
