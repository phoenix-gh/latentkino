import { confirmAction } from '../dialogs';
import { NoticeToast } from '../NoticeToast';
import { VideoSettingsDialog } from '../../features/settings/VideoSettingsDialog';
import { resolveVideoGenerationSettings } from '../../shared/video-settings';
import { NativeSelect } from '../../components/ui/native-select';
import { SegmentEditor, SegmentCards } from './SegmentEditor';
import { usePromptRun } from './prompt-run';
import type { PromptRunStep } from '../../shared/prompt-adapter';
import { VideoTemplateDialog } from '../../features/prompts/VideoTemplateDialog';
import { SavePresetDialog } from '../../features/prompts/SavePresetDialog';
import type { PromptOperation } from '../../features/prompts/preset-types';
import { modeReferences } from '../../shared/generation-modes';
import { GenerationDialog, type GenerationChoice } from '../../features/jobs/GenerationDialog';
import React, { useEffect, useState } from 'react';
import { Save, Play, History, Sparkles, Settings2, Clock3, Monitor, Check } from 'lucide-react';
import {
  STAGES,
  STAGE_LABELS,
  type Workspace,
  type Segment,
  type Stage,
  type Settings,
} from '../../shared/domain';
import { Button, Modal, Status, Empty, unwrap, type ViewProps, mediaUrl } from '../ui';
import { AssetPicker, AssetLibrary } from '../../features/assets/AssetLibrary';
import { HistoryDrawer, PreviewModal } from '../../features/history/HistoryDrawer';
import { StageEditor } from '../../features/authoring/StageEditor';
import { getProductionFlow } from '../../shared/production-flows';
function textOf(content: unknown) {
  return typeof content === 'string'
    ? content
    : content === undefined
      ? ''
      : JSON.stringify(content, null, 2);
}
export function VideoWorkbench({
  workspace: w,
  stage,
  settings,
  setGuard,
  onDirtyChange,
  onStage,
  onProjectSettings,
  onAssets,
  ...view
}: ViewProps & {
  workspace: Workspace;
  stage: Stage;
  settings?: Settings;
  setGuard: (fn: ((next: () => void) => void) | null) => void;
  onDirtyChange: (dirty: boolean) => void;
  onStage: (stage: Stage) => void;
  onProjectSettings: () => void;
  onAssets: () => void;
}) {
  const [activeId, setActiveId] = useState(w.segments[0]?.id),
    [draft, setDraft] = useState<Segment | undefined>(w.segments[0]),
    [videoDraft, setVideoDraft] = useState(w.video),
    [text, setText] = useState(''),
    [picker, setPicker] = useState(false),
    [history, setHistory] = useState(false),
    [pending, setPending] = useState<(() => void) | null>(null),
    [preview, setPreview] = useState<{ fileId?: string; resultId?: string }>(),
    [notice, setNotice] = useState('');
  const [videoSettings, setVideoSettings] = useState(false),
    [settingsDirty, setSettingsDirty] = useState(false);
  const [templateKey, setTemplateKey] = useState<PromptOperation>(),
    [templateDirty, setTemplateDirty] = useState(false),
    [savePreset, setSavePreset] = useState(false);
  const [taskServiceId, setTaskServiceId] = useState<string>();
  const promptRun = usePromptRun(w.video.id, 'promptGeneration');
  const [generationRequest, setGenerationRequest] = useState<'current' | 'batch' | null>(null),
    [planning, setPlanning] = useState(false);
  const latest = w.stages.filter((r) => r.stage === stage).at(-1),
    selected = w.segments.find((s) => s.id === activeId) ?? w.segments[0],
    isEditor = stage === 'plan' || stage === 'review';
  // 分镜制作的“创意与脚本”页面同时编辑视频创意（video）和脚本（script 阶段）。
  const briefDirty =
    stage === 'script' &&
    (videoDraft.brief !== w.video.brief ||
      videoDraft.title !== w.video.title ||
      JSON.stringify(videoDraft.spec) !== JSON.stringify(w.video.spec));
  const scriptDirty = text !== textOf(latest?.content);
  const contentDirty = isEditor
    ? !!draft &&
      !!selected &&
      JSON.stringify({
        seconds: draft.plannedSeconds,
        d: draft.description,
        p: draft.prompts,
        r: draft.references,
        m: draft.generationMode ?? 'T2VA',
      }) !==
        JSON.stringify({
          seconds: selected.plannedSeconds,
          d: selected.description,
          p: selected.prompts,
          r: selected.references,
          m: selected.generationMode ?? 'T2VA',
        })
    : briefDirty || scriptDirty;
  const resolved = resolveVideoGenerationSettings(
    w.video,
    w.project,
    settings ?? { workflows: [] },
  );
  const dirty = contentDirty || templateDirty || settingsDirty;
  useEffect(() => {
    setText(textOf(latest?.content));
    setVideoDraft(w.video);
    setNotice('');
  }, [stage, w.video.id]);
  useEffect(() => {
    if (!w.segments.find((s) => s.id === activeId)) {
      setActiveId(w.segments[0]?.id);
      setDraft(w.segments[0]);
    }
  }, [w.segments.map((s) => s.id).join(',')]);
  const guard = async (next: () => void) => {
    if (templateDirty) {
      if (await confirmAction('模板有未保存修改，放弃并离开？')) {
        setTemplateKey(undefined);
        setTemplateDirty(false);
        next();
      }
    } else if (contentDirty) setPending(() => next);
    else next();
  };
  useEffect(() => {
    setGuard(guard);
    return () => setGuard(null);
  }, [dirty, draft, text, videoDraft, stage]);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty]);
  async function save() {
    if (stage === 'script') {
      await saveCreativeScript();
    } else if (isEditor && draft) {
      const s = await unwrap(
        window.studio.segments.save({ ...draft, generationMode: draft.generationMode ?? 'T2VA' }),
      );
      setDraft(s);
    } else if (stage !== 'export') {
      let content: unknown = text;
      if (['storyboard', 'assets'].includes(stage)) {
        try {
          content = text ? JSON.parse(text) : [];
        } catch {
          throw new Error('请调整内容，或重新生成此步骤。');
        }
      }
      await unwrap(window.studio.authoring.save({ videoId: w.video.id, stage, content }));
    }
    await view.refresh();
  }
  /** 先保存创意（会使已确认的后续步骤标记为需更新），再保存有改动的脚本。 */
  async function saveCreativeScript() {
    if (briefDirty) {
      const video = await unwrap(
        window.studio.videos.save({
          ...w.video,
          title: videoDraft.title,
          brief: videoDraft.brief,
          spec: videoDraft.spec,
        }),
      );
      setVideoDraft(video);
    }
    if (scriptDirty)
      await unwrap(window.studio.authoring.save({ videoId: w.video.id, stage, content: text }));
  }
  /** 确认“创意与脚本”：创意未确认或已需更新时先确认创意，再确认脚本。 */
  async function confirmCreativeScript() {
    const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
    if (fresh.video.stageStates.brief !== 'confirmed')
      await unwrap(window.studio.authoring.confirm({ videoId: w.video.id, stage: 'brief' }));
    await unwrap(window.studio.authoring.confirm({ videoId: w.video.id, stage: 'script' }));
  }
  async function generate() {
    if (isEditor) {
      setGenerationRequest('current');
      return;
    }
    await save();
    const r = await unwrap(window.studio.authoring.generate({ videoId: w.video.id, stage }));
    setText(textOf(r.content));
    await view.refresh();
  }
  async function submitGeneration(choice: GenerationChoice) {
    const checkSegments = w.segments
      .map((s) => (s.id === draft?.id ? draft : s))
      .filter((s) => generationRequest !== 'current' || s.id === draft?.id);
    if (
      checkSegments.some(
        (s) =>
          (s.prompts.zh || s.prompts.en) &&
          (s.promptsForMode ?? 'T2VA') !== (s.generationMode ?? 'T2VA'),
      ) &&
      !(await confirmAction(
        '本次生成的段落中有生成类型变更，请确认对应的中英文提示词已按当前类型核对。继续生成？',
      ))
    )
      return;
    await save();
    await unwrap(
      window.studio.authoring.confirm({
        videoId: w.video.id,
        stage: 'plan',
        segmentIds: generationRequest === 'current' && draft ? [draft.id] : undefined,
      }),
    );
    const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
    setDraft(fresh.segments.find((s) => s.id === activeId) ?? fresh.segments[0]);
    const requested =
      generationRequest === 'current'
        ? fresh.segments.filter((s) => s.id === draft?.id)
        : fresh.segments.filter((s) => {
            if (!s.adoptedResultId) return true;
            const result = fresh.results.find((r) => r.id === s.adoptedResultId),
              job = result && fresh.jobs.find((j) => j.id === result.jobId);
            return (
              !job ||
              job.snapshot.mode !== (s.generationMode ?? 'T2VA') ||
              job.snapshot.workflow?.id !== choice.workflowIds[s.generationMode ?? 'T2VA'] ||
              (settings &&
                job.snapshot.workflow?.revision !==
                  settings.workflows.find((w) => w.id === job.snapshot.workflow?.id)?.revision) ||
              job.snapshot.plannedSeconds !== s.plannedSeconds ||
              job.snapshot.prompt !== s.prompts[s.prompts.submitLanguage] ||
              JSON.stringify(job.snapshot.references) !==
                JSON.stringify(modeReferences(s.generationMode ?? 'T2VA', s.references)) ||
              JSON.stringify(job.snapshot.videoSpec) !== JSON.stringify(fresh.video.spec)
            );
          });
    if (requested.length) {
      await unwrap(
        window.studio.jobs.enqueue({
          videoId: w.video.id,
          segmentIds: requested.map((s) => s.id),
          ...choice,
        }),
      );
      setHistory(true);
    } else setNotice('本次方式和工作流下，全部段落已有有效的采用结果。');
    setGenerationRequest(null);
    await view.refresh();
  }
  async function confirmStage() {
    if (stage === 'plan') {
      setGenerationRequest('batch');
      return;
    }
    if (stage === 'export') {
      const c = await unwrap(window.studio.compositions.render({ videoId: w.video.id }));
      setNotice('成片正在后台处理，可在下方和生成历史中查看。');
      await view.refresh();
      return;
    }
    await save();
    if (stage === 'script') await confirmCreativeScript();
    else await unwrap(window.studio.authoring.confirm({ videoId: w.video.id, stage }));
    const next = STAGES[STAGES.indexOf(stage) + 1];
    if (next) onStage(next === 'review' ? 'export' : next);
    await view.refresh();
  }
  const changeSegment = (s: Segment) =>
    guard(() => {
      setActiveId(s.id);
      setDraft(s);
    });
  const setRatio = (ratio: string) =>
    void view.run(async () => {
      const [rw, rh] = ratio.split(':').map(Number),
        long = Math.max(w.video.spec.width, w.video.spec.height);
      const width = rw >= rh ? long : Math.round((long * rw) / rh / 2) * 2,
        height = rw >= rh ? Math.round((long * rh) / rw / 2) * 2 : long;
      const v = await unwrap(
        window.studio.videos.save({
          ...w.video,
          spec: { ...w.video.spec, aspectRatio: ratio, width, height },
        }),
      );
      setVideoDraft(v);
      await view.refresh();
    });
  const referenceFile = (s: Segment) => {
    const r =
      s.references.find((r) => r.role === 'first_frame' || r.role === 'scene') ?? s.references[0];
    return w.assetVersions.find((v) => v.id === r?.assetVersionId)?.fileId;
  };
  const flow = getProductionFlow(w.video);
  const title = flow.labels[flow.stages.indexOf(stage)] ?? STAGE_LABELS[STAGES.indexOf(stage)],
    status = w.video.stageStates[stage] ?? 'editing',
    currentJob = selected && w.jobs.filter((j) => j.segmentId === selected.id).at(-1);
  const latestResult = draft ? w.results.filter((r) => r.segmentId === draft.id).at(-1) : undefined;
  const applyTranslated = (from: 'zh' | 'en') =>
    view.run(async () => {
      if (!draft) return;
      await save();
      setDraft(
        await unwrap(
          window.studio.authoring.translate({ videoId: w.video.id, segmentId: draft.id, from }),
        ),
      );
      await view.refresh();
    });
  /** 按执行动作编写段落提示词；替换已有内容前先确认。 */
  async function writeSegmentPrompt(step: PromptRunStep) {
    if (!draft) return;
    const replacesDescription = step === 'describe' && !!draft.prompts.description?.trim();
    const replacesPrompts = step !== 'describe' && !!(draft.prompts.zh || draft.prompts.en);
    if (replacesDescription && !(await confirmAction('重新写描述将替换当前段落的中文描述，继续？')))
      return;
    if (replacesPrompts && !(await confirmAction('重新编写将替换当前段落的中英文提示词，继续？')))
      return;
    await save();
    const updated = await unwrap(
      window.studio.authoring.generatePrompts({
        videoId: w.video.id,
        segmentId: draft.id,
        step,
        adapterVersionId: promptRun.choice?.adapterVersionId,
      }),
    );
    setDraft(updated);
    setNotice(
      step === 'describe'
        ? '已写入中文描述，可编辑后点击“适配为最终提示词”。'
        : '已写入返回的提示词。若本次仅返回英文，中文会保留，可使用翻译按钮更新。',
    );
    await view.refresh();
  }

  return (
    <div className="workbench">
      <div className="workbench-heading">
        <div>
          <div className="title-line">
            <h1>{title}</h1>
            <Status value={status} />
            {dirty && <span className="unsaved-dot" title="有未保存修改" />}
          </div>
          <p>
            {stage === 'plan'
              ? '编辑素材、镜头描述与最终提示词，确认后开始生成。'
              : stage === 'review'
                ? '预览每个段落的结果，采用满意的版本后确认。'
                : stage === 'export'
                  ? '按已采用的段落结果生成成片，预览确认后导出。'
                  : stage === 'script'
                    ? '写下创意并生成故事脚本，确认后进入素材准备。'
                    : '编辑并确认当前步骤，按你的节奏推进视频制作。'}
          </p>
        </div>
        <div className="top-actions">
          {stage !== 'review' && stage !== 'export' && (
            <Button
              small
              onClick={() =>
                guard(() =>
                  setTemplateKey(
                    // 段落提示词的创作模板是 promptGeneration；模型写法在“设置 → 模型适配”中编辑。
                    stage === 'plan' ? 'promptGeneration' : (stage as PromptOperation),
                  ),
                )
              }
            >
              编辑本环节模板
            </Button>
          )}
          <Button small onClick={() => guard(() => setVideoSettings(true))}>
            视频设置
          </Button>
          <Button disabled={view.busy || stage === 'export'} onClick={() => void view.run(save)}>
            <Save size={17} />
            保存修改
          </Button>
          {stage !== 'export' && stage !== 'review' && stage !== 'plan' && (
            <Button disabled={view.busy} onClick={() => view.run(generate)}>
              <Sparkles size={17} />
              LLM 生成
            </Button>
          )}
          {stage === 'plan' && (
            <>
              <Button
                loading={planning}
                disabled={view.busy}
                onClick={() =>
                  guard(() => {
                    setPlanning(true);
                    void view
                      .run(async () => {
                        if (
                          latest &&
                          !(await confirmAction('重新规划将替换当前段落及提示词，继续？'))
                        )
                          return;
                        await unwrap(
                          window.studio.authoring.generate({ videoId: w.video.id, stage: 'plan' }),
                        );
                        const fresh = await unwrap(
                          window.studio.videos.get({ videoId: w.video.id }),
                        );
                        setActiveId(fresh.segments[0]?.id);
                        setDraft(fresh.segments[0]);
                        await view.refresh();
                      })
                      .finally(() => setPlanning(false));
                  })
                }
              >
                <Sparkles size={17} />
                {latest ? '重新规划' : '规划段落'}
              </Button>
            </>
          )}
          <Button primary disabled={view.busy} onClick={() => void view.run(confirmStage)}>
            {stage === 'plan'
              ? '确认并生成'
              : stage === 'export'
                ? '生成成片'
                : stage === 'assets'
                  ? '确认素材方案'
                  : '确认并继续'}
          </Button>
          <Button onClick={() => setHistory(true)}>
            <History size={18} />
            历史
          </Button>
        </div>
      </div>
      <div className="video-spec-bar">
        <strong>视频规格</strong>
        <NativeSelect
          aria-label="视频比例"
          disabled={w.project.ratioLocked || view.busy}
          value={w.video.spec.aspectRatio}
          onChange={(e) => guard(() => setRatio(e.target.value))}
        >
          {['16:9', '9:16', '1:1', '4:3', '3:4'].map((r) => (
            <option key={r}>{r}</option>
          ))}
        </NativeSelect>
        <span className="ratio-hint">
          {w.project.ratioLocked ? '项目已锁定' : '项目未锁定，可调整'}
        </span>
        <span className="spec-divider" />
        <span>
          <Monitor size={17} />
          {w.video.spec.width} × {w.video.spec.height}
        </span>
        <span>
          <Clock3 size={17} />
          目标 {w.video.spec.targetSeconds} 秒
        </span>
        <span>
          <Clock3 size={17} />
          预计{' '}
          {w.segments.reduce(
            (n, s) => n + (s.id === draft?.id ? draft.plannedSeconds : s.plannedSeconds),
            0,
          )}{' '}
          秒
        </span>
        <button className="text-button project-settings-link" onClick={onProjectSettings}>
          <Settings2 size={17} />
          项目设置
        </button>
      </div>
      <NoticeToast message={notice} />
      {stage === 'plan' && (!latest || status === 'needs_update') && (
        <div className="context-hint">
          <span>
            {latest
              ? '方案有修改，请核对生成类型、素材和最终提示词后重新确认。'
              : '先规划段落，检查镜头描述和素材，再编写当前段落的中英文最终提示词。'}
          </span>
        </div>
      )}
      {isEditor && (
        <>
          <SegmentCards
            workspace={w}
            selectedId={selected?.id}
            busy={view.busy}
            onSelect={changeSegment}
            onPreview={(resultId) => setPreview({ resultId })}
            referenceFile={referenceFile}
          />
          {draft && stage === 'plan' && (
            <SegmentEditor
              workflowId={
                w.video.videoWorkflowId ??
                w.project.videoWorkflowId ??
                settings?.generationDefaults?.videoWorkflowId
              }
              settings={settings}
              previewResultId={latestResult?.id}
              resultActions={
                <>
                  {latestResult && latestResult.id !== draft.adoptedResultId && (
                    <Button
                      small
                      disabled={view.busy}
                      onClick={() =>
                        view.run(async () => {
                          await save();
                          setDraft(
                            await unwrap(
                              window.studio.history.adopt({
                                videoId: w.video.id,
                                segmentId: draft.id,
                                resultId: latestResult.id,
                              }),
                            ),
                          );
                          await view.refresh();
                        })
                      }
                    >
                      采用此版本
                    </Button>
                  )}
                  <Button small onClick={() => onStage('export')}>
                    成片剪辑
                  </Button>
                </>
              }
              workspace={w}
              draft={draft}
              onChange={setDraft}
              busy={view.busy}
              onPick={() => setPicker(true)}
              onPreview={(resultId) => setPreview({ resultId })}
              promptDisabled={!latest}
              promptRun={promptRun}
              onPrompt={(step) => view.run(() => writeSegmentPrompt(step))}
              onTranslate={applyTranslated}
              generateDisabled={!latest}
              onGenerate={(serviceId) => {
                setTaskServiceId(serviceId);
                setGenerationRequest('current');
              }}
            />
          )}
          {stage === 'review' && selected && (
            <section className="panel review-panel">
              <div className="section-heading">
                <h2>{selected.title}</h2>
                <Button onClick={() => setHistory(true)}>打开历史，选择采用版本</Button>
              </div>
              {selected.adoptedResultId ? (
                <>
                  <div className="adopted-preview">
                    <video
                      controls
                      src={mediaUrl(
                        w.results.find((r) => r.id === selected.adoptedResultId)?.fileId ?? '',
                      )}
                    />
                  </div>
                  <p className="success-text">
                    <Check size={17} />
                    已采用此版本
                  </p>
                </>
              ) : (
                <Empty
                  title="为这个段落选择一个结果"
                  description="在生成历史中预览并采用满意的版本。"
                >
                  <Button onClick={() => setHistory(true)}>查看生成历史</Button>
                </Empty>
              )}
            </section>
          )}
        </>
      )}
      {!isEditor && stage !== 'export' && (
        <div className="stage-content">
          <StageEditor
            stage={stage}
            text={text}
            onChange={setText}
            video={videoDraft}
            onVideoChange={setVideoDraft}
          />
          {stage === 'assets' && (
            <AssetLibrary project={w.project} workspace={w} embedded {...view} />
          )}
        </div>
      )}
      {stage === 'export' && (
        <div className="stage-content">
          <section className="panel">
            <h2>成片准备</h2>
            <p>
              {w.segments.length} 个段落，已采用{' '}
              {w.segments.filter((s) => s.adoptedResultId).length}{' '}
              个结果。按当前顺序拼接，保留视频模型生成的声音。
            </p>
            <div className="composition-list">
              {w.compositions
                .slice()
                .reverse()
                .map((c) => (
                  <article className="composition-item" key={c.id}>
                    <div className="section-heading">
                      <strong>成片 · {new Date(c.createdAt).toLocaleString()}</strong>
                      <Status value={c.status} />
                    </div>
                    {c.info && (
                      <p className="muted">
                        {c.info.width} × {c.info.height} · {c.info.durationSeconds.toFixed(1)} 秒
                      </p>
                    )}
                    {c.error && <p className="inline-error">{c.error}</p>}
                    {c.fileId && (
                      <div className="row">
                        <Button onClick={() => setPreview({ fileId: c.fileId })}>
                          <Play size={16} />
                          预览成片
                        </Button>
                        <Button
                          primary
                          onClick={() =>
                            void view.run(async () => {
                              await unwrap(
                                window.studio.compositions.confirm({ compositionId: c.id }),
                              );
                              await unwrap(window.studio.media.saveAs({ fileId: c.fileId! }));
                              await view.refresh();
                            })
                          }
                        >
                          确认并导出
                        </Button>
                      </div>
                    )}
                  </article>
                ))}
            </div>
          </section>
        </div>
      )}
      {generationRequest && (
        <GenerationDialog
          workspace={{ ...w, segments: w.segments.map((s) => (s.id === draft?.id ? draft : s)) }}
          segmentId={draft?.id}
          settings={settings}
          initialServiceId={generationRequest === 'current' ? taskServiceId : undefined}
          scope={generationRequest}
          busy={view.busy}
          onClose={() => setGenerationRequest(null)}
          onSubmit={(choice) => void view.run(() => submitGeneration(choice))}
        />
      )}
      {picker && draft && (
        <AssetPicker
          workspace={w}
          segmentId={draft.id}
          generationMode={draft.generationMode ?? 'T2VA'}
          onCreated={view.refresh}
          selected={draft.references}
          onClose={() => setPicker(false)}
          onApply={(references) => setDraft({ ...draft, references })}
        />
      )}
      {history && (
        <HistoryDrawer
          workspace={w}
          segment={selected}
          {...view}
          onClose={() => setHistory(false)}
          onAdopt={(s) => {
            if (draft?.id === s.id)
              setDraft({ ...draft, revision: s.revision, adoptedResultId: s.adoptedResultId });
          }}
          onRestore={(s) => {
            setActiveId(s.id);
            setDraft(s);
          }}
        />
      )}
      {preview && (
        <PreviewModal {...preview} run={view.run} onClose={() => setPreview(undefined)} />
      )}
      {pending && (
        <Modal title="保存当前修改？" onClose={() => setPending(null)}>
          <p>当前内容尚未保存。你可以先保存，再切换到其他内容。</p>
          <div className="modal-actions">
            <Button onClick={() => setPending(null)}>取消</Button>
            <Button
              onClick={() => {
                const next = pending;
                setPending(null);
                next();
              }}
            >
              放弃修改并继续
            </Button>
            <Button
              primary
              disabled={view.busy}
              onClick={() =>
                void view.run(async () => {
                  await save();
                  const next = pending;
                  setPending(null);
                  next();
                })
              }
            >
              保存并继续
            </Button>
          </div>
        </Modal>
      )}
      {videoSettings && settings && (
        <VideoSettingsDialog
          video={w.video}
          project={w.project}
          settings={settings}
          onDirtyChange={setSettingsDirty}
          onSaved={view.refresh}
          onClose={() => setVideoSettings(false)}
          onSaveAs={() => {
            setVideoSettings(false);
            guard(() => setSavePreset(true));
          }}
        />
      )}
      {templateKey && (
        <VideoTemplateDialog
          videoId={w.video.id}
          operation={templateKey}
          segmentId={draft?.id}
          onDirtyChange={setTemplateDirty}
          onClose={() => {
            setTemplateKey(undefined);
            setTemplateDirty(false);
          }}
        />
      )}
      {savePreset && <SavePresetDialog videoId={w.video.id} onClose={() => setSavePreset(false)} />}
    </div>
  );
}
