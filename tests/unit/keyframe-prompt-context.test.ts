import { expect, test } from 'vitest';
import { keyframePromptShot } from '../../src/features/storyboard/keyframe-service';

const shot = {
  description: '栗栗借岩反弹撞翻浣熊',
  shots: [
    {
      id: 'a',
      start: 0,
      end: 2,
      text: '栗栗面部特写。镜头外，大嘴悬停在斜岩外侧；栗栗瞪眼',
    },
    { id: 'b', start: 2, end: 4, text: '栗栗缩成刺球' },
    { id: 'c', start: 4, end: 6, text: '刺球撞上斜岩' },
  ],
};

test('strips off-camera sentences and keeps every earlier shot plus the next one', () => {
  const first = keyframePromptShot(shot, 0, (value) => value);
  expect(first).toEqual({
    summary: '栗栗借岩反弹撞翻浣熊',
    beat: '栗栗面部特写。栗栗瞪眼',
    next: '栗栗缩成刺球',
  });
  const middle = keyframePromptShot(shot, 1, (value) => value);
  expect(middle).toMatchObject({ earlier: [shot.shots[0].text], next: '刺球撞上斜岩' });
  // 后面的镜头不再重报站位，开场镜头交代的位置要一直带给后面的关键帧。
  const last = keyframePromptShot(shot, 2, (value) => value);
  expect(last.earlier).toEqual([shot.shots[0].text, '栗栗缩成刺球']);
});

test('the text converter is applied to every field', () => {
  const result = keyframePromptShot(shot, 2, (value) => value.replace('栗栗', 'Lili'));
  expect(result.summary).toBe('Lili借岩反弹撞翻浣熊');
  expect(result.earlier).toEqual([shot.shots[0].text.replace('栗栗', 'Lili'), 'Lili缩成刺球']);
  expect(result.next).toBeUndefined();
});
