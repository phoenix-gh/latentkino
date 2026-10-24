import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Textarea } from '../../components/ui/textarea';
import React, { useState, useEffect } from 'react';
import { Save, LockKeyhole, UnlockKeyhole } from 'lucide-react';
import type { Project, Settings, Video } from '../../shared/domain';
import { Button, Field, unwrap, type ViewProps } from '../../renderer/ui';
export function ProjectSettings({
  project,
  settings,
  videos,
  ...view
}: ViewProps & { project: Project; settings?: Settings; videos: Video[] }) {
  const [draft, setDraft] = useState(project);
  useEffect(() => setDraft(project), [project.id, project.revision]);
  const patch = (value: Partial<Project>) => setDraft({ ...draft, ...value });
  const save = () =>
    view.run(async () => {
      if (
        draft.ratioLocked &&
        (!project.ratioLocked ||
          draft.defaultSpec.aspectRatio !== project.defaultSpec.aspectRatio) &&
        videos.length &&
        !confirm(
          `这会将本项目 ${videos.length} 个视频统一为 ${draft.defaultSpec.aspectRatio}，并标记受影响的制作内容需要更新。旧结果会保留。继续吗？`,
        )
      )
        return;
      await unwrap(window.studio.projects.save(draft));
      await view.refresh();
    });
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>项目设置</h1>
          <p>设置项目的视觉方向、画面比例与默认工作流。</p>
        </div>
        <Button primary disabled={view.busy} onClick={() => void save()}>
          <Save size={17} />
          保存修改
        </Button>
      </div>
      <div className="settings-form">
        <section className="panel">
          <h2>基本设定</h2>
          <div className="form-grid">
            <Field label="项目名称">
              <Input value={draft.name} onChange={(e) => patch({ name: e.target.value })} />
            </Field>
          </div>
          <Field label="项目描述">
            <Textarea
              rows={2}
              value={draft.description}
              onChange={(e) => patch({ description: e.target.value })}
            />
          </Field>
          <Field label="默认视觉风格">
            <Textarea
              rows={3}
              value={draft.style}
              onChange={(e) => patch({ style: e.target.value })}
              placeholder="例如：电影感、自然光、温暖色调、写实质感"
            />
          </Field>
        </section>
        <section className="panel">
          <h2>画面与比例</h2>
          <div className="form-grid">
            <Field label="项目默认比例">
              <NativeSelect
                value={draft.defaultSpec.aspectRatio}
                onChange={(e) => {
                  const ratio = e.target.value;
                  const [w, h] = ratio.split(':').map(Number);
                  patch({
                    defaultSpec: {
                      ...draft.defaultSpec,
                      aspectRatio: ratio,
                      width: w >= h ? 1920 : 1080,
                      height: w >= h ? Math.round((1920 * h) / w) : Math.round((1080 * h) / w),
                    },
                  });
                }}
              >
                {['16:9', '9:16', '1:1', '4:3', '3:4'].map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="默认帧率">
              <Input
                type="number"
                min={1}
                max={120}
                value={draft.defaultSpec.fps}
                onChange={(e) =>
                  patch({ defaultSpec: { ...draft.defaultSpec, fps: Number(e.target.value) } })
                }
              />
            </Field>
          </div>
          <label className="check-row">
            <input
              type="checkbox"
              checked={draft.ratioLocked}
              onChange={(e) => patch({ ratioLocked: e.target.checked })}
            />
            {draft.ratioLocked ? <LockKeyhole size={17} /> : <UnlockKeyhole size={17} />}
            锁定整个项目的画幅比例
          </label>
          <p className="muted">未锁定时，每个视频可自行调整；同一视频的所有段落使用同一比例。</p>
        </section>
        <section className="panel">
          <h2>生成工作流</h2>
          <div className="form-grid">
            <Field label="参考图生成工作流">
              <NativeSelect
                value={draft.imageWorkflowId ?? ''}
                onChange={(e) => patch({ imageWorkflowId: e.target.value || undefined })}
              >
                <option value="">请选择图片工作流</option>
                {settings?.workflows
                  .filter((w) => w.outputType === 'image')
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} · {w.createdAt.slice(0, 16).replace('T', ' ')}
                    </option>
                  ))}
              </NativeSelect>
            </Field>
            <Field label="视频生成工作流">
              <NativeSelect
                value={draft.videoWorkflowId ?? ''}
                onChange={(e) => patch({ videoWorkflowId: e.target.value || undefined })}
              >
                <option value="">使用全局默认</option>
                {settings?.workflows
                  .filter((w) => w.outputType === 'video')
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} · {w.createdAt.slice(0, 16).replace('T', ' ')}
                    </option>
                  ))}
              </NativeSelect>
            </Field>
          </div>
          <Field label="项目提示词规范">
            <NativeSelect
              value={draft.promptProfileId ?? ''}
              onChange={(event) => patch({ promptProfileId: event.target.value || undefined })}
            >
              <option value="">使用全局默认</option>
              <option value="h3">MiniMax H3</option>
              <option value="generic-video">通用视频</option>
            </NativeSelect>
          </Field>
          <Field label="项目默认 LLM">
            <NativeSelect
              value={
                draft.defaultModelRef
                  ? `${draft.defaultModelRef.providerId}/${draft.defaultModelRef.modelId}`
                  : ''
              }
              onChange={(e) => {
                const [providerId, modelId] = e.target.value.split('/');
                patch({ defaultModelRef: providerId ? { providerId, modelId } : undefined });
              }}
            >
              <option value="">使用工作站默认模型</option>
              {settings?.providers
                .filter((p) => p.enabled)
                .flatMap((p) =>
                  p.models.map((m) => (
                    <option key={p.id + '/' + m.id} value={p.id + '/' + m.id}>
                      {p.name} / {m.name}
                    </option>
                  )),
                )}
            </NativeSelect>
          </Field>
          <p className="muted">
            工作流与模型在「模型与工作流」中添加。修改这里的默认配置不会覆盖生成历史。
          </p>
        </section>
      </div>
    </>
  );
}
