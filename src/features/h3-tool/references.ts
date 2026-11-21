/** 编辑器保留素材标识，提交时才按当前顺序转换为 H3 标签和镜头时间线。 */
import { assert } from '../../shared/domain';
import { replaceMentions, type MentionChoice } from '../assets/reference-description';
import { beatsToTimelineText } from '../storyboard/shot-beats';
import { activeToolMedia } from './rules';
import type { H3ToolInput } from './types';
import { adoptedBoardVersions } from './storyboard-state';
import { toolGenerationInput } from './shot-selection';
import { resolveReferenceRetention } from '../../shared/reference-retention';

export function toolReferences(input: H3ToolInput) {
  const counts = { image: 0, video: 0, audio: 0 };
  return activeToolMedia(input).map((media) => {
    const number = ++counts[media.kind];
    const badge = `${media.kind === 'image' ? '图' : media.kind === 'video' ? '视频' : '音频'}${number}`;
    const name = media.name?.trim() ?? '';
    // 旧收藏和已保存的制作会携带自动生成的时间戳名称，按当前图片顺序显示。
    const unnamedImage =
      media.kind === 'image' &&
      (!name || /^图片\s*·\s*\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}:\d{2}$/.test(name));
    const displayName = unnamedImage ? badge : name;
    return {
      media,
      id: media.fileId,
      displayName,
      label:
        displayName
          .replace(/\.[a-z0-9]+$/i, '')
          .replace(/[\[\]\r\n]/g, '')
          .trim() || `素材${number}`,
      badge,
      tag: `<${media.kind === 'image' ? 'Picture' : media.kind === 'video' ? 'Video' : 'Audio'} ${number}>`,
    };
  });
}

export function toolMentionChoices(input: H3ToolInput): MentionChoice[] {
  return toolReferences(input).map(({ id, label }) => ({ id, label }));
}

/** 模型返回的顺序标签立即还原为稳定引用，后续增删、排序素材时不会串到另一份文件。 */
export function toolDescription(text: string, input: H3ToolInput): string {
  const references = toolReferences(input);
  return text.replace(/<(Picture|Video|Audio)\s+(\d+)>/gi, (tag: string) => {
    const reference = references.find((item) => item.tag.toLowerCase() === tag.toLowerCase());
    assert(reference, 'MISSING_REFERENCE', `镜头使用了未提供的素材 ${tag}，原有内容已保留。`);
    return `@[${reference.label}](${reference.id})`;
  });
}

export function toolPrompt(input: H3ToolInput): string {
  const generated = toolGenerationInput(input);
  const references = toolReferences(input);
  const text = (value: string) =>
    replaceMentions(value, (label, id) => {
      const reference = references.find((item) => item.id === id);
      assert(
        reference,
        'MISSING_REFERENCE',
        `提示词引用的素材“${label}”未在当前模式中选择，请重新选择或移除引用。`,
      );
      return reference.tag;
    });
  const selectionHint = input.shots?.some((shot) => shot.enabled === false)
    ? '\n本段简述仅作背景，只生成以下启用镜头，不补全其他情节。'
    : '';
  const source = !generated.shots?.length
    ? text(input.prompt)
    : `${text(input.prompt)}${selectionHint}\n\n镜头时间线：\n${beatsToTimelineText(generated.shots, text)}`;
  if (input.mode !== 'Reference') return source;
  const instructions = adoptedBoardVersions(input).map(({ target, version }) => {
    const tag = references.find((reference) => reference.id === version.fileId)?.tag;
    if (target.kind === 'grid') {
      const selected = selectionHint
        ? `本次只参考原镜头 ${input
            .shots!.map((shot, index) => (shot.enabled !== false ? index + 1 : undefined))
            .filter(Boolean)
            .join('、')}，忽略其他镜头。`
        : '';
      return `${tag} 是宫格故事板，只参考镜头构图与顺序，不保留格线、编号、素描画风，实际外观以原参考素材为准。${selected}`;
    }
    const number =
      target.kind === 'keyframe'
        ? (generated.shots?.findIndex((shot) => shot.id === target.shotId) ?? -1) + 1
        : '最后一个';
    return `${tag} 是第 ${number} 个镜头${target.kind === 'last_frame' ? '结尾' : ''}的关键帧，用作该镜头的画面锚点。`;
  });
  // 参考方式只作用于手动添加的图片；采用的分镜图使用自己的镜头锚点规则。
  const retentionLines = references.slice(0, input.references.length).flatMap(({ media, tag }) => {
    if (media.kind !== 'image') return [];
    const { level, note } = resolveReferenceRetention(media.retention, 'image');
    return [`${tag}: ${level} - ${note}`];
  });
  return [
    source,
    retentionLines.length && `retention_analysis:\n${retentionLines.join('\n')}`,
    instructions.length && `分镜图参考：\n${instructions.join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
