/** 底图画面描述按版式独立保存；兼容旧封面只有当前 scene 的数据。 */
import type { CoverLayoutId, VideoCover } from './types';

/** 异步方案写回发起时的版式，用户已切到另一版式时保留当前输入框内容。 */
export function setCoverScene(
  cover: VideoCover,
  scene: string,
  layout: CoverLayoutId = cover.layout,
): VideoCover {
  return {
    ...cover,
    scene: layout === cover.layout ? scene : cover.scene,
    scenesByLayout: {
      ...cover.scenesByLayout,
      [cover.layout]: cover.scene,
      [layout]: scene,
    },
  };
}

export function switchCoverSceneLayout(cover: VideoCover, layout: CoverLayoutId): VideoCover {
  const remembered = setCoverScene(cover, cover.scene);
  return {
    ...remembered,
    layout,
    scene: remembered.scenesByLayout?.[layout] ?? '',
  };
}
