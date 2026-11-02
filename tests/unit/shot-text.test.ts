import { describe, expect, it } from 'vitest';
import { linkShotMentions } from '../../src/features/storyboard/shot-text';

const links = [
  { name: '栗栗', versionId: 'v-lili' },
  { name: '大嘴', versionId: 'v-dazui' },
];

describe('linkShotMentions', () => {
  it('把普通文字中的素材名转成引用', () => {
    expect(linkShotMentions('栗栗跟在大嘴身后', links)).toBe(
      '@[栗栗](v-lili)跟在@[大嘴](v-dazui)身后',
    );
  });

  it('模型在名字前写了 @ 时不留下多余的 @', () => {
    expect(linkShotMentions('@栗栗只到@大嘴小腿', links)).toBe(
      '@[栗栗](v-lili)只到@[大嘴](v-dazui)小腿',
    );
  });

  it('已有引用不重复处理', () => {
    expect(linkShotMentions('@[栗栗](v-lili)和大嘴', links)).toBe(
      '@[栗栗](v-lili)和@[大嘴](v-dazui)',
    );
  });
});
