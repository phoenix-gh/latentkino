import type { Asset, Project, Video } from './domain';
import { isDesignAssetType, type DesignAssetType } from './asset-content';
import { resolveVisualStyle } from './visual-style';

const PURPOSES: Record<DesignAssetType, string> = {
  character:
    '制作角色参考图：同一角色的正面、90°侧面、背面水平排列，完整展示全身，纯白背景；各视图的外貌、体型、服装和配饰保持一致，不加入其他角色或剧情动作。',
  scene:
    '制作场景参考图：单张环境全景，清楚呈现空间布局与关键陈设，不放入主要角色，不演绎剧情动作。',
  prop: '制作道具参考图：以单个道具为主体，完整展示结构、材质与颜色，背景简洁，不附带持有人物；保留道具本身必要的文字和标志。',
};

/** Preview and submission share this assembly; never save its result over the editable body. */
export function assembleAssetImagePrompt(input: {
  type: Asset['type'];
  prompt: string;
  promptFormat?: Asset['promptFormat'];
  project: Pick<Project, 'style'>;
  video?: Pick<Video, 'visualStyle'>;
}): string {
  // Storyboard frames already contain a complete shot prompt and have a separate authoring flow.
  if (!isDesignAssetType(input.type) || input.promptFormat === 'complete') return input.prompt;
  const style = resolveVisualStyle(input.video ?? {}, input.project).trim();
  return [
    style ? `风格：${style}` : '',
    `目的：${PURPOSES[input.type]}`,
    `图片提示词：${input.prompt.trim()}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
