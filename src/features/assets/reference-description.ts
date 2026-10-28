import type { JSONContent } from '@tiptap/core';
import type { ReferenceImage } from '../../shared/domain';

const MENTION = /@\[([^\]\n]+)\]\(([a-zA-Z0-9-]+)\)/g;

/** 可在描述中 @ 引用的对象：id 写入文本，label 为当前显示名称。 */
export type MentionChoice = { id: string; label: string };

/** 上传的参考图按顺序显示为“图1、图2…”。 */
export function referenceMentionChoices(references: ReferenceImage[] = []): MentionChoice[] {
  return references.map((image, index) => ({ id: image.id, label: `图${index + 1}` }));
}

/** 逐个替换描述中的引用标签；返回 undefined 时保留原标签。 */
export function replaceMentions(
  description: string,
  replace: (label: string, id: string) => string | undefined,
): string {
  return description.replace(
    MENTION,
    (match, label: string, id: string) => replace(label, id) ?? match,
  );
}

/** 只保存纯文本与可验证的引用标识，旧草稿不需要格式迁移；显示名称以当前可选对象为准。 */
export function descriptionToDocument(
  description: string,
  choices: MentionChoice[] = [],
): JSONContent {
  return {
    type: 'doc',
    content: description.split('\n').map((line) => {
      const content: JSONContent[] = [];
      let offset = 0;
      for (const match of line.matchAll(MENTION)) {
        if (match.index > offset)
          content.push({ type: 'text', text: line.slice(offset, match.index) });
        const label = choices.find((choice) => choice.id === match[2])?.label ?? match[1];
        content.push({ type: 'mention', attrs: { id: match[2], label } });
        offset = match.index + match[0].length;
      }
      if (offset < line.length) content.push({ type: 'text', text: line.slice(offset) });
      return { type: 'paragraph', ...(content.length ? { content } : {}) };
    }),
  };
}

export function removeReferenceMention(description: string, imageId: string): string {
  return replaceMentions(description, (_label, id) => (id === imageId ? '' : undefined));
}

export function documentToDescription(document: JSONContent): string {
  return (document.content ?? [])
    .map((paragraph) =>
      (paragraph.content ?? [])
        .map((node) => {
          if (node.type === 'mention') return `@[${node.attrs?.label}](${node.attrs?.id})`;
          if (node.type === 'hardBreak') return '\n';
          return node.text ?? '';
        })
        .join(''),
    )
    .join('\n');
}

export function promptWithReferenceLabels(
  description: string,
  references: ReferenceImage[] = [],
): string {
  const text = description.replace(MENTION, (_match, label: string, id: string) => {
    const index = references.findIndex((image) => image.id === id);
    return `@${index >= 0 ? `图${index + 1}` : label}`;
  });
  if (!references.length) return text;
  const mapping = references
    .map((_image, index) => `第 ${index + 1} 张参考图：@图${index + 1}`)
    .join('；');
  return `${mapping}\n\n${text}`;
}
