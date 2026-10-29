import { confirmAction } from '../../renderer/dialogs';
import { resolveComfyServiceId } from '../../shared/comfy-service-selection';
import type { VideoVisualStyle } from '../../shared/visual-style';
import { VideoStyleFields } from '../styles/VideoStyleFields';
import React, { useEffect, useState } from 'react';
import type {
  Video,
  Project,
  Settings,
  VideoGenerationSettings,
  VideoGenerationTarget,
} from '../../shared/domain';
import {
  resolveSelectableVideoGenerationTarget,
  resolveVideoGenerationSettings,
  SETTING_SOURCES,
} from '../../shared/video-settings';
import { videoTargetKey } from '../../shared/video-generation';
import { NativeSelect } from '../../components/ui/native-select';
import { Button, Field, unwrap } from '../../renderer/ui';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../../components/ui/dialog';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../../components/ui/tabs';
import { Badge } from '../../components/ui/badge';
import { FieldGroup } from '../../components/ui/field';
import { SlidersHorizontal, Clapperboard, FileText, X, ArrowUpRight } from 'lucide-react';
import './video-settings-dialog.css';
import { GenerationSettingsFields } from './GenerationSettingsFields';
import { VideoGenerationPicker } from './VideoGenerationPicker';
import { ExecutionTarget } from '../cloud/ExecutionTarget';
import type { Mode } from '../../shared/domain';
export function VideoSettingsDialog({
  video,
  project,
  settings,
  onClose,
  onSaved,
  onDirtyChange,
  templateActions = [],
  executionSelection,
}: {
  video: Video;
  project: Project;
  settings: Settings;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
  templateActions?: { label: string; onClick: () => void }[];
  executionSelection?: {
    mode: Mode;
    /** 仅为本次显式覆盖；未设置时根据视频草稿实时解析继承结果。 */
    videoGeneration?: VideoGenerationTarget;
    serviceId?: string;
    onGenerationChange: (target: VideoGenerationTarget | undefined) => void;
    onServiceChange: (serviceId: string | undefined) => void;
  };
}) {
  const [initial, setInitial] = useState<VideoGenerationSettings>({
    videoWorkflowId: video.videoWorkflowId,
    videoWorkflowIdsByMode: video.videoWorkflowIdsByMode,
    videoGeneration: video.videoGeneration,
    videoGenerationByMode: video.videoGenerationByMode,
  });
  const [draft, setDraft] = useState(initial);
  const [revision, setRevision] = useState(video.revision);
  const [selectedGeneration, setSelectedGeneration] = useState(executionSelection?.videoGeneration);
  const [selectedServiceId, setSelectedServiceId] = useState(executionSelection?.serviceId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [aspectRatio, setAspectRatio] = useState(video.spec.aspectRatio);
  const [initialRatio, setInitialRatio] = useState(video.spec.aspectRatio);
  const [style, setStyle] = useState<VideoVisualStyle>(video.visualStyle ?? { mode: 'inherit' });
  const [initialStyle, setInitialStyle] = useState(style);
  const [editingStyle, setEditingStyle] = useState(false);
  // 编辑风格期间会禁用导航；保留当前分区，避免自动取消选中项并卸载子编辑器。
  const [activeSection, setActiveSection] = useState('basic');
  const dirty =
    editingStyle ||
    videoTargetKey(selectedGeneration) !== videoTargetKey(executionSelection?.videoGeneration) ||
    selectedServiceId !== executionSelection?.serviceId ||
    JSON.stringify(style) !== JSON.stringify(initialStyle) ||
    aspectRatio !== initialRatio ||
    JSON.stringify(draft) !== JSON.stringify(initial);
  const effective = resolveVideoGenerationSettings(draft, project, settings);
  const selectedTarget = executionSelection
    ? resolveSelectableVideoGenerationTarget(
        draft,
        project,
        settings,
        selectedGeneration,
        executionSelection.mode,
      )
    : undefined;
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty]);
  const close = async () => {
    if (busy || editingStyle) return;
    if (!dirty || (await confirmAction('视频设置有未保存修改，放弃并关闭？'))) onClose();
  };
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const saved = await unwrap(
        window.studio.videos.saveGenerationSettings({
          videoId: video.id,
          expectedRevision: revision,
          ...draft,
          aspectRatio,
          visualStyle: style,
        }),
      );
      // 保存视频默认不应把进入弹窗时的继承结果固化为本次覆盖。
      if (
        executionSelection &&
        videoTargetKey(selectedGeneration) !== videoTargetKey(executionSelection.videoGeneration)
      )
        executionSelection.onGenerationChange(selectedGeneration);
      if (executionSelection) executionSelection.onServiceChange(selectedServiceId);
      setInitialStyle(saved.visualStyle ?? { mode: 'inherit' });
      setStyle(saved.visualStyle ?? { mode: 'inherit' });
      setInitial(draft);
      setInitialRatio(aspectRatio);
      setRevision(saved.revision);
      await onSaved();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const source = (name: string) => <Badge variant="secondary">{name}</Badge>;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="video-settings-dialog" showCloseButton={false}>
        <header className="vs-heading">
          <div>
            <DialogTitle>视频设置</DialogTitle>
            <DialogDescription>
              仅对当前视频生效；未指定的设置自动沿用项目集或全局默认。
            </DialogDescription>
          </div>
          <Button small aria-label="关闭视频设置" disabled={busy || editingStyle} onClick={close}>
            <X size={16} />
          </Button>
        </header>
        <Tabs value={activeSection} onValueChange={setActiveSection} className="vs-tabs">
          <TabsList className="vs-navigation" aria-label="视频设置分区">
            <TabsTrigger value="basic" disabled={editingStyle}>
              <SlidersHorizontal />
              基础设置
            </TabsTrigger>
            <TabsTrigger value="generation" disabled={editingStyle}>
              <Clapperboard />
              生成设置
            </TabsTrigger>
            <TabsTrigger value="templates" disabled={editingStyle}>
              <FileText />
              提示词模板
            </TabsTrigger>
          </TabsList>
          <div className="vs-scroll">
            <TabsContent value="basic">
              <FieldGroup>
                <Field
                  label="画幅比例"
                  hint={project.ratioLocked ? '画幅已由项目集锁定。' : '设置当前视频的画面比例。'}
                >
                  <NativeSelect
                    disabled={busy || project.ratioLocked}
                    value={aspectRatio}
                    onChange={(event) => setAspectRatio(event.target.value)}
                  >
                    {[
                      ...new Set([video.spec.aspectRatio, '16:9', '9:16', '1:1', '4:3', '3:4']),
                    ].map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </NativeSelect>
                </Field>
                <VideoStyleFields
                  value={style}
                  onChange={setStyle}
                  projectStyle={project.style}
                  presets={settings.stylePresets ?? []}
                  disabled={busy}
                  onEditingChange={setEditingStyle}
                  onPresetsChanged={onSaved}
                />
              </FieldGroup>
            </TabsContent>
            <TabsContent value="generation">
              <fieldset disabled={busy} className="vs-generation">
                <GenerationSettingsFields
                  value={draft}
                  onChange={setDraft}
                  settings={settings}
                  inheritLabel="跟随项目集"
                  workflowHint={
                    <div className="vs-effective">
                      <span>生效方案：{effective.resolvedTarget?.name ?? '尚未配置'}</span>
                      {source(SETTING_SOURCES[effective.workflowSource])}
                    </div>
                  }
                />
              </fieldset>
              {executionSelection && (
                <FieldGroup>
                  <Field label={`当前分镜生成方案（${executionSelection.mode}）`}>
                    <VideoGenerationPicker
                      settings={settings}
                      ariaLabel="当前分镜视频方案"
                      value={selectedTarget?.target ?? selectedGeneration}
                      mode={executionSelection.mode}
                      disabled={busy}
                      onChange={setSelectedGeneration}
                    />
                  </Field>
                  {selectedTarget?.workflow && (
                    <ExecutionTarget
                      settings={settings}
                      workflowId={selectedTarget.workflow.id}
                      serviceId={selectedServiceId}
                      onServiceChange={setSelectedServiceId}
                    />
                  )}
                </FieldGroup>
              )}
              <section className="vs-service" aria-label="生成服务">
                <span className="muted">
                  {effective.resolvedTarget?.provider ? '模型提供商' : 'ComfyUI 服务'}
                </span>
                <strong>
                  {effective.resolvedTarget?.provider?.name ??
                    settings.services.find(
                      (s) =>
                        s.id ===
                        resolveComfyServiceId(
                          settings.activeComfyServiceId,
                          effective.workflow?.serviceId,
                        ),
                    )?.name ??
                    '尚未配置'}
                </strong>
                {source(
                  effective.resolvedTarget?.provider
                    ? '视频模型指定'
                    : effective.workflow?.serviceId
                      ? '工作流指定'
                      : '系统默认服务',
                )}
              </section>
            </TabsContent>
            <TabsContent value="templates">
              <div className="vs-template-intro">
                <h3>环节模板</h3>
                <p className="muted">编辑当前视频各环节使用的模板提示词。</p>
              </div>
              <div className="vs-template-grid">
                {templateActions.map((action) => (
                  <Button key={action.label} disabled={busy || dirty} onClick={action.onClick}>
                    {action.label}
                    <ArrowUpRight size={16} />
                  </Button>
                ))}
              </div>
              {!templateActions.length && (
                <p className="muted">当前环节没有可编辑的模板，可在对应制作环节中打开。</p>
              )}
              {dirty && <p className="muted">请先保存设置，再编辑模板。</p>}
            </TabsContent>
          </div>
        </Tabs>
        <footer className="vs-footer">
          <div aria-live="polite">
            {error ? (
              <p className="inline-error" role="alert">
                {error}
              </p>
            ) : (
              <span className="muted">{dirty ? '有未保存的修改' : '设置已保存'}</span>
            )}
          </div>
          <div className="vs-footer-actions">
            <Button disabled={busy || editingStyle} onClick={close}>
              取消
            </Button>
            <Button
              primary
              loading={busy}
              disabled={
                busy ||
                !dirty ||
                editingStyle ||
                (style.mode === 'custom' && (!style.name.trim() || !style.prompt.trim()))
              }
              onClick={save}
            >
              保存视频设置
            </Button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
