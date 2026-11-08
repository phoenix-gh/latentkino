import { expect, test } from 'vitest';
import { parseBRollMarkers, storyText } from '../../src/features/b-roll/markers';
import { authoringValues } from '../../src/features/prompts/context';

const SCRIPT = [
  '第 3 场　内景. 厨房 - 上午',
  '',
  'Max 打翻了牛奶。',
  '',
  'Max',
  '(着急)',
  "I didn't mean to!",
  "【B-roll】讲解：I didn't mean to —— 道歉说不是故意的",
  '',
  '第 4 场　外景. 院子 - 下午',
  '【B-roll】空镜: 院子里的秋千慢慢晃',
  'Mia: Hurry up!',
  '【B-roll】随便拍点什么',
].join('\n');

test('reads each marker with its kind, design, scene and the line spoken just above it', () => {
  expect(parseBRollMarkers(SCRIPT)).toEqual([
    {
      index: 0,
      kind: '讲解',
      design: "I didn't mean to —— 道歉说不是故意的",
      key: "讲解：I didn't mean to —— 道歉说不是故意的",
      scene: '第 3 场',
      sourceLine: "I didn't mean to!",
    },
    {
      index: 1,
      kind: '空镜',
      design: '院子里的秋千慢慢晃',
      key: '空镜：院子里的秋千慢慢晃',
      scene: '第 4 场',
    },
    {
      index: 2,
      kind: '其他',
      design: '随便拍点什么',
      key: '其他：随便拍点什么',
      scene: '第 4 场',
      sourceLine: 'Hurry up!',
    },
  ]);
});

test('action paragraphs are not taken as the spoken line', () => {
  const markers = parseBRollMarkers(
    ['第 1 场　内景. 客厅', 'Tom', 'Hello!', 'Tom 坐下来。', '【B-roll】特写：沙发'].join('\n'),
  );
  // 动作描述不是台词，原句仍是上方最近的台词。
  expect(markers[0].sourceLine).toBe('Hello!');
});

test('story text drops the marker lines and keeps everything else', () => {
  const story = storyText(SCRIPT);
  expect(story).not.toContain('【B-roll】');
  expect(story).toContain("I didn't mean to!");
  expect(story).toContain('Mia: Hurry up!');
});

test('prompt values carry the script without B-roll markers', () => {
  const values = authoringValues({
    creative: '',
    spec: { aspectRatio: '16:9', width: 1920, height: 1080, fps: 24, targetSeconds: 30 },
    style: '',
    script: SCRIPT,
    assets: [],
  });
  expect(values.script).not.toContain('【B-roll】');
  expect(values.context_json).not.toContain('B-roll');
});
