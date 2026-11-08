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
  '第 1 场　内景. 厨房 - 上午',
  '【冷开场】',
  'Tom 端着蛋糕摔倒。',
  'Tom',
  'Oh no!',
  '【B-roll】讲解：Oh no —— 表示糟糕',
].join('\n');

function seed(fixture: Fixture) {
  const video = fixture.projects.createVideo({ projectId: fixture.project.id, title: '分镜' });
  for (const [stage, content] of [
    ['script', SCRIPT],
    [
      'storyboard',
      [
        {
          title: '第 1 场 · 厨房',
          description: '蛋糕事故',
          seconds: 6,
          shots: [
            { start: 0, end: 3, text: 'Tom 端着蛋糕走来' },
            { start: 3, end: 6, text: 'Tom 摔倒，蛋糕飞出去，Tom 说："Oh no!"' },
          ],
        },
        { title: '第 2 场 · 客厅', description: '收拾', seconds: 4, shots: [] },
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
  new StoryboardService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    {} as never,
    {} as never,
    {} as never,
  ).get({ videoId: video.id });
  return { videoId: video.id, segments: fixture.projects.workspace(video.id).segments };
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

const coldOpen = (suggestions: unknown[], seconds = 2.5) => ({
  kind: '冷开场',
  title: 'Tom 摔倒',
  hint: 'Tom 端着蛋糕摔倒 / Oh no!',
  placement: 'start',
  seconds,
  suggestions,
});

test('the model sees the script and the segment list and its notes come back with segment ids', async () =>
  withContinuousFixture(async (fixture) => {
    const { videoId, segments } = seed(fixture);
    const reply = JSON.stringify([coldOpen([{ segment: 1, start: 2.7, end: 5.5 }])]);
    const { authoring, requests } = setup(fixture, '```json\n' + reply + '\n```');
    const { notes } = await authoring.analyzeEditNotes({ videoId });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      kind: '冷开场',
      title: 'Tom 摔倒',
      placement: 'start',
      durationUs: 2_500_000,
      suggestions: [{ segmentId: segments[0].id, inUs: 2_700_000, outUs: 5_500_000 }],
    });
    expect(notes[0].id).toBeTruthy();
    const [system, task] = requests[0].map((message) => String(message.content));
    expect(system).toContain('只返回 JSON 数组，每项一个剪辑占位');
    expect(task).toContain('【冷开场】');
    expect(task).not.toContain('【B-roll】');
    expect(task).toContain('第 1 场 · 厨房');
    expect(task).toContain('Tom 摔倒，蛋糕飞出去');
  }));

test('suggestions outside the segment list or its length are dropped, the note stays', async () =>
  withContinuousFixture(async (fixture) => {
    const { videoId } = seed(fixture);
    const reply = JSON.stringify([
      coldOpen(
        [
          { segment: 9, start: 0, end: 1 },
          { segment: 1, start: 5, end: 8 },
          { segment: 2, start: 1, end: 0.5 },
        ],
        30,
      ),
    ]);
    const { authoring } = setup(fixture, reply);
    const { notes } = await authoring.analyzeEditNotes({ videoId });
    expect(notes[0].suggestions).toEqual([]);
    // 建议时长夹到 10 秒以内。
    expect(notes[0].durationUs).toBe(10_000_000);
  }));

test('an empty list is a valid answer and invalid replies are errors', async () =>
  withContinuousFixture(async (fixture) => {
    const { videoId } = seed(fixture);
    const empty = setup(fixture, '[]');
    expect((await empty.authoring.analyzeEditNotes({ videoId })).notes).toEqual([]);
    const broken = setup(fixture, 'not json');
    await expect(broken.authoring.analyzeEditNotes({ videoId })).rejects.toThrow(/剪辑占位/);
  }));
