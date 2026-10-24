import type { VideoSpec } from '../../shared/domain';
const encode = (value: unknown) =>
  value === undefined || value === null
    ? ''
    : typeof value === 'string'
      ? value
      : JSON.stringify(value, null, 2);
export function authoringValues(input: {
  creative: string;
  spec: VideoSpec;
  style: string;
  script?: unknown;
  storyboard?: unknown;
  assets: unknown;
  projectName?: string;
  videoTitle?: string;
}) {
  const { creative, spec, style, script, storyboard, assets } = input;
  return {
    project_name: input.projectName ?? '',
    video_title: input.videoTitle ?? '',
    brief: creative,
    visual_style: style,
    aspect_ratio: spec.aspectRatio,
    width: spec.width,
    height: spec.height,
    fps: spec.fps,
    target_seconds: spec.targetSeconds,
    video_spec: encode(spec),
    script: encode(script),
    storyboard: encode(storyboard),
    assets: encode(assets),
    context_json: JSON.stringify({ creative, spec, style, script, storyboard, assets }),
  };
}
export function exampleValues() {
  return {
    ...authoringValues({
      creative: '一个女孩推开木门，发现门后是一片发光的森林。',
      spec: { aspectRatio: '16:9', width: 1920, height: 1080, fps: 24, targetSeconds: 25 },
      style: '温暖的电影光线',
      script: '女孩发现木门，推开门并走进森林。',
      storyboard: [{ title: '推开木门', description: '女孩轻轻推开木门', seconds: 5 }],
      assets: [{ name: '小夏', type: 'character', description: '黄色雨衣的女孩' }],
      projectName: '示例项目',
      videoTitle: '发光的门',
    }),
    generation_mode: 'T2VA',
    mode_requirements: '依据文字描述完整画面、动作、镜头和声音。',
    workflow_limits: JSON.stringify({ maxSeconds: 10, durationOptions: [] }),
    segment: JSON.stringify({
      title: '推开木门',
      description: '女孩轻轻推开木门',
      seconds: 5,
      references: [],
    }),
    shot_description: '女孩轻轻推开木门',
    segment_seconds: 5,
    reference_assets: '[]',
    source_prompt: '女孩推开木门，森林中传来鸟鸣。',
    source_language: '中文',
    target_language: '英文',
    workflow_json: JSON.stringify({ '1': { class_type: 'Text', inputs: { text: '示例提示词' } } }),
    output_type: 'video',
    binding_sources:
      'generationMode, prompt, aspectRatio, width, height, durationSeconds, fps, seed, negativePrompt, firstFrame, lastFrame, referenceImages',
  };
}
