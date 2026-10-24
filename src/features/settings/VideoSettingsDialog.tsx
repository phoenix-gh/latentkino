import type { VideoVisualStyle } from '../../shared/visual-style';
import { VideoStyleFields } from '../styles/VideoStyleFields';
import React, { useEffect, useState } from 'react';
import type { Video, Project, Settings, VideoGenerationSettings } from '../../shared/domain';
import { resolveVideoGenerationSettings, SETTING_SOURCES } from '../../shared/video-settings';
import { NativeSelect } from '../../components/ui/native-select';
import { Button, Field, unwrap } from '../../renderer/ui';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../../components/ui/dialog';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../../components/ui/tabs';
import { Badge } from '../../components/ui/badge';
import { FieldGroup } from '../../components/ui/field';
import { SlidersHorizontal, Clapperboard, FileText, X, ArrowUpRight } from 'lucide-react';
import './video-settings-dialog.css';
import { GenerationSettingsFields } from './GenerationSettingsFields';
export function VideoSettingsDialog({
  video,
  project,
  settings,
  onClose,
  onSaved,
  onSaveAs,
  onDirtyChange,
  templateActions = [],
}: {
  video: Video;
  project: Project;
  settings: Settings;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onSaveAs: () => void;
  onDirtyChange: (dirty: boolean) => void;
  templateActions?: { label: string; onClick: () => void }[];
}) {
  const [initial, setInitial] = useState<VideoGenerationSettings>({
      videoWorkflowId: video.videoWorkflowId,
      promptProfileId: video.promptProfileId,
    }),
    [draft, setDraft] = useState(initial),
    [revision, setRevision] = useState(video.revision),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [aspectRatio, setAspectRatio] = useState(video.spec.aspectRatio),
    [initialRatio, setInitialRatio] = useState(video.spec.aspectRatio);
  const [style, setStyle] = useState<VideoVisualStyle>(video.visualStyle ?? { mode: 'inherit' }),
    [initialStyle, setInitialStyle] = useState(style),
    [editingStyle, setEditingStyle] = useState(false);
  const dirty =
      editingStyle ||
      JSON.stringify(style) !== JSON.stringify(initialStyle) ||
      aspectRatio !== initialRatio ||
      JSON.stringify(draft) !== JSON.stringify(initial),
    effective = resolveVideoGenerationSettings(draft, project, settings);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty]);
  const close = () => {
    if (busy || editingStyle) return;
    if (!dirty || confirm('视频设置有未保存修改，放弃并关闭？')) onClose();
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
      <DialogContent
        className="video-settings-dialog"
        showCloseButton={false}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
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
        <Tabs defaultValue="basic" className="vs-tabs">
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
                      <span>生效工作流：{effective.workflow?.name ?? '尚未配置'}</span>
                      {source(SETTING_SOURCES[effective.workflowSource])}
                    </div>
                  }
                  profileHint={
                    <div className="vs-effective">
                      <span>
                        生效提示词规范：
                        {effective.profileId === 'h3'
                          ? 'MiniMax H3'
                          : effective.profileId === 'generic-video'
                            ? '通用视频'
                            : '尚未配置'}
                      </span>
                      {source(
                        effective.usesWorkflowProfile
                          ? '工作流规范'
                          : SETTING_SOURCES[effective.profileSource],
                      )}
                    </div>
                  }
                />
              </fieldset>
              <section className="vs-service" aria-label="生成服务">
                <span className="muted">ComfyUI 服务</span>
                <strong>
                  {settings.services.find(
                    (s) =>
                      s.id === (settings.activeComfyServiceId || effective.workflow?.serviceId),
                  )?.name ?? '尚未配置'}
                </strong>
                {source(settings.activeComfyServiceId ? '当前生成服务' : '工作流绑定')}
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
              <section className="vs-template-save">
                <div>
                  <h3>保存为模板套装</h3>
                  <p className="muted">将当前视频的提示词模板保存下来，下次制作时直接选用。</p>
                </div>
                <Button disabled={busy || dirty} onClick={onSaveAs}>
                  另存为提示词模板
                </Button>
              </section>
              {dirty && <p className="muted">请先保存设置，再编辑或另存模板。</p>}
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
