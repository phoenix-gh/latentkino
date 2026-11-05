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

/**
 * 去掉以“镜头外”开头的句子。旧规划的开场镜头用它交代画外的站位，
 * 这些句子里点名的角色并不在画面中：关键帧不画，H3 也不算作出场。
 */
export function withoutOffCamera(text: string): string {
  return text
    .split(/(?<=[。；;])/)
    .filter((sentence) => !sentence.trim().startsWith('镜头外'))
    .join('')
    .trim()
    .replace(/[；;]$/, '');
}

/** 引用标签还原成纯文字，用于按原文比较规划结果。 */
export function plainShotText(text: string): string {
  return replaceMentions(text, (label) => label);
}

const MENTION_SPAN = /(@\[[^\]\n]+\]\([a-zA-Z0-9-]+\))/;

/**
 * 把规划文字中的素材名转成 @[名称](版本ID) 引用，编辑器显示为标签，生成时再换成“图n”。
 * 每次出现都标上；长名称先标，避免“森林小路”里的“森林”被单独标出；已经是引用的文字不重复处理。
 */
export function linkShotMentions(
  text: string,
  links: Array<{ name: string; versionId: string }>,
): string {
  const ordered = [...links]
    .filter((link) => link.name.trim())
    .sort((first, second) => second.name.length - first.name.length);
  let result = text;
  for (const { name, versionId } of ordered) {
    // 模型有时会照编辑器的习惯写成“@名称”，名字前紧挨的 @ 一并并入引用，不留下多余的 @。
    const plainName = new RegExp(`@?${escapeRegExp(name)}`, 'g');
    const mention = `@[${name}](${versionId})`;
    // 按已有引用切开，只替换引用之外的普通文字；切出的奇数段就是引用本身。
    result = result
      .split(MENTION_SPAN)
      .map((part, index) => (index % 2 === 1 ? part : part.replace(plainName, () => mention)))
      .join('');
  }
  return result;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
