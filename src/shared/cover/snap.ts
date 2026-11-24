/**
 * 拖动吸附：元素的左/中/右（上/中/下）靠近画布或其他元素的对应线时对齐，并给出参考线。
 * 横竖两个方向各只取一条最近的线。
 */
export const SNAP_SCREEN_PX = 6;
export type SnapBox = { left: number; right: number; top: number; bottom: number };

export function rectBox(rect: { x: number; y: number; width: number; height: number }): SnapBox {
  return { left: rect.x, right: rect.x + rect.width, top: rect.y, bottom: rect.y + rect.height };
}

export interface SnapGuide {
  orientation: 'vertical' | 'horizontal';
  position: number;
}

function nearest(edges: number[], targets: number[], threshold: number) {
  let best: { delta: number; position: number } | undefined;
  for (const edge of edges) {
    for (const target of targets) {
      const delta = target - edge;
      if (Math.abs(delta) > threshold) continue;
      if (!best || Math.abs(delta) < Math.abs(best.delta)) best = { delta, position: target };
    }
  }
  return best;
}

export function snapMove(input: {
  box: SnapBox;
  others: SnapBox[];
  frame: { width: number; height: number };
  threshold: number;
}): { dx: number; dy: number; guides: SnapGuide[] } {
  const { box, others, frame, threshold } = input;
  const verticalTargets = [
    0,
    frame.width / 2,
    frame.width,
    ...others.flatMap((other) => [other.left, (other.left + other.right) / 2, other.right]),
  ];
  const horizontalTargets = [
    0,
    frame.height / 2,
    frame.height,
    ...others.flatMap((other) => [other.top, (other.top + other.bottom) / 2, other.bottom]),
  ];
  const vertical = nearest(
    [box.left, (box.left + box.right) / 2, box.right],
    verticalTargets,
    threshold,
  );
  const horizontal = nearest(
    [box.top, (box.top + box.bottom) / 2, box.bottom],
    horizontalTargets,
    threshold,
  );
  const guides: SnapGuide[] = [];
  if (vertical) guides.push({ orientation: 'vertical', position: vertical.position });
  if (horizontal) guides.push({ orientation: 'horizontal', position: horizontal.position });
  return { dx: vertical?.delta ?? 0, dy: horizontal?.delta ?? 0, guides };
}
