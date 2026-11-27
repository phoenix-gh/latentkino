import { expect, test } from 'vitest';
import { writeH3FixedPrompt, type H3FixedInput } from '../../src/features/prompts/h3-fixed-adapter';

const references: H3FixedInput['references'] = [
  {
    number: 1,
    assetVersionId: 'v-lili',
    inputRole: 'character',
    name: '栗栗',
    summary: '圆球一样的小刺猬。',
  },
  {
    number: 2,
    assetVersionId: 'v-dazui',
    inputRole: 'character',
    name: '大嘴',
    summary: '瘦高的鹈鹕',
  },
  {
    number: 3,
    assetVersionId: 'v-cliff',
    inputRole: 'scene',
    name: '悬崖崖顶',
    summary: '侧面平视的崖顶。',
  },
];

const beats: H3FixedInput['beats'] = [
  { start: 0, text: '@[栗栗](v-lili)面部特写，瞪着崖下，响起一声短促的绷弦音' },
  { start: 2.5, text: '中景，@[栗栗](v-lili)猛地缩成刺球，@[大嘴](v-dazui)拍翅悬停' },
  { start: 5, text: '@[大嘴](v-dazui)托着喉囊滑向谷底，耳边呼呼风声' },
];

const base: H3FixedInput = {
  mode: 'Reference',
  seconds: 7,
  summary: '栗栗缩成刺球撞岩反弹，又落回@[大嘴](v-dazui)的喉囊。',
  beats,
  references,
  visualStyle: '三维卡通',
  ambience: '崖顶的风声和远处的鸟鸣',
};

test('reference mode defines subjects from pictures and keeps the storyboard text', () => {
  const prompt = writeH3FixedPrompt(base);
  // 照 H3 指引：场景标明是场景，角色直接写名字。
  expect(prompt).toContain('<Subject 1> 是 <Picture 1> 中的栗栗：圆球一样的小刺猬。');
  expect(prompt).toContain('<Subject 2> 是 <Picture 2> 中的大嘴：瘦高的鹈鹕。');
  expect(prompt).toContain('<Subject 3> 是 <Picture 3> 中的场景“悬崖崖顶”：侧面平视的崖顶。');
  expect(prompt).toContain(
    'summary:\n[reference generation] 生成 7.00 秒、3 个镜头的视频。栗栗缩成刺球撞岩反弹，又落回<Subject 2>的喉囊。',
  );
  // 照 H3 指引：括号里逐个列出镜头，标记后写“ - ”和保留的内容；场景默认部分保留并列出全部镜头。
  expect(prompt).toContain(
    '<Subject 3> (appears in [Shot 1], [Shot 2], [Shot 3]): partially_preserved - 保留参考图中环境的主要空间布局、建筑陈设和材质风格；机位、构图、景别、光影和天气按各镜头描述变化。',
  );
  expect(prompt).toContain(
    '<Subject 2> (appears in [Shot 2], [Shot 3]): fully_preserved - 保留角色的外貌、体型、配色、服装和标志性特征；姿态、表情、动作和受光按镜头描述变化，不照搬参考图的站姿和背景。',
  );
  expect(prompt).not.toContain('贯穿全部镜头');
  expect(prompt).toContain(
    'detailed_description:\n画面风格：三维卡通。\n[Shot 1] <Subject 1>面部特写',
  );
  expect(prompt).toContain('[Shot 2] At 00:02.500，中景，<Subject 1>猛地缩成刺球');
});

test('sounds stay in the shot text and the ambience fills the soundscape', () => {
  const prompt = writeH3FixedPrompt(base);
  // 声音写在镜头文字里，原样保留，不再追加“声音：”。
  expect(prompt).toContain('[Shot 1] <Subject 1>面部特写，瞪着崖下，响起一声短促的绷弦音。');
  expect(prompt).not.toContain('声音：');
  expect(prompt).toContain('overall_soundscape:\n崖顶的风声和远处的鸟鸣。');
  // 没有填环境声时才写 N/A。
  expect(writeH3FixedPrompt({ ...base, ambience: '' })).toContain('overall_soundscape:\nN/A');
  expect(prompt).toContain('non_diegetic_music:\nN/A');
});

test('keyframes anchor only their own shot', () => {
  const prompt = writeH3FixedPrompt({
    ...base,
    references: [
      ...references,
      {
        number: 4,
        assetVersionId: 'k1',
        inputRole: 'first_frame',
        name: '首帧',
        summary: '',
        shot: 1,
      },
      {
        number: 5,
        assetVersionId: 'k3',
        inputRole: 'keyframe',
        name: '关键帧',
        summary: '',
        shot: 3,
      },
    ],
  });
  expect(prompt).toContain('[reference generation + keyframe completion]');
  expect(prompt).toContain('<Picture 4> 是 [Shot 1] 的首帧。');
  expect(prompt).toContain('<Picture 5> 是 [Shot 3] 的关键帧。');
  expect(prompt).toContain(
    '<Picture 4> ([Shot 1] first frame): fully_preserved - 镜头从这个画面开始，保留其构图、站位和光线。',
  );
  expect(prompt).toContain(
    '<Picture 5> ([Shot 3] keyframe): fully_preserved - 这个镜头的画面以它为准，保留其构图、站位和光线。',
  );
  expect(prompt).toContain('[Shot 1] 镜头从 <Picture 4> 开始。<Subject 1>面部特写');
  expect(prompt).toContain('[Shot 3] At 00:05.000，本镜头的关键帧对应 <Picture 5>。<Subject 2>');
  expect(prompt.match(/<Picture 5>/g)).toHaveLength(3);
  expect(prompt.match(/<Picture 4>/g)).toHaveLength(3);
});

test('a grid storyboard is a picture that only guides shot design', () => {
  const prompt = writeH3FixedPrompt({
    ...base,
    references: [
      ...references,
      { number: 4, assetVersionId: 'g', inputRole: 'storyboard', name: '故事板', summary: '' },
    ],
  });
  expect(prompt).toContain('<Picture 4> 是宫格故事板，只参考其中的镜头设计');
  expect(prompt).toContain(
    '<Picture 4> (storyboard reference): weak_reference - 只参考镜头设计、景别和运镜，不复制画面。',
  );
});

test('first-frame mode writes the H3 alignment instruction and the three core fields', () => {
  const prompt = writeH3FixedPrompt({
    ...base,
    mode: 'I2VA',
    references: [
      {
        number: 1,
        assetVersionId: 'k1',
        inputRole: 'first_frame',
        name: '首帧',
        summary: '',
        shot: 1,
      },
    ],
  });
  expect(
    prompt.startsWith(
      'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.',
    ),
  ).toBe(true);
  expect(prompt).toContain('integrated_multimodal_description: 画面风格：三维卡通。 [Shot 1] ');
  expect(prompt).toContain('overall_soundscape: 崖顶的风声和远处的鸟鸣。');
});

test('a subject only named in an off-camera sentence does not appear in that shot', () => {
  // 旧规划的开场镜头会写“镜头外，……”，那里点名的角色并不在这个镜头的画面里。
  const prompt = writeH3FixedPrompt({
    ...base,
    beats: [
      { start: 0, text: '@[栗栗](v-lili)面部特写；镜头外，@[大嘴](v-dazui)在崖沿外拍翅。栗栗瞪眼' },
      ...beats.slice(1),
    ],
  });
  expect(prompt).toContain('<Subject 2> (appears in [Shot 2], [Shot 3])');
});

test('参考音频在 subject_definitions 中写成对应角色的音色定义', () => {
  const prompt = writeH3FixedPrompt({
    ...base,
    voices: [
      { audioNumber: 1, subjectNumber: 2, speaker: 'S1', description: '低沉沙哑的男声' },
      { audioNumber: 2, subjectNumber: 1, speaker: 'S2', description: '' },
    ],
  });
  const definitions = prompt.split('\n\n')[0];

  expect(definitions).toContain('<Audio 1> 是 <Subject 2>（S1）的音色参考：低沉沙哑的男声。');
  expect(definitions).toContain('<Audio 2> 是 <Subject 1>（S2）的音色参考。');
});

test('没有参考音频时提示词保持不变', () => {
  expect(writeH3FixedPrompt({ ...base, voices: [] })).toBe(writeH3FixedPrompt(base));
});
