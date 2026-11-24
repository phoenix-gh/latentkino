import { expect, test } from 'vitest';
import englishMessages from '../../src/shared/i18n/en.json';
import englishErrors from '../../src/shared/i18n/errors.en.json';
import {
  formatInterfaceText,
  formatInterfaceError,
  resolveInterfaceLanguage,
} from '../../src/shared/i18n/language';

test('按系统偏好匹配区域变体，优先使用显式选择', () => {
  expect(resolveInterfaceLanguage('system', ['zh-Hant-TW'])).toBe('zh');
  expect(resolveInterfaceLanguage('system', ['en-GB', 'zh'])).toBe('en');
  expect(resolveInterfaceLanguage('system', ['ja', 'zh_CN'])).toBe('zh');
  expect(resolveInterfaceLanguage('system', ['ja'])).toBe('en');
  expect(resolveInterfaceLanguage('system', [])).toBe('en');
  expect(resolveInterfaceLanguage('zh', ['en-US'])).toBe('zh');
});
test('消息插值保留用户文字及其花括号', () => {
  expect(formatInterfaceText('en', '预览收藏 {0}', ['设置 {1}'])).toBe('Preview favorite 设置 {1}');
  expect(formatInterfaceText('zh', '预览收藏 {0}', ['设置'])).toBe('预览收藏 设置');
  expect(formatInterfaceError('en', '图片“设置”加载失败。')).toBe('Could not load image “设置”.');
});

test('英文翻译保留所有插值参数，允许按英文语序调整位置', () => {
  const placeholders = (text: string) => text.match(/\{\d+\}/g)?.sort() ?? [];
  const invalid = Object.entries({ ...englishMessages, ...englishErrors }).filter(
    ([source, translation]) =>
      !translation.trim() || placeholders(source).join(',') !== placeholders(translation).join(','),
  );
  expect(invalid).toEqual([]);
});
