/**
 * 按简述重写一个分镜段的镜头：沿用当前方案“分镜设计”的系统提示词作为写镜头的规矩，
 * 任务里给出本段简述、时长和前后段的衔接镜头；结果按本段时长规整后返回，不直接写库。
 */
import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { PromptOverrideService } from '../../src/features/prompts/overrides';
import { StoryboardService } from '../../src/features/storyboard/service';
import type { LlmClient } from '../../src/features/authoring/llm-client';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];
type Message = { role: string; content: unknown };

/** 连续镜头夹具的视频不是分镜制作，另建一个分镜视频。 */
function seed(fixture: Fixture) {
  const video = fixture.projects.createVideo({ projectId: fixture.project.id, title: '分镜' });
  fixture.db.put(
    'stage',
    randomUUID(),
    {
      videoId: video.id,
      stage: 'storyboard',
      content: [
        {
          title: '门前',
          description: '女孩来到门前',
          seconds: 3,
          shots: [
            { start: 0, end: 1, text: '女孩走近' },
            { start: 1, end: 3, text: '女孩抬手敲门' },
          ],
        },
        {
          title: '屋里',
          description: '女孩推门进屋，被吓了一跳',
          seconds: 5,
          ambience: '屋里很安静',
          shots: [{ start: 0, end: 5, text: '女孩推门' }],
        },
        {
          title: '院子',
          description: '女孩跑回院子',
          seconds: 4,
          shots: [{ start: 0, end: 4, text: '女孩冲出门口' }],
        },
      ],
      status: 'pending_confirmation',
      dependencyIds: [],
    },
    0,
    video.id,
  );
  const storyboard = new StoryboardService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    {} as never,
    {} as never,
    {} as never,
  );
  return { videoId: video.id, shots: storyboard.get({ videoId: video.id }).shots };
}

function setup(fixture: Fixture, reply: string) {
  // 只验证提示词组装和结果处理，文字模型由下面的 generate 代替。
  const settings = {
    resolveModel: () => ({ provider: {}, model: {} }),
  } as unknown as SettingsService;
  const requests: Message[][] = [];
  const generate = async (_provider: unknown, _model: unknown, messages: Message[]) => {
    requests.push(messages);
    return reply;
  };
  const authoring = new AuthoringService(fixture.db, fixture.projects, settings, {
    generate,
  } as unknown as LlmClient);
  return { authoring, requests };
}

test('重写用分镜设计的规矩，任务里有本段简述、时长和前后段的衔接镜头', async () =>
  withContinuousFixture(async (fixture) => {
    new PromptOverrideService(fixture.db).save({
      path: 'schemes/general/storyboard.md',
      systemPrompt: '分镜规矩甲。{{output_requirements}}',
      taskPrompt: '{{script}}',
      expectedRevision: 0,
    });
    const { videoId, shots } = seed(fixture);
    const { authoring, requests } = setup(
      fixture,
      JSON.stringify({ shots: [{ start: 0, end: 5, text: '女孩推门' }], ambience: '风声' }),
    );
    await authoring.rewriteBoardShots({ videoId, shotId: shots[1].id });
    const [system, task] = requests[0].map((message) => String(message.content));
    expect(system).toContain('分镜规矩甲。');
    // 整集分镜的输出要求（JSON 数组）不带进来，换成只输出本段镜头的要求。
    expect(system).not.toContain('只返回 JSON 数组');
    expect(system).toContain('只返回 JSON 对象');
    expect(task).toContain('女孩推门进屋，被吓了一跳');
    expect(task).toContain('5 秒');
    expect(task).toContain('女孩抬手敲门');
    expect(task).toContain('女孩冲出门口');
  }));

test('重写结果按本段时长首尾相接，换成新的镜头，库里的分镜段不变', async () =>
  withContinuousFixture(async (fixture) => {
    const { videoId, shots } = seed(fixture);
    const reply = JSON.stringify({
      shots: [
        { start: 0, end: 2, text: '女孩推开门' },
        { start: 2, end: 4, text: '女孩吓得往后一跳' },
      ],
      ambience: '屋里的钟滴答作响',
    });
    const { authoring } = setup(fixture, '```json\n' + reply + '\n```');
    const result = await authoring.rewriteBoardShots({
      videoId,
      shotId: shots[1].id,
    });
    expect(result.ambience).toBe('屋里的钟滴答作响');
    expect(result.shots.map(({ start, end, text }) => ({ start, end, text }))).toEqual([
      { start: 0, end: 2, text: '女孩推开门' },
      { start: 2, end: 5, text: '女孩吓得往后一跳' },
    ]);
    expect(result.shots.every((beat) => beat.id && beat.id !== shots[1].shots[0].id)).toBe(true);
    const saved = new StoryboardService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      {} as never,
      {} as never,
      {} as never,
    ).get({ videoId }).shots[1];
    expect(saved.shots.map((beat) => beat.text)).toEqual(['女孩推门']);
  }));

test('模型没有返回任何镜头时报错，不清空本段', async () =>
  withContinuousFixture(async (fixture) => {
    const { videoId, shots } = seed(fixture);
    const { authoring } = setup(fixture, JSON.stringify({ shots: [], ambience: '' }));
    await expect(authoring.rewriteBoardShots({ videoId, shotId: shots[1].id })).rejects.toThrow(
      '没有返回镜头',
    );
  }));

test('重写以当前制作中的分镜为准：带上本段现有镜头和全片各段简述，不带剧本', async () =>
  withContinuousFixture(async (fixture) => {
    const { videoId, shots } = seed(fixture);
    // 剧本是早期规划材料，制作中改过的分镜以当前内容为准。
    fixture.db.put(
      'stage',
      randomUUID(),
      {
        videoId,
        stage: 'script',
        content: '剧本里早已改掉的旧情节',
        status: 'confirmed',
        dependencyIds: [],
      },
      0,
      videoId,
    );
    const { authoring, requests } = setup(
      fixture,
      JSON.stringify({ shots: [{ start: 0, end: 5, text: '女孩推门' }], ambience: '风声' }),
    );
    await authoring.rewriteBoardShots({ videoId, shotId: shots[1].id });
    const [system, task] = requests[0].map((message) => String(message.content));
    const request = system + task;
    expect(request).not.toContain('剧本里早已改掉的旧情节');
    expect(system).toContain('不参考剧本');
    // 本段现有镜头带时间，供按简述增删改。
    expect(task).toContain('现有镜头');
    expect(task).toContain('00-05s：女孩推门');
    // 全片各段当前的标题和简述。
    expect(task).toContain('门前：女孩来到门前');
    expect(task).toContain('院子：女孩跑回院子');
  }));
