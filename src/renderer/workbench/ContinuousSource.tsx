import { uiText } from '../i18n/text';
import { NativeSelect } from '../../components/ui/native-select';
import { Badge } from '../../components/ui/badge';
import { Card, CardHeader, CardTitle, CardContent } from '../../components/ui/card';
import { Check, ImageIcon, ScanLine, ZoomIn } from 'lucide-react';
import React, { useState } from 'react';
import type { Workspace, Segment } from '../../shared/domain';
import { Button, Field, MediaImage } from '../ui';
export function hasContinuationFrame(w: Workspace, s: Segment) {
  const src = s.continuationSource,
    parent = src && w.segments.find((p) => p.id === src.segmentId);
  return (
    !!src &&
    s.continuityState !== 'needs_review' &&
    parent?.continuityState === 'confirmed' &&
    parent.adoptedResultId === src.resultId &&
    s.references.length === 1 &&
    s.references[0].role === 'first_frame' &&
    s.references[0].assetVersionId === src.assetVersionId &&
    w.assetVersions.some((v) => v.id === src.assetVersionId)
  );
}
export function ContinuousSource({
  workspace: w,
  draft,
  busy,
  onPrepare,
  onSelect,
  onPreview,
  onImagePreview,
  onFirstFrame,
}: {
  workspace: Workspace;
  draft: Segment;
  busy: boolean;
  onPrepare: (resultId?: string) => void;
  onSelect: (s: Segment) => void;
  onPreview: (id: string) => void;
  onImagePreview: (id: string) => void;
  onFirstFrame: () => void;
}) {
  const previous = w.segments.find((s) => s.order === draft.order - 1),
    results = w.results.filter((r) => r.segmentId === previous?.id),
    [chosen, setChosen] = useState(''),
    result = results.find((r) => r.id === (chosen || previous?.adoptedResultId)) ?? results.at(-1),
    version = w.assetVersions.find(
      (v) =>
        v.id === (draft.continuationSource?.assetVersionId ?? draft.references[0]?.assetVersionId),
    ),
    ready = hasContinuationFrame(w, draft);
  const first = draft.order === 0,
    available = !!version && (first || ready),
    locked = !!draft.adoptedResultId && draft.continuityState === 'confirmed';
  let description: React.ReactNode, actions: React.ReactNode;
  if (first) {
    description = available
      ? uiText('已选起始图，用于本段第一帧。')
      : uiText('可在创意开发中选择或生成起始图。');
    actions = available ? null : (
      <Button small disabled={busy} onClick={onFirstFrame}>
        {uiText('前往创意开发选择起始图')}
      </Button>
    );
  } else if (ready && version) {
    description = (
      <>
        {uiText('上一段第')} {draft.continuationSource!.point.index + 1} {uiText('帧 ·')}{' '}
        {(draft.continuationSource!.point.ptsUs / 1e6).toFixed(3)} {uiText('秒')}
      </>
    );
    actions = (
      <Button
        small
        disabled={busy || locked}
        title={locked ? uiText('本段已采用，接续帧已锁定') : undefined}
        onClick={() => onPrepare()}
      >
        <ScanLine data-icon="inline-start" />
        {uiText('重新选择接续帧')}
      </Button>
    );
  } else if (previous?.candidateSelection && previous.continuityState !== 'confirmed') {
    description = uiText('采用上一段候选结果，自动使用尾帧继续。');
    actions = (
      <Button
        small
        primary
        disabled={busy}
        onClick={() => onPrepare(previous.candidateSelection!.resultId)}
      >
        {uiText('采用上一段结果并使用尾帧')}
      </Button>
    );
  } else if (previous?.continuityState === 'confirmed' && previous.adoptedResultId) {
    description = uiText('默认使用上一段已采用区间的尾帧，编写或生成时自动准备。');
    actions = (
      <Button small disabled={busy} onClick={() => onPrepare()}>
        {uiText('手动选择接续帧')}
      </Button>
    );
  } else if (result) {
    description = uiText('采用上一段结果，自动使用尾帧继续。');
    actions = (
      <>
        <Field label={uiText('上一段生成结果')}>
          <NativeSelect
            value={result.id}
            disabled={busy}
            onChange={(e) => setChosen(e.target.value)}
          >
            {results.map((r, i) => (
              <option key={r.id} value={r.id}>
                {uiText(
                  '版本 {0}{1}',
                  i + 1,
                  r.info ? uiText(' · {0} 秒', r.info.durationSeconds.toFixed(2)) : '',
                )}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <div className="frame-source-actions">
          <Button small onClick={() => onPreview(result.id)}>
            {uiText('预览上一段结果')}
          </Button>
          <Button small primary disabled={busy} onClick={() => onPrepare(result.id)}>
            {uiText('采用上一段结果并使用尾帧')}
          </Button>
        </div>
      </>
    );
  } else {
    description = uiText('上一段尚无生成结果，请先完成上一段。');
    actions = (
      <Button small disabled={busy || !previous} onClick={() => previous && onSelect(previous)}>
        {uiText('去生成上一段')}
      </Button>
    );
  }
  return (
    <Card
      role="region"
      aria-label={uiText('本段起始画面')}
      className="continuous-frame-source gap-3 py-3 shadow-none"
    >
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 px-3">
        <CardTitle>{uiText('本段起始画面')}</CardTitle>
        <Badge variant={available ? 'success' : 'secondary'}>
          {available ? <Check /> : <ImageIcon />}
          {available
            ? first
              ? uiText('起始图已就绪')
              : uiText('接续帧已就绪')
            : previous?.continuityState === 'confirmed' && previous.adoptedResultId
              ? uiText('默认尾帧续接')
              : uiText('待准备')}
        </Badge>
      </CardHeader>
      <CardContent className="frame-source-body px-3">
        {available && version && (
          <button
            type="button"
            className="frame-source-preview"
            aria-label={first ? uiText('预览起始图') : uiText('预览本段接续帧')}
            onClick={() => onImagePreview(version.fileId)}
          >
            <MediaImage
              fileId={version.fileId}
              alt={first ? uiText('本段起始图') : uiText('上一段选定的接续帧')}
            />
            <span>
              <ZoomIn size={14} />
              {uiText('预览')}
            </span>
          </button>
        )}
        <div className="frame-source-details">
          <p className="frame-source-description">{description}</p>
          {available && !first && (
            <p className="frame-source-hint">
              {locked
                ? uiText('本段已采用 · 接续帧已锁定')
                : uiText('来自上一段接续帧 · 自动作为本段首帧')}
            </p>
          )}
          {actions && <div className="frame-source-actions">{actions}</div>}
        </div>
      </CardContent>
    </Card>
  );
}
