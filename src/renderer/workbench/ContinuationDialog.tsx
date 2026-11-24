import { uiText } from '../i18n/text';
import { confirmAction } from '../dialogs';
import React, { useState, useEffect } from 'react';
import type { Workspace, Segment } from '../../shared/domain';
import type { FramePoint } from '../../features/continuous/types';
import { Button, Field, Modal, MediaImage, unwrap, type ViewProps, mediaUrl } from '../ui';
function FrameSelector({
  videoId,
  resultId,
  label,
  initialIndex,
  initialUs,
  range,
  disabled = false,
  onEdit,
  onPick,
}: {
  disabled?: boolean;
  onEdit?: () => void;
  initialUs?: number;
  range?: { inUs: number; outUs: number };
  videoId: string;
  resultId: string;
  label: string;
  initialIndex?: number;
  onPick: (point: FramePoint | undefined) => void;
}) {
  const [index, setIndex] = useState<number | undefined>(initialIndex),
    [total, setTotal] = useState(0),
    [minIndex, setMinIndex] = useState(0),
    [maxIndex, setMaxIndex] = useState(0),
    [selected, setSelected] = useState<{ point: FramePoint; fileId: string }>(),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setSelected(undefined);
    onPick(undefined);
    void Promise.all([
      unwrap(window.studio.frames.page({ videoId, resultId, atUs: range?.inUs ?? 0, limit: 1 })),
      unwrap(
        window.studio.frames.page({
          videoId,
          resultId,
          atUs: range ? range.outUs - 1 : Number.MAX_SAFE_INTEGER,
          limit: 1,
        }),
      ),
      unwrap(
        window.studio.frames.page({
          videoId,
          resultId,
          ...(initialUs !== undefined ? { atUs: initialUs } : { aroundIndex: initialIndex ?? 0 }),
          limit: 1,
        }),
      ),
    ])
      .then(([lower, upper, initial]) => {
        if (live) {
          const min = lower.points[0].index,
            max = upper.points[0].index;
          setTotal(upper.total);
          setMinIndex(min);
          setMaxIndex(max);
          setIndex(
            Math.max(
              min,
              Math.min(
                max,
                initialUs !== undefined || initialIndex !== undefined
                  ? initial.points[0].index
                  : max,
              ),
            ),
          );
        }
      })
      .catch((e) => setError(e.message));
    return () => {
      live = false;
    };
  }, [videoId, resultId, initialUs, range?.inUs, range?.outUs]);
  useEffect(() => {
    if (index === undefined) return;
    let live = true;
    setSelected(undefined);
    onPick(undefined);
    const timer = setTimeout(
      () =>
        void unwrap(window.studio.frames.extract({ videoId, resultId, index }))
          .then((r) => {
            if (live) {
              setSelected({ point: r.point, fileId: r.version.fileId });
              onPick(r.point);
            }
          })
          .catch((e) => setError(e.message)),
      120,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [index, videoId, resultId]);
  return (
    <section className="frame-selector">
      <h3>{uiText(label)}</h3>
      {selected ? (
        <MediaImage fileId={selected.fileId} alt={uiText(label)} />
      ) : (
        <div className="media-placeholder">{uiText('正在读取准确帧…')}</div>
      )}
      <input
        aria-label={uiText('{0}位置', uiText(label))}
        type="range"
        disabled={disabled || !total}
        min={minIndex}
        max={maxIndex}
        value={index ?? 0}
        onChange={(e) => {
          onEdit?.();
          setIndex(Number(e.target.value));
        }}
      />
      <div className="row">
        <Button
          small
          disabled={disabled || index === undefined || index <= minIndex}
          onClick={() => {
            onEdit?.();
            setIndex((i) => Math.max(minIndex, (i ?? minIndex) - 1));
          }}
        >
          {uiText('上一帧')}
        </Button>
        <span>
          {uiText(
            '第 {0} / {1} 帧{2}',
            (index ?? 0) + 1,
            total,
            selected ? uiText(' · {0} 秒', (selected.point.ptsUs / 1e6).toFixed(3)) : '',
          )}
        </span>
        <Button
          small
          disabled={disabled || index === undefined || index >= maxIndex}
          onClick={() => {
            onEdit?.();
            setIndex((i) => Math.min(maxIndex, (i ?? minIndex) + 1));
          }}
        >
          {uiText('下一帧')}
        </Button>
      </div>
      {error && <p className="inline-error">{error}</p>}
    </section>
  );
}
export function ContinuationDialog({
  workspace: w,
  segmentId,
  onClose,
  onChanged,
  onDirtyChange,
  ...view
}: ViewProps & {
  workspace: Workspace;
  segmentId: string;
  onClose: () => void;
  onChanged: (id: string) => Promise<void>;
  onDirtyChange?: (value: boolean) => void;
}) {
  const [working, setWorking] = useState(false);
  const initial = w.segments.find((s) => s.id === segmentId)!,
    [changeSource, setChangeSource] = useState(false),
    [point, setPoint] = useState<FramePoint>(),
    [inPoint, setInPoint] = useState<FramePoint>(),
    [outPoint, setOutPoint] = useState<FramePoint>(),
    [error, setError] = useState(''),
    [previewId, setPreviewId] = useState<string>(),
    [touched, setTouched] = useState(false);
  const s = w.segments.find((s) => s.id === segmentId) ?? initial,
    candidate = !!s.candidateSelection && !changeSource,
    parent = candidate
      ? w.segments.find((p) => p.id === s.continuationSource!.segmentId)!
      : changeSource
        ? w.segments.find((p) => p.id === s.continuationSource!.segmentId)!
        : s,
    result = candidate ? s.candidateSelection!.resultId : parent.adoptedResultId!,
    sourceResult = w.results.find((r) => r.id === result),
    preview = w.compositions.find((c) => c.id === previewId);
  useEffect(() => {
    onDirtyChange?.(touched);
    return () => onDirtyChange?.(false);
  }, [touched]);
  const perform = async (fn: () => Promise<void>) => {
    if (working) return;
    setWorking(true);
    try {
      setError('');
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  };
  const saveCandidate = async () => {
    if (!inPoint || !outPoint) throw Error(uiText('请等待采用区间准确帧读取完成。'));
    const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id })),
      current = fresh.segments.find((x) => x.id === s.id)!;
    return unwrap(
      window.studio.continuous.adopt({
        videoId: w.video.id,
        segmentId: s.id,
        resultId: s.candidateSelection!.resultId,
        selection: {
          resultId: s.candidateSelection!.resultId,
          inUs: inPoint.ptsUs,
          outUs: outPoint.endUs,
        },
        expectedRevision: current.revision,
      }),
    );
  };
  return (
    <Modal
      title={candidate ? uiText('核对接缝与采用区间') : uiText('选择接续点')}
      wide
      onClose={async () => {
        if (!touched || (await confirmAction(uiText('接续点或区间尚未确认，放弃并关闭？'))))
          onClose();
      }}
    >
      <p className="muted">
        {candidate
          ? uiText('确认接缝后，才将前段裁切到接续点，并把后段加入完整视频。')
          : uiText('选择动作与画面适合继续的位置。当前成片保持完整，直到后段生成并确认接缝。')}
      </p>
      {candidate ? (
        <>
          <div className="continuous-source">
            <MediaImage
              fileId={
                w.assetVersions.find((v) => v.id === s.continuationSource!.assetVersionId)?.fileId
              }
              alt={uiText('上段接续帧')}
            />
            <p>
              {uiText('上一段接续点：{0} 秒', (s.continuationSource!.point.ptsUs / 1e6).toFixed(3))}
            </p>
          </div>
          <div className="frame-range-grid">
            <FrameSelector
              disabled={working}
              videoId={w.video.id}
              resultId={result}
              label={uiText('后段入点')}
              onEdit={() => setTouched(true)}
              initialUs={s.candidateSelection!.inUs}
              onPick={(p) => {
                setInPoint(p);
              }}
            />
            <FrameSelector
              disabled={working}
              videoId={w.video.id}
              resultId={result}
              label={uiText('后段出点')}
              onEdit={() => setTouched(true)}
              initialUs={s.candidateSelection!.outUs - 1}
              onPick={(p) => {
                setOutPoint(p);
              }}
            />
          </div>
          <Button
            small
            onClick={() => {
              setChangeSource(true);
              setTouched(true);
              setPoint(undefined);
            }}
          >
            {uiText('更换接续点并重新准备后段')}
          </Button>
          <div className="row">
            <Button
              disabled={working || !inPoint || !outPoint}
              onClick={() =>
                perform(async () => {
                  await saveCandidate();
                  const c = await unwrap(
                    window.studio.compositions.preview({ videoId: w.video.id, segmentId: s.id }),
                  );
                  setPreviewId(c.id);
                  await view.refresh();
                })
              }
            >
              {uiText('生成接缝预览')}
            </Button>
            <Button
              primary
              disabled={working || !inPoint || !outPoint || inPoint.ptsUs >= outPoint.endUs}
              onClick={() =>
                perform(async () => {
                  const saved = await saveCandidate();
                  await unwrap(
                    window.studio.continuous.confirmSeam({
                      videoId: w.video.id,
                      segmentId: s.id,
                      expectedRevision: saved.revision,
                    }),
                  );
                  setTouched(false);
                  await onChanged(s.id);
                })
              }
            >
              {uiText('确认接缝并采用')}
            </Button>
          </div>
          {preview && (
            <p>
              {preview.status === 'succeeded'
                ? uiText('接缝预览已就绪')
                : (preview.error ?? uiText('正在准备接缝预览…'))}
            </p>
          )}
          {preview?.fileId && (
            <video className="full-preview" controls src={mediaUrl(preview.fileId)} />
          )}
        </>
      ) : (
        <>
          <FrameSelector
            disabled={working}
            videoId={w.video.id}
            resultId={result}
            label={uiText('接续帧')}
            range={parent.adoptedSelection}
            onEdit={() => setTouched(true)}
            onPick={setPoint}
          />
          <p className="muted">
            {point
              ? uiText('确认后将从第 {0} 帧续接；前段暂时仍保留原完整长度。', point.index + 1)
              : ''}
          </p>
          <Button
            primary
            disabled={working || !point}
            onClick={() =>
              perform(async () => {
                const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
                const next = await unwrap(
                  window.studio.continuous.prepare({
                    videoId: w.video.id,
                    sourceSegmentId: parent.id,
                    sourceResultId: parent.adoptedResultId!,
                    frameIndex: point!.index,
                    expectedRevision: fresh.video.revision,
                  }),
                );
                setTouched(false);
                await onChanged(next.id);
              })
            }
          >
            {uiText('准备下一段')}
          </Button>
        </>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
