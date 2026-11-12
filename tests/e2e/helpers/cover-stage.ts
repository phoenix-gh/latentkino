/**
 * 封面画布（Konva）的 E2E 辅助：通过页面上暴露的 window.__coverStage 取元素和变换手柄的屏幕坐标。
 */
import type { Page } from '@playwright/test';

type Point = { x: number; y: number };

/** 元素在页面上的中心点（屏幕像素）。 */
export async function elementCenter(page: Page, id: string): Promise<Point> {
  return page.evaluate((elementId) => {
    const stage = (window as any).__coverStage;
    const node = stage.findOne(`#${elementId}`);
    const rect = node.getClientRect();
    const box = stage.container().getBoundingClientRect();
    return { x: box.left + rect.x + rect.width / 2, y: box.top + rect.y + rect.height / 2 };
  }, id);
}

/** 变换框手柄的屏幕中心：rotater、top-left、bottom-right 等。 */
export async function anchorCenter(page: Page, name: string): Promise<Point> {
  return page.evaluate((anchorName) => {
    const stage = (window as any).__coverStage;
    const anchor = stage.findOne('Transformer').findOne(`.${anchorName}`);
    const rect = anchor.getClientRect();
    const box = stage.container().getBoundingClientRect();
    return { x: box.left + rect.x + rect.width / 2, y: box.top + rect.y + rect.height / 2 };
  }, name);
}

/** 从一点拖到另一点，中间分几步，触发 Konva 的拖动事件。 */
export async function dragFrom(page: Page, from: Point, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let step = 1; step <= 4; step += 1)
    await page.mouse.move(from.x + (dx * step) / 4, from.y + (dy * step) / 4);
  await page.mouse.up();
}
