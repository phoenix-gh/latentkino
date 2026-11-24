import { uiText } from '../i18n/text';
import { ContinuousSource, hasContinuationFrame } from './ContinuousSource';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { SegmentEditor, SegmentCards } from './SegmentEditor';
import React from 'react';
import type { Workspace, Settings, Segment, VideoGenerationTarget } from '../../shared/domain';
import { resolveVideoTarget } from '../../shared/video-generation';
import { Button } from '../ui';
import type { PromptRunStep } from '../../shared/prompt-adapter';
export function ContinuousGeneration({
  workspace: w,
  settings,
  draft,
  onChange,
  workflowId,
  videoGeneration,
  busy,
  onSelect,
  onGeneratePrompt,
  pendingPromptStep,
  onGenerate,
  onTranslate,
  onAdopt,
  onPreview,
  onContinue,
  onPreviewResult,
  onPrepareSource,
  onFirstFrame,
}: {
  workspace: Workspace;
  settings?: Settings;
  draft: Segment;
  onChange: (s: Segment) => void;
  workflowId: string;
  videoGeneration?: VideoGenerationTarget;
  busy: boolean;
  onSelect: (s: Segment) => void;
  onGeneratePrompt: (step: PromptRunStep) => void;
  pendingPromptStep?: PromptRunStep;
  onGenerate: () => void;
  onTranslate: (from: 'zh' | 'en') => void;
  onAdopt: (id: string) => void;
  onPreview: (id: string) => void;
  onContinue: (id: string) => void;
  onPreviewResult: (id: string) => void;
  onPrepareSource: (resultId?: string) => void;
  onFirstFrame: () => void;
}) {
  const previous = w.segments.find((s) => s.order === draft.order - 1),
    autoTail = previous?.continuityState === 'confirmed' && !!previous.adoptedResultId;
  const hasPlan = w.segments.some((s) => s.continuousPlanned),
    waiting = draft.order > 0 && !hasContinuationFrame(w, draft) && !autoTail,
    stalePlan =
      hasPlan &&
      w.video.continuous?.planSource !== (w.video.continuous?.motionIntent || w.video.brief);
  const mode = draft.generationMode ?? 'T2VA';
  const target = resolveVideoTarget(
    settings ?? { workflows: [] },
    videoGeneration ?? (workflowId ? { source: 'workflow', workflowId } : undefined),
  );
  const generation = target?.modes.includes(mode) ? target : undefined;
  const jobs = w.jobs.filter((job) => job.segmentId === draft.id);
  const active = jobs.some(isJobFollowUpActive);
  const results = w.results.filter((result) => result.segmentId === draft.id);
  const latestResult = results.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const promptBlocked = !generation
    ? uiText('请在右上角“视频设置”中选择支持本段的视频模型或工作流。')
    : waiting
      ? uiText('请先采用上一段结果，下一段会自动使用尾帧。')
      : undefined;
  if ((!hasPlan || stalePlan) && !w.jobs.some((j) => w.segments.some((s) => s.id === j.segmentId)))
    return (
      <section className="panel">
        <h2>{uiText('先完成创意开发')}</h2>
        <p className="muted">
          {uiText('请通过右上角返回创意开发，确认完整内容并更新段落规划后开始生成。')}
        </p>
      </section>
    );
  return (
    <>
      {stalePlan && (
        <p className="context-hint">{uiText('完整内容已变化，请返回创意开发核对段落规划。')}</p>
      )}
      <SegmentCards
        workspace={w}
        selectedId={draft.id}
        busy={busy}
        onSelect={onSelect}
        onPreview={onPreviewResult}
        always
        referenceFile={(s) =>
          w.assetVersions.find((v) => v.id === s.references[0]?.assetVersionId)?.fileId
        }
      />
      <section className="continuous-generation-controls">
        {draft.continuityState === 'needs_review' && (
          <div className="context-hint">
            {uiText('上游内容已变化，下一次编写或生成时将更新为上一段尾帧。')}
            {draft.continuationSource ? (
              <Button small onClick={() => onContinue(draft.continuationSource!.segmentId)}>
                {uiText('重新选择上游接续点')}
              </Button>
            ) : (
              <span>{uiText('请重新生成并采用首段。')}</span>
            )}
          </div>
        )}
        {waiting && (
          <div className="context-hint">
            {uiText('本段已列入计划，需先完成并采用上一段。')}
            <span>{uiText('采用后将默认使用上一段尾帧，无需手动选帧。')}</span>
          </div>
        )}

        <SegmentEditor
          workflowId={workflowId}
          settings={settings}
          generationLoading={active}
          previewResultId={latestResult?.id}
          resultActions={
            <>
              {latestResult &&
                latestResult.id !== draft.adoptedResultId &&
                latestResult.id !== draft.candidateSelection?.resultId && (
                  <Button small disabled={busy || active} onClick={() => onAdopt(latestResult.id)}>
                    {uiText('采用此版本')}
                  </Button>
                )}
              {draft.candidateSelection && (
                <>
                  <Button
                    small
                    disabled={busy || active}
                    onClick={() => onAdopt(draft.candidateSelection!.resultId)}
                  >
                    {uiText('采用此版本')}
                  </Button>
                  <Button small disabled={busy} onClick={() => onContinue(draft.id)}>
                    {uiText('核对接缝与采用区间')}
                  </Button>
                </>
              )}
              {draft.adoptedResultId &&
                draft.continuityState === 'confirmed' &&
                !w.segments.some(
                  (s) => s.order > draft.order && s.continuationSource && s.adoptedResultId,
                ) && (
                  <Button small disabled={busy} onClick={() => onContinue(draft.id)}>
                    {uiText('选择接续点')}
                  </Button>
                )}
            </>
          }
          workspace={w}
          draft={draft}
          onChange={onChange}
          busy={busy}
          continuous
          referenceContent={
            <ContinuousSource
              key={draft.id}
              workspace={w}
              draft={draft}
              busy={busy}
              onPrepare={onPrepareSource}
              onSelect={onSelect}
              onPreview={onPreviewResult}
              onImagePreview={onPreview}
              onFirstFrame={onFirstFrame}
            />
          }
          onPreview={onPreviewResult}
          onReferencePreview={onPreview}
          onPrompt={onGeneratePrompt}
          pendingPromptStep={pendingPromptStep}
          promptDisabled={!!promptBlocked}
          onTranslate={onTranslate}
          onGenerate={onGenerate}
          generateDisabled={
            active ||
            !generation ||
            waiting ||
            (!hasPlan && !w.jobs.some((j) => w.segments.some((s) => s.id === j.segmentId))) ||
            !draft.prompts[draft.prompts.submitLanguage].trim()
          }
          promptNotice={
            promptBlocked ? (
              <p role="status" className="context-hint">
                {promptBlocked}
              </p>
            ) : undefined
          }
        />
        {jobs.at(-1)?.error && (
          <p role="alert" className="inline-error">
            {jobs.at(-1)!.error}
          </p>
        )}
      </section>
    </>
  );
}
