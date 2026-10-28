/**
 * 分镜文字中的素材引用。
 *
 * 画面描述和动作说明以 @[素材名](版本ID) 保存引用，便于编辑器显示为标签。
 * 交给模型前转成可读文字：素材按参考图顺序提交时附上“图n”，让文字与图片对应。
 */
import { replaceMentions } from '../assets/reference-description';

export function shotTextForModel(
  text: string,
  referenceVersionIds: string[],
  numbered: boolean,
): string {
  return replaceMentions(text, (label, id) => {
    const index = referenceVersionIds.indexOf(id);
    return numbered && index >= 0 ? `${label}（图${index + 1}）` : label;
  });
}

/** 移除参考素材后，原引用保留为普通文字，避免留下指向已移除素材的标签。 */
export function unlinkShotMention(text: string, versionId: string): string {
  return replaceMentions(text, (label, id) => (id === versionId ? label : undefined));
}
