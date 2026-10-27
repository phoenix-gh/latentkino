import type { JSONContent } from '@tiptap/core';
import type { ReferenceImage } from '../../shared/domain';

const MENTION = /@\[([^\]\n]+)\]\(([a-zA-Z0-9-]+)\)/g;

/** 只保存纯文本与可验证的图片标识，旧草稿不需要格式迁移。 */
export function descriptionToDocument(
  description: string,
  references: ReferenceImage[] = [],
): JSONContent {
  return {
    type: 'doc',
    content: description.split('\n').map((line) => {
      const content: JSONContent[] = [];
      let offset = 0;
      for (const match of line.matchAll(MENTION)) {
        if (match.index > offset)
          content.push({ type: 'text', text: line.slice(offset, match.index) });
        const index = references.findIndex((image) => image.id === match[2]);
        const label = index >= 0 ? `图${index + 1}` : match[1];
        content.push({ type: 'mention', attrs: { id: match[2], label } });
        offset = match.index + match[0].length;
      }
      if (offset < line.length) content.push({ type: 'text', text: line.slice(offset) });
      return { type: 'paragraph', ...(content.length ? { content } : {}) };
    }),
  };
}

export function removeReferenceMention(description: string, imageId: string): string {
  return description.replace(MENTION, (match, _label: string, id: string) =>
    id === imageId ? '' : match,
  );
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
