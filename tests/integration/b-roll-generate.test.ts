import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import type { SettingsService } from '../../src/features/settings/service';
import type { LlmClient } from '../../src/features/authoring/llm-client';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];
type Message = { role: string; content: unknown };

const SCRIPT = [
  '第 3 场　内景. 厨房 - 上午',
  'Max',
  "I didn't mean to!",
  "【B-roll】讲解：I didn't mean to —— 道歉说不是故意的",
  'Mia',
  'Hurry up!',
  '【B-roll】讲解：Hurry up —— 催别人快点',
].join('\n');

function seed(fixture: Fixture, script = SCRIPT) {
  const video = fixture.projects.createVideo({ projectId: fixture.project.id, title: '分镜' });
  for (const [stage, content] of [
    ['script', script],
    [
      'storyboard',
      [
        {
          title: '第 3 场 · 厨房',
          description: '打翻牛奶',
          seconds: 4,
          shots: [{ start: 0, end: 4, text: '近景，Max（男童声）说："I didn\'t mean to!"' }],
        },
      ],
    ],
  ] as const)
    fixture.db.put(
      'stage',
      randomUUID(),
      { videoId: video.id, stage, content, status: 'confirmed', dependencyIds: [] },
      0,
      video.id,
    );
  const board = new StoryboardService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    {} as never,
    {} as never,
    {} as never,
  );
  const shots = () => board.get({ videoId: video.id }).shots;
  shots();
  return { videoId: video.id, shots };
}

function setup(fixture: Fixture, reply: string) {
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

function item(index: number, text: string) {
  return {
    index,
    title: `讲解 · ${index}`,
    description: '讲解',
    shots: [{ start: 0, end: 5, text }],
    seconds: 5,
    ambience: '',
    assetNames: [],
    graphic: { template: 'card', lines: ['表达', 'Meaning: 意思'] },
  };
}

test('generates one B-roll segment per marker with the line read from the script', async () =>
  withContinuousFixture(async (fixture) => {
    const { videoId, shots } = seed(fixture);
    const reply = JSON.stringify([
      item(0, 'Max 说："It means: not on purpose."'),
      item(1, 'Mia 说："Go faster!"'),
    ]);
    const { authoring, requests } = setup(fixture, '```json\n' + reply + '\n```');
    const result = await authoring.generateBRoll({ videoId });
    expect(result.generated).toBe(2);
    expect(result.missing).toEqual([]);
    const [system, task] = requests[0].map((message) => String(message.content));
    expect(system).toContain('只返回 JSON 数组，每项对应一条 B-roll 设计');
    expect(task).toContain('"sourceLine":"I didn\'t mean to!"');
    expect(task).toContain('Hurry up —— 催别人快点');
    // 主线剧本部分不再含标记行；主线镜头文字（含声音描述）带给模型。
    expect(task.split('主线剧本')[1]).not.toContain('【B-roll】');
    expect(task).toContain('Max（男童声）');
    const bRoll = shots().filter((shot) => shot.bRollKey);
    expect(bRoll.map((shot) => [shot.title, shot.sourceLine, shot.roll])).toEqual([
      ['讲解 · 0', "I didn't mean to!", 'b-roll'],
      ['讲解 · 1', 'Hurry up!', 'b-roll'],
    ]);
    expect(bRoll[0].graphic).toEqual({ template: 'card', lines: ['表达', 'Meaning: 意思'] });
  }));

test('markers the model left out are reported and the rest are written', async () =>
  withContinuousFixture(async (fixture) => {
    const { videoId, shots } = seed(fixture);
    const { authoring } = setup(fixture, JSON.stringify([item(0, 'Max 说："Hi"')]));
    const result = await authoring.generateBRoll({ videoId });
    expect(result.generated).toBe(1);
    expect(result.missing).toEqual(['讲解：Hurry up —— 催别人快点']);
    expect(shots().filter((shot) => shot.bRollKey)).toHaveLength(1);
  }));

test('invalid replies leave the storyboard unchanged', async () =>
  withContinuousFixture(async (fixture) => {
    const { videoId, shots } = seed(fixture);
    const before = JSON.stringify(shots());
    for (const reply of [
      'not json',
      JSON.stringify([item(0, 'a'), item(0, 'b')]),
      JSON.stringify([item(5, 'a')]),
      JSON.stringify([{ ...item(0, ''), shots: [] }]),
    ]) {
      const { authoring } = setup(fixture, reply);
      await expect(authoring.generateBRoll({ videoId })).rejects.toThrow();
      expect(JSON.stringify(shots())).toBe(before);
    }
  }));

test('a script without markers is rejected without calling the model', async () =>
  withContinuousFixture(async (fixture) => {
    const { videoId } = seed(fixture, '第 1 场\nMax\nHi!');
    const { authoring, requests } = setup(fixture, '[]');
    await expect(authoring.generateBRoll({ videoId })).rejects.toThrow(/没有 B-roll 设计/);
    expect(requests).toHaveLength(0);
  }));
