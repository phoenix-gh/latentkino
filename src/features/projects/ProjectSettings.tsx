import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { Clapperboard, FolderPen, Info, LockKeyhole, Palette, Save, Trash2 } from 'lucide-react';
import {
  PRODUCTION_MODE_LABELS,
  PROJECT_PRODUCTION_MODES,
  type ProjectProductionMode,
} from '../../shared/production-flows';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Textarea } from '../../components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { confirmAction } from '../../renderer/dialogs';
import { NoticeToast } from '../../renderer/NoticeToast';
import { Button, Field, unwrap, type ViewProps } from '../../renderer/ui';
import type { ImageGenerationTarget, Project, Settings, Video } from '../../shared/domain';
import { availableModelChoices } from '../../shared/model-selection';
import { resolveVideoGenerationSettings, SETTING_SOURCES } from '../../shared/video-settings';
import { ImageGenerationFields } from '../settings/ImageGenerationFields';
import { ImageGenerationHint } from '../settings/ImageGenerationHint';
import { GenerationSettingsFields } from '../settings/GenerationSettingsFields';
import { AspectRatioSelector } from '../settings/AspectRatioSelector';
import type { SchemeOption } from '../prompts/scheme-templates';
import './project-settings.css';

const PROJECT_CATEGORIES = [
  { value: 'info', label: '基本信息', icon: FolderPen },
  { value: 'appearance', label: '画面与风格', icon: Palette },
  { value: 'generation', label: '生成方案', icon: Clapperboard },
];

type ProjectSettingsProps = ViewProps & {
  project: Project;
  settings?: Settings;
  videos: Video[];
  setGuard?: (guard: ((next: () => void) => void) | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** 项目删除后由外层刷新项目列表并切到其他项目。 */
  onRemoved?: (projectId: string) => Promise<void>;
};

/** 三个分类共用项目草稿；这里只编辑项目默认值，不覆盖单个视频的显式生成配置。 */
export function ProjectSettings({
  project,
  settings,
  videos,
  setGuard,
  onDirtyChange,
  onRemoved,
  ...view
}: ProjectSettingsProps) {
  const [draft, setDraft] = useState(project);
  const [selectedCategory, setSelectedCategory] = useState('info');
  const [schemes, setSchemes] = useState<SchemeOption[]>([]);
  const [notice, setNotice] = useState('');
  const navigationCallbacks = useRef({ setGuard, onDirtyChange });
  navigationCallbacks.current = { setGuard, onDirtyChange };

  const dirty = JSON.stringify(draft) !== JSON.stringify(project);
  const imageTarget =
    draft.imageGeneration ??
    (draft.imageWorkflowId
      ? { source: 'workflow' as const, workflowId: draft.imageWorkflowId }
      : undefined);
  const textModels = availableModelChoices(settings?.providers ?? []);
  const selectedTextModelAvailable =
    !draft.defaultModelRef ||
    textModels.some(
      ({ provider, model }) =>
        provider.id === draft.defaultModelRef?.providerId &&
        model.id === draft.defaultModelRef?.modelId,
    );
  const effectiveVideo = settings ? resolveVideoGenerationSettings({}, draft, settings) : undefined;

  useEffect(() => setDraft(project), [project.id, project.revision]);
  useEffect(() => {
    let live = true;
    void unwrap(window.studio.promptTemplates.schemes())
      .then((rows) => {
        if (live) setSchemes(rows);
      })
      .catch((error) => {
        if (live) setNotice(error instanceof Error ? error.message : String(error));
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    // 分类切换保留同一草稿；只有离开整个项目设置才确认是否放弃。
    navigationCallbacks.current.onDirtyChange?.(dirty || view.busy);
    navigationCallbacks.current.setGuard?.(
      dirty || view.busy
        ? async (next) => {
            if (view.busy) return;
            if (await confirmAction(uiText('项目设置有未保存修改，放弃并离开？'))) next();
          }
        : null,
    );
  }, [dirty, view.busy]);
  useEffect(() => {
    return () => {
      navigationCallbacks.current.setGuard?.(null);
      navigationCallbacks.current.onDirtyChange?.(false);
    };
  }, []);

  function patch(value: Partial<Project>) {
    setNotice('');
    setDraft((current) => ({ ...current, ...value }));
  }

  function changeImageGeneration(target: ImageGenerationTarget | undefined) {
    if (!target) {
      // 同时清除旧绑定，避免选择继承后旧项目仍覆盖工作站默认。
      patch({ imageGeneration: undefined, imageWorkflowId: undefined });
      return;
    }
    patch({
      imageGeneration: target,
      ...(target.source === 'workflow' ? { imageWorkflowId: target.workflowId } : {}),
    });
  }

  function changeAspectRatio(aspectRatio: string) {
    const [ratioWidth, ratioHeight] = aspectRatio.split(':').map(Number);
    const width = ratioWidth >= ratioHeight ? 1920 : 1080;
    patch({
      defaultSpec: {
        ...draft.defaultSpec,
        aspectRatio,
        width,
        height: Math.round((width * ratioHeight) / ratioWidth),
      },
    });
  }

  function changeTextModel(selection: string) {
    const [providerId, modelId] = selection.split('/');
    patch({ defaultModelRef: providerId ? { providerId, modelId } : undefined });
  }

  function save() {
    return view.run(async () => {
      setNotice('');
      const synchronizesExistingVideos =
        draft.ratioLocked &&
        (!project.ratioLocked ||
          draft.defaultSpec.aspectRatio !== project.defaultSpec.aspectRatio) &&
        videos.length > 0;
      if (
        synchronizesExistingVideos &&
        !(await confirmAction(
          uiText(
            '这会将本项目 {0} 个视频统一为 {1}，并标记受影响的制作内容需要更新。旧结果会保留。继续吗？',
            videos.length,
            draft.defaultSpec.aspectRatio,
          ),
        ))
      )
        return;
      await unwrap(window.studio.projects.save(draft));
      await view.refresh();
      setNotice(uiText('项目设置已保存。'));
    });
  }

  /** 彻底删除项目：记录与不再被其他项目使用的媒体文件一起删除，不能撤销，所以先确认。 */
  function removeProject() {
    return view.run(async () => {
      const confirmed = await confirmAction(
        uiText(
          '删除「{0}」及其中 {1} 个视频、全部素材和生成文件？删除后不能恢复。',
          project.name,
          videos.length,
        ),
        { title: uiText('删除项目'), confirmLabel: uiText('删除') },
      );
      if (!confirmed) return;
      const result = await unwrap(
        window.studio.projects.remove({
          projectId: project.id,
          expectedRevision: project.revision,
        }),
      );
      // 记录已删除；个别文件正被占用时留在磁盘上，提示用户但不影响删除结果。
      if (result.failedFiles.length)
        setNotice(uiText('项目已删除，{0} 个文件正被占用未能删除。', result.failedFiles.length));
      await onRemoved?.(project.id);
    });
  }

  return (
    <section className="project-settings-page" aria-label={uiText('项目设置')}>
      <NoticeToast message={notice} />
      <header className="ps-heading">
        <div>
          <h1>{uiText('项目设置')}</h1>
          <p>{uiText('管理项目默认值，视频可单独调整。')}</p>
        </div>
        <span className="ps-project-name" title={project.name}>
          {project.name}
        </span>
      </header>
      <div className="ps-frame">
        <Tabs
          orientation="vertical"
          value={selectedCategory}
          onValueChange={setSelectedCategory}
          className="ps-tabs"
        >
          <TabsList className="ps-navigation" aria-label={uiText('项目设置分类')}>
            {PROJECT_CATEGORIES.map(({ value, label, icon: Icon }) => (
              <TabsTrigger key={value} value={value} disabled={view.busy}>
                <Icon aria-hidden="true" />
                {uiText(label)}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="ps-content">
            <TabsContent value="info">
              <div className="ps-section-heading">
                <h2>{uiText('基本信息')}</h2>
                <p>{uiText('用名称和描述说明这个项目。')}</p>
              </div>
              <fieldset className="ps-fields" disabled={view.busy}>
                <Field label={uiText('项目名称')}>
                  <Input
                    value={draft.name}
                    onChange={(event) => patch({ name: event.target.value })}
                  />
                </Field>
                {/* 制作方式决定视频的步骤，项目里有视频后只读；旧项目没有记录，按故事创作。 */}
                {videos.length === 0 ? (
                  <Field label={uiText('制作方式')} hint={uiText('项目里有视频后不能再修改。')}>
                    <NativeSelect
                      aria-label={uiText('制作方式')}
                      value={draft.productionMode ?? 'storyboard'}
                      onChange={(event) =>
                        patch({ productionMode: event.target.value as ProjectProductionMode })
                      }
                    >
                      {PROJECT_PRODUCTION_MODES.map((mode) => (
                        <option key={mode} value={mode}>
                          {uiText(PRODUCTION_MODE_LABELS[mode])}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                ) : (
                  <Field label={uiText('制作方式')} hint={uiText('项目里已有视频，不能修改。')}>
                    <Input
                      readOnly
                      aria-label={uiText('制作方式')}
                      value={PRODUCTION_MODE_LABELS[draft.productionMode ?? 'storyboard']}
                    />
                  </Field>
                )}
                <Field label={uiText('项目描述')}>
                  <Textarea
                    rows={4}
                    value={draft.description}
                    onChange={(event) => patch({ description: event.target.value })}
                    placeholder={uiText('描述主题、内容方向或创作目标…')}
                  />
                </Field>
              </fieldset>
              <div className="ps-danger">
                <div>
                  <strong>{uiText('删除项目')}</strong>
                  <p>{uiText('删除项目下的全部视频、素材和生成文件，不能恢复。')}</p>
                </div>
                <Button className="ps-danger-button" disabled={view.busy} onClick={removeProject}>
                  <Trash2 size={15} aria-hidden="true" />
                  {uiText('删除项目')}
                </Button>
              </div>
            </TabsContent>
            <TabsContent value="appearance">
              <div className="ps-section-heading">
                <h2>{uiText('画面与风格')}</h2>
                <p>{uiText('统一项目的画幅、帧率与视觉方向。')}</p>
              </div>
              <fieldset className="ps-fields" disabled={view.busy}>
                <AspectRatioSelector
                  label={uiText('项目默认比例')}
                  value={draft.defaultSpec.aspectRatio}
                  originalRatio={project.defaultSpec.aspectRatio}
                  disabled={view.busy}
                  onChange={changeAspectRatio}
                />
                <div className="ps-spec-row">
                  <Field label={uiText('默认帧率')}>
                    <Input
                      type="number"
                      min={1}
                      max={120}
                      title={uiText('每秒帧数（fps）')}
                      value={draft.defaultSpec.fps}
                      onChange={(event) =>
                        patch({
                          defaultSpec: { ...draft.defaultSpec, fps: Number(event.target.value) },
                        })
                      }
                    />
                  </Field>
                </div>
                <label className="ps-ratio-lock">
                  <span>
                    <LockKeyhole size={15} aria-hidden="true" />
                    {uiText('锁定整个项目的画幅比例')}
                  </span>
                  <input
                    type="checkbox"
                    checked={draft.ratioLocked}
                    onChange={(event) => patch({ ratioLocked: event.target.checked })}
                  />
                </label>
                <p className="ps-note">
                  {uiText('锁定后统一所有视频的画幅；未锁定时，视频可单独调整。')}
                </p>
                <div className="ps-style">
                  <div className="ps-field-info">
                    <Field label={uiText('默认视觉风格')}>
                      <Textarea
                        rows={4}
                        value={draft.style}
                        onChange={(event) => patch({ style: event.target.value })}
                        placeholder={uiText('例如：自然光、温暖色调、写实材质、克制的镜头运动…')}
                      />
                    </Field>
                    <span
                      className="ps-info"
                      tabIndex={0}
                      role="img"
                      title={uiText(
                        '视频未单独指定风格时沿用这里的描述。新风格用于后续提示词生成，已有提示词与生成结果保持原样。',
                      )}
                      aria-label={uiText('风格继承说明')}
                    >
                      <Info size={14} aria-hidden="true" />
                    </span>
                  </div>
                </div>
              </fieldset>
            </TabsContent>
            <TabsContent value="generation">
              <div className="ps-section-heading">
                <h2>{uiText('生成方案')}</h2>
                <p>{uiText('未单独指定时沿用工作站配置。')}</p>
              </div>
              <fieldset className="ps-fields ps-generation" disabled={view.busy}>
                <section className="ps-generation-group" aria-label={uiText('文字创作默认设置')}>
                  <h3>{uiText('文字创作')}</h3>
                  <div className="ps-fields">
                    <Field label={uiText('项目默认 LLM')}>
                      <NativeSelect
                        value={
                          draft.defaultModelRef
                            ? `${draft.defaultModelRef.providerId}/${draft.defaultModelRef.modelId}`
                            : ''
                        }
                        onChange={(event) => changeTextModel(event.target.value)}
                      >
                        <option value="">{uiText('使用工作站默认模型')}</option>
                        {!selectedTextModelAvailable && draft.defaultModelRef && (
                          <option
                            value={`${draft.defaultModelRef.providerId}/${draft.defaultModelRef.modelId}`}
                          >
                            {uiText('原文字模型已不可用，请重新选择')}
                          </option>
                        )}
                        {textModels.map(({ provider, model }) => (
                          <option
                            key={`${provider.id}/${model.id}`}
                            value={`${provider.id}/${model.id}`}
                          >
                            {provider.name} / {model.name || model.model}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>
                    <Field label={uiText('默认创作方案')}>
                      <NativeSelect
                        aria-label={uiText('默认创作方案')}
                        value={draft.creativeSchemeId ?? ''}
                        onChange={(event) =>
                          patch({ creativeSchemeId: event.target.value || undefined })
                        }
                      >
                        <option value="">
                          {uiText('未设置（新建视频和共享素材使用内置“通用”）')}
                        </option>
                        {schemes.map((scheme) => (
                          <option key={scheme.id} value={scheme.id}>
                            {scheme.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>
                  </div>
                </section>
                <section className="ps-generation-group" aria-label={uiText('项目图片生成设置')}>
                  <div className="ps-group-heading">
                    <h3>{uiText('图片生成')}</h3>
                    {settings && <ImageGenerationHint project={draft} settings={settings} />}
                  </div>
                  {settings ? (
                    <ImageGenerationFields
                      value={imageTarget}
                      settings={settings}
                      onChange={changeImageGeneration}
                      emptyLabel={uiText('继承工作站')}
                    />
                  ) : (
                    <p className="ps-note">{uiText('正在读取生成配置…')}</p>
                  )}
                </section>
                <section className="ps-generation-group" aria-label={uiText('项目视频生成设置')}>
                  <h3>{uiText('视频生成')}</h3>
                  {settings ? (
                    <GenerationSettingsFields
                      value={draft}
                      settings={settings}
                      inheritLabel={uiText('使用全局默认')}
                      onChange={patch}
                      workflowHint={
                        <p className="ps-effective">
                          {uiText(
                            '生效方案：{0}',
                            effectiveVideo?.resolvedTarget?.name ?? uiText('尚未配置'),
                          )}
                          <span>
                            {effectiveVideo && SETTING_SOURCES[effectiveVideo.workflowSource]}
                          </span>
                        </p>
                      }
                    />
                  ) : (
                    <p className="ps-note">{uiText('正在读取生成配置…')}</p>
                  )}
                </section>
              </fieldset>
            </TabsContent>
          </div>
        </Tabs>
        <footer className="ps-footer">
          <span className="ps-save-status" aria-live="polite">
            {dirty ? uiText('有未保存的修改') : uiText('设置已保存')}
          </span>
          <Button
            primary
            disabled={view.busy || !dirty || !draft.name.trim()}
            loading={view.busy}
            onClick={save}
          >
            <Save size={15} aria-hidden="true" />
            {uiText('保存修改')}
          </Button>
        </footer>
      </div>
    </section>
  );
}
