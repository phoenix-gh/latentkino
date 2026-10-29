import { confirmAction } from '../dialogs';
import { readEditingPreference, writeEditingPreference } from '../editing-session';
import { resolveVideoGenerationSettings } from '../../shared/video-settings';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import {
  canRetryImageDownload,
  useImageGenerationTarget,
} from '../../features/settings/ImageGenerationHint';
import { VideoSettingsDialog } from '../../features/settings/VideoSettingsDialog';
import React, { useState, useEffect, useRef } from 'react';
import type { Workspace, Settings, Stage, Video, Segment } from '../../shared/domain';
import { Button, unwrap, type ViewProps } from '../ui';
import { ContinuousBrief } from './ContinuousBrief';
import { ContinuousGeneration } from './ContinuousGeneration';
import type { PromptRunStep } from '../../shared/prompt-adapter';
import { ContinuationDialog } from './ContinuationDialog';
import { VideoTemplateDialog } from '../../features/prompts/VideoTemplateDialog';
import type { PromptOperation } from '../../features/prompts/preset-types';
import { AssetPicker } from '../../features/assets/AssetLibrary';
import { PreviewModal, HistoryDrawer } from '../../features/history/HistoryDrawer';
function initialSegment(w: Workspace) {
  return (
    w.segments.find(
      (segment) =>
        segment.id === readEditingPreference(`continuous-selected-segment:${w.video.id}`),
    ) ??
    w.segments.find((s) => !s.adoptedResultId && (s.order === 0 || s.continuationSource)) ??
    w.segments.find((s) => !s.adoptedResultId) ??
    w.segments.at(-1)
  );
}
function rebaseSegment(fresh: Segment, edited: Segment): Segment {
  return {
    ...fresh,
    title: edited.title,
    description: edited.description,
    plannedSeconds: edited.plannedSeconds,
    prompts: edited.prompts,
    references: edited.references,
    generationMode: edited.generationMode,
  };
}
export function ContinuousWorkbench({
  workspace: w,
  stage,
  settings,
  setGuard,
  onDirtyChange,
  onStage,
  onProjectSettings,
  ...view
}: ViewProps & {
  workspace: Workspace;
  stage: Stage;
  settings?: Settings;
  setGuard: (fn: ((next: () => void) => void) | null) => void;
  onDirtyChange: (dirty: boolean) => void;
  onStage: (s: Stage) => void;
  onProjectSettings: () => void;
  onAssets: () => void;
}) {
  const localEditVersion = useRef(0),
    operationVersion = useRef<number | undefined>(undefined);
  const promptRequest = useRef<{ id: string; cancelled: boolean } | undefined>(undefined);
  const initialImageRequest = useRef<{ id: string; cancelled: boolean } | undefined>(undefined);
  const [initialImagePromptPending, setInitialImagePromptPending] = useState(false);
  const [pendingPromptStep, setPendingPromptStep] = useState<PromptRunStep>();
  const run: ViewProps['run'] = (action) =>
    view.run(async () => {
      const prior = operationVersion.current;
      operationVersion.current = localEditVersion.current;
      try {
        await action();
      } finally {
        operationVersion.current = prior;
      }
    });
  const [continuationDirty, setContinuationDirty] = useState(false),
    [imagePrompt, setImagePrompt] = useState(
      w.assets.find((a) => a.id === w.video.continuous?.initialAssetId)?.prompt ?? '',
    );
  const [video, setVideo] = useState(w.video),
    [activeId, setActiveId] = useState(initialSegment(w)?.id),
    [draft, setDraft] = useState(initialSegment(w)),
    [template, setTemplate] = useState<PromptOperation>(),
    [templateDirty, setTemplateDirty] = useState(false),
    [picker, setPicker] = useState(false),
    [history, setHistory] = useState(false),
    [preview, setPreview] = useState<{ fileId?: string; resultId?: string }>(),
    [continuation, setContinuation] = useState<string>(),
    [notice, setNotice] = useState(''),
    [videoSettings, setVideoSettings] = useState(false),
    [settingsDirty, setSettingsDirty] = useState(false);
  // 首段与续接是不同的创作环节；提示词写法跟随视频工作流。
  const segmentPromptOperation: PromptOperation =
    draft && draft.order > 0 ? 'continuous:continue' : 'continuous:first';
  const resolved = resolveVideoGenerationSettings(
      w.video,
      w.project,
      settings ?? { workflows: [] },
      undefined,
      draft?.generationMode ?? video.continuous?.firstMode ?? 'T2VA',
    ),
    workflowId = resolved.workflowId ?? '';
  const imageGeneration = useImageGenerationTarget(w.project, settings);
  const imageWorkflowId =
    imageGeneration.target?.source === 'workflow' ? imageGeneration.target.workflowId : undefined;
  const imageAsset = w.assets.find((a) => a.id === video.continuous?.initialAssetId),
    imageDirty = !!imageAsset && imagePrompt !== imageAsset.prompt;
  const selected = w.segments.find((s) => s.id === activeId) ?? w.segments.at(-1),
    videoDirty =
      JSON.stringify({ b: video.brief, s: video.spec, c: video.continuous }) !==
      JSON.stringify({ b: w.video.brief, s: w.video.spec, c: w.video.continuous }),
    segmentDirty = !!draft && !!selected && JSON.stringify(draft) !== JSON.stringify(selected),
    dirty =
      videoDirty ||
      segmentDirty ||
      templateDirty ||
      continuationDirty ||
      imageDirty ||
      settingsDirty;
  useEffect(() => {
    if (selected) writeEditingPreference(`continuous-selected-segment:${w.video.id}`, selected.id);
  }, [selected?.id, w.video.id]);
  useEffect(() => {
    if (!imageDirty) setImagePrompt(imageAsset?.prompt ?? '');
  }, [imageAsset?.id, imageAsset?.revision]);
  useEffect(() => {
    if (!videoDirty) setVideo(w.video);
  }, [w.video.revision]);
  useEffect(() => {
    if (selected && (!segmentDirty || draft?.id !== selected.id)) setDraft(selected);
  }, [selected?.id, selected?.revision]);
  useEffect(() => {
    onDirtyChange(dirty);
    setGuard(async (next) => {
      if (!dirty || (await confirmAction('有未保存修改，放弃并离开？'))) {
        setTemplate(undefined);
        setTemplateDirty(false);
        next();
      }
    });
    return () => {
      onDirtyChange(false);
      setGuard(null);
    };
  }, [dirty]);
  const sync = async (expectedVersion = operationVersion.current ?? localEditVersion.current) => {
    await view.refresh();
    const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
    if (localEditVersion.current !== expectedVersion) return fresh;
    setVideo(fresh.video);
    setImagePrompt(
      fresh.assets.find((a) => a.id === fresh.video.continuous?.initialAssetId)?.prompt ?? '',
    );
    const s = fresh.segments.find((s) => s.id === activeId) ?? fresh.segments.at(-1);
    setDraft(s);
    return fresh;
  };
  const saveBrief = async () => {
    const version = localEditVersion.current;
    if (imageDirty && imageAsset)
      await unwrap(window.studio.assets.save({ ...imageAsset, prompt: imagePrompt }));
    let current = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
    if (JSON.stringify(video.spec) !== JSON.stringify(current.video.spec)) {
      const saved = await unwrap(window.studio.videos.save({ ...current.video, spec: video.spec }));
      current = { ...current, video: saved };
    }
    await unwrap(
      window.studio.continuous.saveBrief({
        videoId: w.video.id,
        expectedRevision: current.video.revision,
        brief: video.brief,
        settings: video.continuous ?? { firstMode: 'T2VA', motionIntent: '' },
      }),
    );
    return sync(version);
  };
  const saveSegment = async () => {
    const version = localEditVersion.current;
    if (!draft) throw Error('请选择生成段。');
    const saved = await unwrap(window.studio.segments.save(draft));
    setDraft((previous) =>
      localEditVersion.current === version
        ? saved
        : previous?.id === saved.id
          ? rebaseSegment(saved, previous)
          : previous,
    );
    await view.refresh();
    return saved;
  };
  const prepareForGeneration = async () => {
    const version = localEditVersion.current,
      s = await saveSegment();
    if (localEditVersion.current !== version) throw Error('内容已修改，请重试。');
    if (s.order === 0) return s;
    const prepared = await unwrap(
      window.studio.continuous.ensureTailSource({
        videoId: w.video.id,
        segmentId: s.id,
        expectedRevision: s.revision,
      }),
    );
    await view.refresh();
    setDraft((previous) =>
      localEditVersion.current === version
        ? prepared
        : previous?.id === prepared.id
          ? {
              ...prepared,
              title: previous.title,
              description: previous.description,
              plannedSeconds: previous.plannedSeconds,
              prompts: previous.prompts,
            }
          : previous,
    );
    if (localEditVersion.current !== version) throw Error('准备尾帧期间有新编辑，已保留，请重试。');
    return prepared;
  };
  const editTemplate = (op: PromptOperation) => {
    if (videoDirty || segmentDirty) {
      setNotice('请先保存当前内容，再编辑模板或另存创作方案。');
      return;
    }
    setTemplate(op);
  };
  const generate = async (op: PromptOperation, step?: PromptRunStep, requestId?: string) => {
    const version = localEditVersion.current;
    if (op === 'continuous:idea' || op === 'continuous:image' || op === 'continuous:plan') {
      if (segmentDirty) await saveSegment();
      await saveBrief();
    } else await prepareForGeneration();
    if (localEditVersion.current !== version) {
      setNotice('内容已修改，请先保存后再编写。');
      return;
    }
    if (
      requestId &&
      [promptRequest.current, initialImageRequest.current].some(
        (request) => request?.id === requestId && request.cancelled,
      )
    )
      return;
    const result = await unwrap(
      window.studio.continuous.generate({
        videoId: w.video.id,
        operation: op,
        segmentId: draft?.id,
        workflowId: op === 'continuous:image' ? imageWorkflowId : undefined,
        step,
        requestId,
      }),
    );
    if (localEditVersion.current !== version || !result.applied) {
      setNotice(result.reason ?? '编写期间有新编辑，已保留当前内容；返回结果可在 Log 查看。');
      await view.refresh();
      if (result.applied && result.segmentRevision !== undefined) {
        const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id })),
          s = fresh.segments.find((s) => s.id === draft?.id);
        if (s?.revision === result.segmentRevision)
          setDraft((previous) => (previous?.id === s.id ? rebaseSegment(s, previous) : previous));
      }
      return;
    }
    await sync(version);
  };
  async function handlePrompt(step: PromptRunStep) {
    const current = promptRequest.current;
    if (current) {
      if (pendingPromptStep !== step || !(await confirmAction('确定取消当前提示词编写？'))) return;
      if (promptRequest.current !== current) return;
      current.cancelled = true;
      await unwrap(window.studio.authoring.cancel({ requestId: current.id }));
      setNotice('已取消编写。');
      return;
    }
    const request = { id: crypto.randomUUID(), cancelled: false };
    promptRequest.current = request;
    setPendingPromptStep(step);
    try {
      await run(async () => {
        try {
          await generate(segmentPromptOperation, step, request.id);
        } catch (error) {
          if (!request.cancelled) throw error;
        }
      });
    } finally {
      if (promptRequest.current === request) promptRequest.current = undefined;
      setPendingPromptStep(undefined);
    }
  }
  async function handleInitialImagePrompt() {
    const current = initialImageRequest.current;
    if (current) {
      if (!(await confirmAction('确定取消当前提示词编写？'))) return;
      if (initialImageRequest.current !== current) return;
      current.cancelled = true;
      await unwrap(window.studio.authoring.cancel({ requestId: current.id }));
      setNotice('已取消编写。');
      return;
    }
    const request = { id: crypto.randomUUID(), cancelled: false };
    initialImageRequest.current = request;
    setInitialImagePromptPending(true);
    try {
      await run(async () => {
        try {
          await generate('continuous:image', undefined, request.id);
        } catch (error) {
          if (!request.cancelled) throw error;
        }
      });
    } finally {
      if (initialImageRequest.current === request) initialImageRequest.current = undefined;
      setInitialImagePromptPending(false);
    }
  }
  const latestOutput = w.compositions.filter((c) => (c.purpose ?? 'export') === 'export').at(-1),
    previewOutput = w.compositions.filter((c) => c.purpose === 'preview').at(-1),
    adoptedSeconds = w.segments.reduce(
      (sum, s) =>
        sum + (s.adoptedSelection ? (s.adoptedSelection.outUs - s.adoptedSelection.inUs) / 1e6 : 0),
      0,
    );
  return (
    <div className="workbench continuous-workbench">
      <div className="workbench-heading">
        <div>
          <h1>{stage === 'brief' ? '创意开发' : stage === 'export' ? '成片导出' : '视频生成'}</h1>
          <p>
            {stage === 'brief'
              ? dirty
                ? '有未保存修改'
                : '所有修改已保存'
              : `持续镜头 · 已采用 ${adoptedSeconds.toFixed(2)} 秒 · ${w.segments.filter((s) => s.adoptedResultId).length} 次生成`}
          </p>
        </div>
        <div className="top-actions">
          {stage === 'plan' && (
            <>
              <Button
                loading={
                  !!previewOutput &&
                  [
                    'created',
                    'waiting_instance',
                    'waiting_service',
                    'uploading',
                    'submitting',
                    'queued',
                    'running',
                    'downloading',
                  ].includes(previewOutput.status)
                }
                disabled={view.busy || !w.segments.some((s) => s.adoptedResultId)}
                onClick={() =>
                  run(async () => {
                    const c = await unwrap(
                      window.studio.compositions.preview({ videoId: w.video.id }),
                    );
                    if (c.fileId) setPreview({ fileId: c.fileId });
                    else setNotice('完整预览正在合成，完成后可播放。');
                    await sync();
                  })
                }
              >
                生成完整预览
              </Button>
              {previewOutput?.status === 'succeeded' && previewOutput.fileId && (
                <Button onClick={() => setPreview({ fileId: previewOutput.fileId })}>
                  播放完整预览
                </Button>
              )}
            </>
          )}
          <Button
            onClick={() =>
              run(async () => {
                if (stage === 'brief') {
                  if (segmentDirty) await saveSegment();
                  await saveBrief();
                } else if (draft) await saveSegment();
              })
            }
          >
            保存修改
          </Button>
          <Button onClick={() => setVideoSettings(true)}>视频设置</Button>
          {stage !== 'brief' && (
            <>
              <Button onClick={() => setHistory(true)}>历史</Button>
              <Button onClick={onProjectSettings}>项目设置</Button>
            </>
          )}
          {stage === 'plan' && (
            <Button
              onClick={() => {
                if (dirty) {
                  setNotice('请先保存当前修改，再返回创意开发。');
                  return;
                }
                onStage('brief');
              }}
            >
              返回创意开发
            </Button>
          )}
        </div>
      </div>
      {notice && (
        <p className="context-hint">
          {notice}
          <button className="text-button" onClick={() => setNotice('')}>
            关闭
          </button>
        </p>
      )}
      {stage === 'brief' ? (
        <ContinuousBrief
          onPlan={() =>
            run(async () => {
              const version = localEditVersion.current;
              await generate('continuous:plan');
              if (localEditVersion.current !== version) return;
              const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
              setActiveId(fresh.segments[0]?.id);
              setDraft(fresh.segments[0]);
            })
          }
          planBlocked={
            !resolved.resolvedTarget
              ? '请在右上角“视频设置”中选择视频模型或工作流。'
              : w.jobs.some((job) => job.segmentId && isJobFollowUpActive(job))
                ? '有视频生成任务尚未结束，请等待任务结束后重新规划。'
                : undefined
          }
          draft={draft}
          onSegmentChange={(value) => {
            localEditVersion.current++;
            setDraft(value);
          }}
          onSelectSegment={(s) => {
            if (draft?.id !== s.id) {
              localEditVersion.current++;
              setActiveId(s.id);
              setDraft(s);
            }
          }}
          onSaveSegment={() => run(saveSegment)}
          segmentDirty={segmentDirty}
          imagePrompt={imagePrompt}
          onImagePromptChange={(value) => {
            localEditVersion.current++;
            setImagePrompt(value);
          }}
          onImport={() =>
            run(async () => {
              await saveBrief();
              const asset = await unwrap(
                window.studio.assets.create({
                  projectId: w.project.id,
                  type: 'frame',
                  name: `${w.video.title} · 导入起始图`,
                  description: '持续镜头起始画面',
                }),
              );
              const version = await unwrap(window.studio.assets.import({ assetId: asset.id }));
              if (version) {
                const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
                await unwrap(
                  window.studio.continuous.saveBrief({
                    videoId: w.video.id,
                    expectedRevision: fresh.video.revision,
                    brief: fresh.video.brief,
                    settings: {
                      ...fresh.video.continuous!,
                      firstMode: 'I2VA',
                      firstFrameVersionId: version.id,
                    },
                  }),
                );
              }
              await sync();
            })
          }
          workspace={w}
          settings={imageGeneration.settings}
          video={video}
          onChange={(value) => {
            localEditVersion.current++;
            setVideo(value);
          }}
          busy={view.busy}
          onSave={() =>
            run(async () => {
              if (segmentDirty) await saveSegment();
              await saveBrief();
              onStage('plan');
            })
          }
          onGenerate={() => run(() => generate('continuous:idea'))}
          onPick={() => setPicker(true)}
          imagePromptPending={initialImagePromptPending}
          onWriteImagePrompt={() => void handleInitialImagePrompt()}
          onGenerateImage={(action) =>
            run(async () => {
              if (action === 'recover') {
                const job = w.jobs
                  .filter((candidate) => candidate.assetId === video.continuous?.initialAssetId)
                  .filter(canRetryImageDownload)
                  .at(-1);
                if (!job) throw Error('当前没有可重新下载的图片。');
                await unwrap(window.studio.jobs.retryImageDownload({ jobId: job.id }));
                await view.refresh();
                return;
              }
              if (action === 'prompt') {
                await generate('continuous:image');
                return;
              }
              await saveBrief();
              const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
              const id = fresh.video.continuous?.initialAssetId;
              if (!id) throw Error('请先编写起始图提示词。');
              await unwrap(window.studio.jobs.generateAsset({ assetId: id }));
              await sync();
            })
          }
        />
      ) : stage === 'export' ? (
        <section className="panel">
          <h2>按已确认区间生成成片</h2>
          <p className="muted">采用的生成段与接缝会固定为本次成片版本。</p>
          <div className="row">
            <Button
              primary
              loading={
                !!latestOutput &&
                [
                  'created',
                  'waiting_instance',
                  'waiting_service',
                  'uploading',
                  'submitting',
                  'queued',
                  'running',
                  'downloading',
                ].includes(latestOutput.status)
              }
              disabled={view.busy || !adoptedSeconds}
              onClick={() =>
                run(async () => {
                  await unwrap(window.studio.compositions.render({ videoId: w.video.id }));
                  await sync();
                })
              }
            >
              生成成片
            </Button>
            <Button onClick={() => onStage('plan')}>返回视频生成</Button>
          </div>
          {latestOutput && (
            <>
              {latestOutput.outdated && (
                <p className="context-hint">
                  此成片来自旧的采用区间或规格，可查看历史结果，或重新生成当前成片。
                </p>
              )}
              {latestOutput.error && <p className="inline-error">{latestOutput.error}</p>}
              {latestOutput.fileId && (
                <div className="row">
                  <Button onClick={() => setPreview({ fileId: latestOutput.fileId })}>
                    预览成片
                  </Button>
                  <Button
                    primary
                    onClick={() =>
                      run(async () => {
                        await unwrap(
                          window.studio.compositions.confirm({ compositionId: latestOutput.id }),
                        );
                        await unwrap(window.studio.media.saveAs({ fileId: latestOutput.fileId! }));
                      })
                    }
                  >
                    确认并导出
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      ) : (
        draft && (
          <ContinuousGeneration
            onFirstFrame={() => {
              if (dirty) {
                setNotice('请先保存当前修改，再选择起始图。');
                return;
              }
              onStage('brief');
            }}
            onPrepareSource={(resultId) =>
              run(async () => {
                const version = localEditVersion.current;
                if (segmentDirty) await saveSegment();
                if (localEditVersion.current !== version) {
                  setNotice('内容已修改，请先保存后再准备接续帧。');
                  return;
                }
                let fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
                let previous = fresh.segments.find((s) => s.order === draft.order - 1);
                if (!previous) throw Error('请先完成上一段。');
                if (resultId) {
                  await unwrap(
                    window.studio.continuous.adopt({
                      videoId: w.video.id,
                      segmentId: previous.id,
                      resultId,
                      expectedRevision: previous.revision,
                      autoConfirm: true,
                    }),
                  );
                  fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
                  previous = fresh.segments.find((s) => s.id === previous!.id)!;
                }
                await view.refresh();
                if (localEditVersion.current !== version) {
                  setNotice('准备期间有新编辑，已保留当前内容，请再次选择接续帧。');
                  return;
                }
                if (previous.candidateSelection && previous.continuityState !== 'confirmed') {
                  setContinuation(previous.id);
                  return;
                }
                if (previous.continuityState !== 'confirmed' || !previous.adoptedResultId)
                  throw Error('请先采用上一段结果。');
                if (resultId) {
                  const target = fresh.segments.find((s) => s.id === draft.id)!;
                  const prepared = await unwrap(
                    window.studio.continuous.ensureTailSource({
                      videoId: w.video.id,
                      segmentId: target.id,
                      expectedRevision: target.revision,
                    }),
                  );
                  await view.refresh();
                  setDraft((current) =>
                    localEditVersion.current === version
                      ? prepared
                      : current?.id === prepared.id
                        ? {
                            ...prepared,
                            title: current.title,
                            description: current.description,
                            plannedSeconds: current.plannedSeconds,
                            prompts: current.prompts,
                          }
                        : current,
                  );
                  return;
                }
                setContinuation(previous.id);
              })
            }
            workspace={w}
            settings={settings}
            draft={draft}
            onChange={(value) => {
              localEditVersion.current++;
              setDraft(value);
            }}
            workflowId={workflowId}
            videoGeneration={resolved.target}
            busy={view.busy}
            onSelect={async (s) => {
              if (segmentDirty && !(await confirmAction('放弃当前段落未保存修改？'))) return;
              localEditVersion.current++;
              setActiveId(s.id);
              setDraft(s);
            }}
            pendingPromptStep={pendingPromptStep}
            onGeneratePrompt={(step) => void handlePrompt(step)}
            onGenerate={(serviceId) =>
              run(async () => {
                const s = await prepareForGeneration();
                await unwrap(
                  window.studio.jobs.enqueue({
                    serviceId,
                    videoId: w.video.id,
                    segmentIds: [s.id],
                    mode: s.generationMode ?? 'T2VA',
                  }),
                );
                await sync();
              })
            }
            onTranslate={(from) =>
              run(async () => {
                const version = localEditVersion.current,
                  s = await saveSegment();
                if (localEditVersion.current !== version) return;
                const translated = await unwrap(
                  window.studio.authoring.translate({ videoId: w.video.id, segmentId: s.id, from }),
                );
                if (localEditVersion.current !== version) {
                  setDraft((previous) =>
                    previous?.id === translated.id ? rebaseSegment(translated, previous) : previous,
                  );
                  setNotice('翻译期间有新编辑，已保留当前内容；译文可在 Log 查看。');
                  await view.refresh();
                } else await sync(version);
              })
            }
            onAdopt={(resultId) =>
              run(async () => {
                const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id })),
                  s = fresh.segments.find((s) => s.id === draft.id)!;
                await unwrap(
                  window.studio.continuous.adopt({
                    videoId: w.video.id,
                    segmentId: s.id,
                    resultId,
                    expectedRevision: s.revision,
                    autoConfirm: true,
                  }),
                );
                await sync();
              })
            }
            onPreview={(fileId) => setPreview({ fileId })}
            onPreviewResult={(resultId) => setPreview({ resultId })}
            onContinue={(id) => {
              if (dirty) {
                setNotice('请先保存修改，再选择接续点。');
                return;
              }
              setContinuation(id);
            }}
          />
        )
      )}
      {videoSettings && settings && (
        <VideoSettingsDialog
          templateActions={
            stage === 'brief'
              ? (['continuous:idea', 'continuous:plan', 'continuous:image'] as const).map(
                  (op, i) => ({
                    label: ['编辑创意展开模板', '编辑拆分模板', '编辑起始画面模板'][i],
                    onClick: () => {
                      setVideoSettings(false);
                      editTemplate(op);
                    },
                  }),
                )
              : stage === 'plan' && draft
                ? [
                    {
                      label: '编辑本环节模板',
                      onClick: () => {
                        setVideoSettings(false);
                        editTemplate(draft.order > 0 ? 'continuous:continue' : 'continuous:first');
                      },
                    },
                  ]
                : []
          }
          video={w.video}
          project={w.project}
          settings={settings}
          onDirtyChange={setSettingsDirty}
          onSaved={async () => {
            await view.refresh();
            const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
            setVideo((previous) => ({
              ...previous,
              spec: fresh.video.spec,
              visualStyle: fresh.video.visualStyle,
            }));
          }}
          onClose={() => setVideoSettings(false)}
        />
      )}
      {template && (
        <VideoTemplateDialog
          videoId={w.video.id}
          operation={template}
          segmentId={draft?.id}
          workflowId={
            template === 'continuous:image'
              ? imageWorkflowId
              : template === 'continuous:idea'
                ? undefined
                : workflowId || undefined
          }
          generationMode={draft?.generationMode}
          onDirtyChange={(value) => {
            if (value) localEditVersion.current++;
            setTemplateDirty(value);
          }}
          onSaved={() => void view.refresh()}
          onClose={() => {
            setTemplate(undefined);
            setTemplateDirty(false);
          }}
        />
      )}
      {picker && (
        <AssetPicker
          workspace={w}
          selected={[]}
          onApply={(refs) => {
            if (refs.length !== 1) {
              setNotice('请选择一张起始图片。');
              return;
            }
            const ref = refs[0];
            localEditVersion.current++;
            if (ref)
              setVideo({
                ...video,
                continuous: {
                  firstMode: 'I2VA',
                  motionIntent: video.continuous?.motionIntent ?? '',
                  ...video.continuous,
                  firstFrameVersionId: ref.assetVersionId,
                },
              });
          }}
          onClose={() => setPicker(false)}
        />
      )}
      {preview && <PreviewModal {...preview} run={run} onClose={() => setPreview(undefined)} />}
      {continuation && (
        <ContinuationDialog
          workspace={w}
          segmentId={continuation}
          {...view}
          onDirtyChange={setContinuationDirty}
          onClose={() => setContinuation(undefined)}
          onChanged={async (id) => {
            await view.refresh();
            const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
            setActiveId(id);
            setDraft(fresh.segments.find((s) => s.id === id));
            setVideo(fresh.video);
            setContinuation(undefined);
          }}
        />
      )}
      {history && (
        <HistoryDrawer
          workspace={w}
          segment={selected}
          {...view}
          onClose={() => setHistory(false)}
          onAdopt={(s) => setDraft(s)}
          onRestore={(s) => setDraft(s)}
        />
      )}
    </div>
  );
}
