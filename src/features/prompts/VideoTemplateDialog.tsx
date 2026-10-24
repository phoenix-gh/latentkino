import { NativeSelect } from '../../components/ui/native-select';
import { Textarea } from '../../components/ui/textarea';
import React, { useState, useEffect } from 'react';
import { Button, Modal, unwrap, Field } from '../../renderer/ui';
import { TemplateFields } from './TemplateFields';
import { CONTINUOUS_LABELS, CONTINUOUS_VARIABLES } from './continuous-catalog';
import { PROMPT_DEFINITIONS, type PromptPairTemplate } from './catalog';
import type { VideoPromptConfig, PromptOperation, PromptProfile } from './preset-types';
import type { Mode } from '../../shared/domain';
export function VideoTemplateDialog({
  videoId,
  operation,
  segmentId,
  workflowId,
  promptProfileId,
  generationMode,
  onClose,
  onSaved,
  onDirtyChange,
}: {
  videoId: string;
  operation: PromptOperation;
  segmentId?: string;
  workflowId?: string;
  promptProfileId?: string;
  generationMode?: Mode;
  onClose: () => void;
  onSaved?: () => void;
  onDirtyChange?: (value: boolean) => void;
}) {
  const [sourceName, setSourceName] = useState('所选模板');
  const [config, setConfig] = useState<VideoPromptConfig>(),
    [pair, setPair] = useState<PromptPairTemplate>({ systemPrompt: '', taskPrompt: '' }),
    [profileId, setProfileId] = useState(''),
    [profile, setProfile] = useState<PromptProfile>(),
    [error, setError] = useState(''),
    [preview, setPreview] = useState('');
  const original = config?.bundle.operations[operation],
    originalProfile = config?.bundle.profiles.find((p) => p.id === profileId),
    dirty =
      !!config &&
      (JSON.stringify(original) !== JSON.stringify(pair) ||
        JSON.stringify(profile) !== JSON.stringify(originalProfile));
  useEffect(() => {
    let live = true;
    void unwrap(window.studio.videoPrompts.get({ videoId }))
      .then((c) => {
        if (live) {
          setConfig(c);
          void Promise.all([
            unwrap(window.studio.promptPresets.get({ versionId: c.sourcePresetVersionId })),
            unwrap(window.studio.promptPresets.list()),
          ]).then(([version, presets]) => {
            if (live)
              setSourceName(
                presets.find((p) => p.id === version.presetId)?.name ?? '视频原始模板配置',
              );
          });
          setPair(c.bundle.operations[operation] ?? { systemPrompt: '', taskPrompt: '' });
        }
      })
      .catch((e) => setError(e.message));
    return () => {
      live = false;
    };
  }, [videoId, operation]);
  useEffect(() => {
    onDirtyChange?.(dirty);
    const before = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', before);
    return () => {
      onDirtyChange?.(false);
      window.removeEventListener('beforeunload', before);
    };
  }, [dirty]);
  useEffect(() => {
    if (!config || !workflowId) return;
    let live = true;
    void unwrap(window.studio.settings.list()).then((settings) => {
      const id =
          promptProfileId ?? settings.workflows.find((w) => w.id === workflowId)?.promptProfileId,
        p = config.bundle.profiles.find((p) => p.id === id);
      if (live && p) {
        setProfileId(p.id);
        setProfile(p);
      }
    });
    return () => {
      live = false;
    };
  }, [config?.id, workflowId, promptProfileId]);
  const close = () => {
    if (!dirty || confirm('模板有未保存修改，放弃并关闭？')) onClose();
  };
  const perform = async (fn: () => Promise<void>) => {
    try {
      setError('');
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const label =
    CONTINUOUS_LABELS[operation] ?? (PROMPT_DEFINITIONS as any)[operation]?.label ?? operation;
  const variables = operation.startsWith('continuous:')
    ? CONTINUOUS_VARIABLES
    : ((PROMPT_DEFINITIONS as any)[operation]?.variables.map((v: string[]) => v[0]) ?? []);
  return (
    <Modal title={`编辑模板 · ${label}`} wide onClose={close}>
      <p className="inline-notice">仅对当前视频有效</p>
      {config ? (
        <>
          <p className="muted">
            编辑指导 AI
            的模板提示词。保存后用于本视频后续编写；不会覆盖已生成的具体提示词。来源模板：
            {sourceName}
          </p>
          <TemplateFields
            value={pair}
            onChange={(p) => {
              setPair(p);
              setPreview('');
            }}
            variables={variables}
          />
          {operation.startsWith('continuous:') && (
            <details>
              <summary>模型规范（当前视频副本）</summary>
              <Field label="模型规范">
                <NativeSelect
                  value={profileId}
                  onChange={(e) => {
                    if (
                      JSON.stringify(profile) !== JSON.stringify(originalProfile) &&
                      profileId &&
                      !confirm('先放弃当前模型规范的未保存修改？')
                    )
                      return;
                    const id = e.target.value;
                    setProfileId(id);
                    setProfile(config.bundle.profiles.find((p) => p.id === id));
                  }}
                >
                  <option value="">选择规范以查看或编辑</option>
                  {config.bundle.profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              {profile && (
                <>
                  <p className="muted">
                    此修改影响当前视频中引用该规范的操作：
                    {profile.outputType === 'image'
                      ? '起始画面'
                      : Object.keys(config.bundle.operations)
                          .filter(
                            (k) =>
                              k.startsWith('h3:') ||
                              k === 'continuous:first' ||
                              k === 'continuous:continue',
                          )
                          .map((k) => CONTINUOUS_LABELS[k as PromptOperation] ?? k)
                          .join('、')}
                    。其他视频保持各自副本。
                  </p>
                  {Object.entries(profile.guides).map(([mode, text]) => (
                    <Field key={mode} label={`${mode} 写作规范`}>
                      <Textarea
                        className="code-input"
                        rows={5}
                        value={text}
                        onChange={(e) =>
                          setProfile({
                            ...profile,
                            guides: { ...profile.guides, [mode]: e.target.value },
                          })
                        }
                      />
                    </Field>
                  ))}
                </>
              )}
            </details>
          )}
          <div className="row">
            <Button
              onClick={() =>
                perform(async () => {
                  const source = await unwrap(
                    window.studio.promptPresets.get({ versionId: config.sourcePresetVersionId }),
                  );
                  setPair(source.bundle.operations[operation] ?? pair);
                })
              }
            >
              恢复所选模板的本环节内容
            </Button>
            <Button
              onClick={() =>
                perform(async () => {
                  const r = await unwrap(
                    window.studio.videoPrompts.preview({
                      videoId,
                      operation,
                      segmentId,
                      workflowId,
                      generationMode,
                      templateOverride: pair,
                      profileOverride: profile,
                      example: !operation.startsWith('continuous:'),
                    }),
                  );
                  setPreview(JSON.stringify(r.messages, null, 2));
                })
              }
            >
              预览请求
            </Button>
          </div>
          {preview && (
            <Field
              label={
                operation.startsWith('continuous:')
                  ? '展开后的完整请求（当前视频）'
                  : '展开后的完整请求（示例内容，使用当前视频风格）'
              }
            >
              <Textarea className="code-input" rows={9} readOnly value={preview} />
            </Field>
          )}
          <div className="modal-actions">
            <Button onClick={close}>取消</Button>
            <Button
              primary
              onClick={() =>
                perform(async () => {
                  await unwrap(
                    window.studio.videoPrompts.save({
                      videoId,
                      operation,
                      ...pair,
                      expectedRevision: config.revision,
                      profile:
                        JSON.stringify(profile) !== JSON.stringify(originalProfile)
                          ? profile
                          : undefined,
                    }),
                  );
                  onDirtyChange?.(false);
                  onSaved?.();
                  onClose();
                })
              }
            >
              保存到当前视频
            </Button>
          </div>
        </>
      ) : (
        <p>正在读取模板…</p>
      )}
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
    </Modal>
  );
}
