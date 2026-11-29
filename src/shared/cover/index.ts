/**
 * 视频封面：项目级系列模板与每集封面的数据、规则、版式与生图提示词。
 *
 * - AI 只出画面（底图）；封面上的文字和图片都是元素，在渲染进程按同一套规则绘制，
 *   预览与导出一致。
 * - 系列元素在模板里，本集元素与本集调整在封面里，见 types.ts。
 */
import { defaultLegacyTemplate } from './legacy-layout';
import type { CoverTemplate, VideoCover } from './types';

export * from './types';
export * from './elements';
export * from './schema';
export * from './frame';
export * from './headline';
export * from './publish';
export * from './presets';
export * from './portrait';
export * from './platforms';
export * from './design-engine';
export * from './scenes';
export type { LegacyTextStyle, LegacyTransforms } from './legacy-layout';

/**
 * 新项目的模板：只给出旧版排版字段，系列元素由迁移按旧版式生成，
 * 新旧项目走同一条路径，外观一致。
 */
export function defaultCoverTemplate(projectName: string): CoverTemplate {
  return {
    ...defaultLegacyTemplate(projectName),
    defaultFont: 'Arial Black',
    defaultLayout: 'bottom',
    imageStyle:
      '3D 卡通动画电影风格，角色表情夸张生动，明亮的氛围光与景深，色彩饱和，角色占据画面主体，YouTube 缩略图构图。',
    sampleFileIds: [],
  };
}

export function emptyVideoCover(template: CoverTemplate, videoTitle: string): VideoCover {
  return {
    scene: '',
    characterNames: [],
    headlines: [],
    headline: { text: videoTitle.trim().toUpperCase(), emphasis: [] },
    layout: template.defaultLayout,
  };
}
export * from './text-layout';
export * from './migrate';
export * from './snap';
export { randomId } from './id';
