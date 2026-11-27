import { expect, test } from 'vitest';
import { writeH3FixedPrompt, type H3FixedInput } from '../../src/features/prompts/h3-fixed-adapter';

const forestInput: H3FixedInput = {
  mode: 'Reference',
  seconds: 5,
  summary: '@[小夏](girl-version)走进@[森林](forest-version)',
  beats: [{ start: 0, text: '@[小夏](girl-version)沿@[森林](forest-version)的小路前进' }],
  references: [
    {
      number: 1,
      assetVersionId: 'girl-version',
      inputRole: 'character',
      name: '小夏',
      summary: '穿黄色雨衣的女孩',
    },
    {
      number: 2,
      assetVersionId: 'forest-version',
      inputRole: 'scene',
      name: '森林',
      summary: '高大的树木围绕着一条林间小路',
    },
  ],
  visualStyle: '',
  ambience: '',
};

test('forest is explicitly defined as a scene with consistent references across H3 sections', () => {
  const prompt = writeH3FixedPrompt(forestInput);

  expect(prompt).toContain('<Subject 1> 是 <Picture 1> 中的小夏：穿黄色雨衣的女孩。');
  expect(prompt).toContain(
    '<Subject 2> 是 <Picture 2> 中的场景“森林”：高大的树木围绕着一条林间小路。',
  );
  expect(prompt).toContain('<Subject 1>走进<Subject 2>。');
  expect(prompt).toContain('[Shot 1] <Subject 1>沿<Subject 2>的小路前进。');
  expect(prompt).toContain(
    '<Subject 2> (appears in [Shot 1]): partially_preserved - 保留参考图中环境的主要空间布局、建筑陈设和材质风格；机位、构图、景别、光影和天气按各镜头描述变化。',
  );
});

test('scene definitions identify the environment even without an asset description', () => {
  const prompt = writeH3FixedPrompt({
    ...forestInput,
    references: [{ ...forestInput.references[1], summary: '' }],
  });

  expect(prompt).toContain('subject_definitions:\n<Subject 2> 是 <Picture 2> 中的场景“森林”。');
});
