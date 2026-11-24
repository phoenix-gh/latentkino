import type { CanvasWorkflow } from '../../src/features/workflows/canvas-workflow';

// 旧版连线和顺序控件模拟从 ComfyUI 保存的普通图片缩放工作流。
export function resizeCanvas(): CanvasWorkflow {
  return {
    nodes: [
      {
        id: 1,
        type: 'LoadImage',
        title: '读取参考图',
        pos: [0, 60],
        widgets_values: ['source.png', 'image'],
      },
      {
        id: 2,
        type: 'ImageScale',
        title: '调整尺寸',
        pos: [275, 60],
        inputs: [{ name: 'image', link: 1 }],
        widgets_values: ['lanczos', 512, 768, 'disabled'],
      },
      {
        id: 3,
        type: 'SaveImage',
        title: '保存图片',
        pos: [550, 60],
        inputs: [{ name: 'images', link: 2 }],
        widgets_values: ['Studio'],
      },
    ],
    links: [
      [1, 1, 0, 2, 0, 'IMAGE'],
      [2, 2, 0, 3, 0, 'IMAGE'],
    ],
  };
}
