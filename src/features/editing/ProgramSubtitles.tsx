import { useMemo, useRef, useState, type PointerEvent } from 'react';
import { uiText } from '../../renderer/i18n/text';
import {
  sourceSubtitleOffset,
  subtitleAnchor,
  subtitleStyle,
  type EditSubtitle,
  type TranslationTrack,
} from './subtitles';
import { measureSubtitleLayout } from './subtitle-measure';
import {
  ASS_ARIAL_EM,
  resolveSubtitleStyle,
  subtitleBackgroundCss,
  subtitleBoxRadius,
  type ResolvedSubtitleStyle,
  type SubtitleLayout,
  type SubtitlePosition,
  type SubtitleStyle,
} from './subtitle-style';

/**
 * 监视器上的字幕叠层：字号、底边距、背景内边距都按画面宽度的百分比（cqw）换算，
 * 监视器缩放时与导出的 ASS 字幕保持相同比例。折行用与导出相同的量字结果（measureSubtitleLayout），
 * 有背景时框宽取最宽一行、四周加内边距，圆角与导出一致；描边照常保留。
 */
function useSubtitleLayout(
  cue: EditSubtitle | undefined,
  trackStyle: SubtitleStyle | undefined,
  width: number,
  height: number,
) {
  return useMemo(() => {
    if (!cue?.text.trim()) return undefined;
    const look = resolveSubtitleStyle(trackStyle, cue.style);
    return { look, layout: measureSubtitleLayout(cue.text, look, { width, height }) };
  }, [cue, trackStyle, width, height]);
}

export function ProgramSubtitles({
  source,
  translation,
  sourceStyle,
  translationTrack,
  movableId,
  onMove,
  width,
  height,
}: {
  source?: EditSubtitle;
  translation?: EditSubtitle;
  sourceStyle?: SubtitleStyle;
  translationTrack?: TranslationTrack;
  movableId?: string;
  onMove?: (position: SubtitlePosition) => void;
  width: number;
  height: number;
}) {
  const original = useSubtitleLayout(source, sourceStyle, width, height);
  const translated = useSubtitleLayout(translation, translationTrack?.style, width, height);
  const sourceOffset = translationTrack
    ? sourceSubtitleOffset(subtitleStyle({ width, height }), translated?.layout.rows.length ?? 0)
    : 0;
  return (
    <>
      {source && original && (
        <ProgramSubtitle
          key={source.id}
          {...original}
          width={width}
          height={height}
          offset={sourceOffset}
          onMove={movableId === source.id ? onMove : undefined}
        />
      )}
      {translation && translated && (
        <ProgramSubtitle
          key={translation.id}
          {...translated}
          width={width}
          height={height}
          offset={0}
          onMove={movableId === translation.id ? onMove : undefined}
        />
      )}
    </>
  );
}

function ProgramSubtitle({
  layout,
  look,
  width,
  height,
  offset,
  onMove,
}: {
  layout: SubtitleLayout;
  look: ResolvedSubtitleStyle;
  width: number;
  height: number;
  offset: number;
  onMove?: (position: SubtitlePosition) => void;
}) {
  const [drag, setDrag] = useState<SubtitlePosition>();
  const origin = useRef<
    | { id: number; pointerX: number; pointerY: number; x: number; y: number; stage: DOMRect }
    | undefined
  >(undefined);
  const metrics = subtitleStyle({ width, height });
  const toWidth = (pixels: number) => `${(pixels / width) * 100}cqw`;
  const background = subtitleBackgroundCss(look);
  const anchor = subtitleAnchor(
    { width, height },
    { ...look, ...(onMove ? drag : undefined) },
    layout,
    offset,
  );

  function startDrag(event: PointerEvent<HTMLSpanElement>) {
    if (!onMove || !event.isPrimary || event.button !== 0) return;
    const stage = event.currentTarget.closest('.edit-program-stage')?.getBoundingClientRect();
    if (!stage?.width || !stage.height) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    origin.current = {
      id: event.pointerId,
      pointerX: event.clientX,
      pointerY: event.clientY,
      x: anchor.x,
      y: anchor.y,
      stage,
    };
  }
  function pointerPosition(event: PointerEvent<HTMLSpanElement>): SubtitlePosition | undefined {
    const start = origin.current;
    if (!onMove || !start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.pointerX;
    const dy = event.clientY - start.pointerY;
    const next = subtitleAnchor(
      { width, height },
      {
        ...look,
        positionX: start.x / width + dx / start.stage.width,
        positionY: start.y / height + dy / start.stage.height,
      },
      layout,
      offset,
    );
    // 单轴平移不把另一轴的自动排版固化。边界处保存实际落点，回拖时不会跳动。
    const position: SubtitlePosition = {};
    if (dx && next.x !== start.x) position.positionX = next.x / width;
    if (dy && next.y !== start.y) position.positionY = next.y / height;
    return position;
  }
  function cancelDrag() {
    origin.current = undefined;
    setDrag(undefined);
  }
  function finishDrag(event: PointerEvent<HTMLSpanElement>) {
    const position = pointerPosition(event);
    cancelDrag();
    if (position && (position.positionX !== undefined || position.positionY !== undefined))
      onMove?.(position);
  }
  return (
    <div
      className="edit-program-subtitle"
      style={{
        // 字号按 libass 的口径换算，一行高等于 ASS 字号，与导出的字一样大。
        fontSize: toWidth(metrics.fontSize * ASS_ARIAL_EM),
        lineHeight: toWidth(metrics.fontSize),
        bottom: `${((height - anchor.y) / height) * 100}%`,
        left: `${(anchor.x / width) * 100}%`,
        width: `${look.maxWidth * 100}%`,
        transform: 'translateX(-50%)',
        WebkitTextStrokeWidth: toWidth(metrics.outline * 2),
        color: look.color,
      }}
    >
      <span
        className="edit-program-subtitle-box"
        data-movable={!!onMove}
        title={onMove ? uiText('拖动字幕调整位置') : undefined}
        onPointerDown={startDrag}
        onPointerMove={(event) => {
          if (origin.current) setDrag(pointerPosition(event));
        }}
        onPointerUp={finishDrag}
        onLostPointerCapture={cancelDrag}
        style={
          background
            ? {
                background,
                width: toWidth(layout.width),
                padding: toWidth(metrics.padding),
                // 背景框向外扩出内边距，文字位置和换行宽度与没有背景时相同（与 libass 一致）。
                margin: `-${toWidth(metrics.padding)}`,
                borderRadius: toWidth(subtitleBoxRadius(look, metrics)),
              }
            : undefined
        }
      >
        {layout.rows.join('\n')}
      </span>
    </div>
  );
}
