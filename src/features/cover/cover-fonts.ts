/**
 * 封面字体加载：导入的字体文件要先注册成 FontFace 并加载完成，canvas 才会用它画字；
 * 没等加载就画会悄悄退回系统字体，导出的封面就和预览不一致。
 */
import { mediaUrl } from '../../renderer/ui';
import type { CoverElement, CoverTextStyle } from '../../shared/cover';

/** 已注册的导入字体：键为“族名|文件 id”，同一个字体只加载一次。 */
const loadedFonts = new Map<string, Promise<void>>();

/** canvas 用的字体列表：选定字体在前，缺字时由 Arial Black、微软雅黑补齐。 */
export function coverFontStack(style: Pick<CoverTextStyle, 'font'>) {
  return `"${style.font}", "Arial Black", "Microsoft YaHei", sans-serif`;
}

export function coverFont(style: Pick<CoverTextStyle, 'font'>, fontSize: number) {
  return `900 ${Math.max(1, Math.round(fontSize))}px ${coverFontStack(style)}`;
}

function loadImportedFont(family: string, fileId: string) {
  const key = `${family}|${fileId}`;
  const existing = loadedFonts.get(key);
  if (existing) return existing;
  const task = new FontFace(family, `url(${mediaUrl(fileId)})`)
    .load()
    .then((face) => {
      document.fonts.add(face);
    })
    .catch(() => {
      loadedFonts.delete(key);
      throw new Error(`字体“${family}”加载失败，请重新导入字体文件。`);
    });
  loadedFonts.set(key, task);
  return task;
}

/** 渲染或导出前调用：导入字体加载失败时抛错，由调用方提示，不能带着替代字体导出。 */
export async function ensureCoverFonts(elements: CoverElement[]): Promise<void> {
  const styles = elements.flatMap((element) => (element.kind === 'text' ? [element.style] : []));
  await Promise.all(
    styles
      .filter((style) => style.fontFileId)
      .map((style) => loadImportedFont(style.font, style.fontFileId!)),
  );
  // 系统字体也先按用到的字号载入一次，避免第一次绘制时还没就绪。
  await Promise.all(styles.map((style) => document.fonts.load(coverFont(style, 64))));
}
