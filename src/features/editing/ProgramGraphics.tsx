import type { CSSProperties } from 'react';
import { mediaUrl } from '../../renderer/ui';
import { MotionGraphicStage } from './MotionGraphicStage';
import { TimelineImage } from './TimelineImage';
import {
  GRAPHIC_FADE_IN_MS,
  GRAPHIC_POP_FROM,
  GRAPHIC_POP_MS,
  graphicLayout,
  imageLayout,
  type EditGraphic,
  graphicFontStack,
} from './graphics';

/**
 * 整片监视器上的图文叠层：位置和大小来自与导出相同的 graphicLayout / imageLayout，
 * 按画面百分比（cqw）换算，监视器缩放时与烧进成片的比例一致。
 * 叠放顺序与导出相同：先画全部图片（按图文轨从下到上），再画文字图文（同样按轨道）。
 * 每行文字到了出现时刻才挂载，挂载时播放与导出相同时长的淡入、弹出动画。
 */
export function ProgramGraphics({
  graphics,
  timeUs,
  width,
  height,
  durationUs,
  playing = false,
  playbackRate = 1,
}: {
  /** 当前时刻正在显示的图文，已按图文轨从下到上排好。 */
  graphics: EditGraphic[];
  timeUs: number;
  width: number;
  height: number;
  durationUs?: number;
  playing?: boolean;
  playbackRate?: number;
}) {
  const toWidth = (pixels: number) => `${(pixels / width) * 100}cqw`;
  const frame = { width, height };
  const images = graphics.filter((graphic) => graphic.template === 'image' && graphic.image);
  const texts = graphics.filter((graphic) => graphic.template !== 'image');
  return (
    <>
      {images.map((graphic) => {
        const layout = imageLayout(graphic, frame);
        const localUs = Math.max(0, timeUs - graphic.startUs);
        // 图片和自定义子画布图文默认直接按时间线出现与消失，不加淡入淡出过渡。
        const style: CSSProperties = {
          left: `${(layout.left / width) * 100}%`,
          top: `${(layout.top / height) * 100}%`,
          width: `${(layout.width / width) * 100}%`,
          height: `${(layout.height / height) * 100}%`,
          opacity: layout.opacity,
        };
        if (graphic.motion?.videoFileId) {
          return (
            <MotionGraphicStage
              key={graphic.id + graphic.motion.videoFileId}
              videoFileId={graphic.motion.videoFileId}
              posterFileId={graphic.image?.fileId}
              graphicId={graphic.id}
              localUs={localUs}
              playing={playing}
              playbackRate={playbackRate}
              style={style}
            />
          );
        }
        if (!graphic.canvas && graphic.image!.format !== 'still')
          return (
            <TimelineImage
              key={graphic.id + graphic.image!.fileId}
              image={graphic.image!}
              graphicId={graphic.id}
              localUs={localUs}
              style={style}
            />
          );
        return (
          <img
            key={graphic.id}
            className="edit-program-image"
            data-graphic={graphic.id}
            src={mediaUrl(graphic.image!.fileId)}
            alt=""
            style={style}
          />
        );
      })}
      {texts.flatMap((graphic) => {
        const layout = graphicLayout(graphic, frame);
        return layout.boxes
          .filter((box) => box.startUs <= timeUs)
          .map((box) => {
            const style: CSSProperties & Record<string, string> = {
              left: `${((box.centerX - box.width / 2) / width) * 100}%`,
              top: `${((box.centerY - box.height / 2) / height) * 100}%`,
              width: `${(box.width / width) * 100}%`,
              height: `${(box.height / height) * 100}%`,
              borderRadius: toWidth(box.radius),
              background: box.background ?? 'transparent',
              color: box.text,
              fontSize: toWidth(layout.fontSize),
              fontFamily: graphicFontStack(graphic.font),
              WebkitTextStrokeWidth: layout.outline ? toWidth(layout.outline * 2) : '0',
              WebkitTextStrokeColor: layout.outlineColor,
              '--graphic-pop-from': String(graphic.template === 'card' ? GRAPHIC_POP_FROM : 1),
              '--graphic-pop-ms': `${GRAPHIC_POP_MS}ms`,
              '--graphic-fade-ms': `${GRAPHIC_FADE_IN_MS * (graphic.template === 'card' ? 1 : 2)}ms`,
            };
            return (
              <div
                key={`${graphic.id}:${box.lineId}`}
                className={`edit-program-graphic ${graphic.template}`}
                data-graphic={graphic.id}
                style={style}
              >
                {box.rows.join('\n')}
              </div>
            );
          });
      })}
    </>
  );
}
