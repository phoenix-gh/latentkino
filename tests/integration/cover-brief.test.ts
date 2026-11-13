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
