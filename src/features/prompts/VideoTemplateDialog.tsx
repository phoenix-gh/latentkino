import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import { Textarea } from '../../components/ui/textarea';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Button, Modal, unwrap, Field } from '../../renderer/ui';
import { TemplateFields } from './TemplateFields';
import { OutputRequirementsHelp } from './OutputRequirementsHelp';
import { outputRequirements } from './output-requirements';
import type { PromptPairTemplate } from './catalog';
import { getOperation, operationVariableKeys } from './operations';
import type { VideoPromptConfig, PromptOperation } from './preset-types';
import type { Mode } from '../../shared/domain';
import { buildTemplateEditorContext, previewMessages, previewValue } from './placeholder-catalog';
import { renderTemplateTexts } from './template-runtime';
import type { PromptValues, TemplateEditorPreview } from './editor-types';
import { NoticeToast } from '../../renderer/NoticeToast';
export function VideoTemplateDialog({
  videoId,
  operation,
  segmentId,
  assetId,
  shotId,
  workflowId,
  generationMode,
  onClose,
  onSaved,
  onDirtyChange,
}: {
  videoId: string;
  operation: PromptOperation;
  segmentId?: string;
  assetId?: string;
  shotId?: string;
  workflowId?: string;
  generationMode?: Mode;
  onClose: () => void;
  onSaved?: () => void;
  onDirtyChange?: (value: boolean) => void;
}) {
  const [sourceName, setSourceName] = useState('所选模板');
  const [config, setConfig] = useState<VideoPromptConfig>();
  const [pair, setPair] = useState<PromptPairTemplate>({ systemPrompt: '', taskPrompt: '' });
  const [error, setError] = useState('');
  const [preview, setPreview] = useState('');
  const [currentValues, setCurrentValues] = useState<PromptValues>();
  const [unavailableReason, setUnavailableReason] = useState('正在读取当前任务上下文…');
  const previewGeneration = useRef(0);
  const original = config?.bundle.operations[operation];
  const dirty = !!config && JSON.stringify(original) !== JSON.stringify(pair);
  const editorContext = useMemo(
    () =>
      buildTemplateEditorContext(operation, { generationMode, currentValues, unavailableReason }),
    [operation, generationMode, currentValues, unavailableReason],
  );
  const requestInput = useMemo(
    () => ({
      videoId,
      operation,
      segmentId,
      assetId,
      shotId,
      workflowId,
      generationMode,
      templateOverride: pair,
    }),
    [videoId, operation, segmentId, assetId, shotId, workflowId, generationMode, pair],
  );

  const providePreview = useCallback(
    async ({
      mode,
    }: {
      mode: 'example' | 'current';
      template: string;
    }): Promise<TemplateEditorPreview> => {
      if (mode === 'example') {
        const values = { ...editorContext.exampleValues };
        const [system, task] = renderTemplateTexts([pair.systemPrompt, pair.taskPrompt], values, {
          allowedVariables: editorContext.allowedVariables,
        });
        return { system, task };
      }
      const result = await unwrap(
        window.studio.videoPrompts.preview({ ...requestInput, example: false }),
      );
      return previewMessages(result.messages);
    },
    [editorContext, pair, requestInput],
  );

  useEffect(() => {
    let live = true;
    setCurrentValues(undefined);
    setUnavailableReason('正在读取当前任务上下文…');
    setPreview('');
    previewGeneration.current += 1;
    void unwrap(window.studio.videoPrompts.context(requestInput))
      .then((result) => {
        if (!live) return;
        setCurrentValues(result.currentValues);
        setUnavailableReason('当前操作缺少必要输入，暂时无法提供此变量。');
      })
      .catch((failure: Error) => {
        if (live) setUnavailableReason(failure.message);
      });
    return () => {
      live = false;
    };
  }, [requestInput]);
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
    const unregisterUnsavedChanges = registerUnsavedChanges(() => dirty);
    return () => {
      onDirtyChange?.(false);
      unregisterUnsavedChanges();
    };
  }, [dirty]);
  const close = async () => {
    if (!dirty || (await confirmAction('模板有未保存修改，放弃并关闭？'))) onClose();
  };
  const perform = async (fn: () => Promise<void>) => {
    try {
      setError('');
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const label = getOperation(operation)?.label ?? operation;
  const variables = operationVariableKeys(operation);
  return (
    <Modal title={`编辑模板 · ${label}`} wide onClose={close}>
      <p className="context-hint">仅对当前视频有效</p>
      {config ? (
        <>
          <p className="muted">
            编辑指导 AI
            的模板提示词。保存后用于本视频后续编写；不会覆盖已生成的具体提示词。来源模板：
            {sourceName}
          </p>
          <OutputRequirementsHelp requirements={outputRequirements(operation)} />
          <TemplateFields
            value={pair}
            onChange={(p) => {
              setPair(p);
              setPreview('');
            }}
            variables={variables}
            editorContext={editorContext}
            previewProvider={providePreview}
          />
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
                  const generation = ++previewGeneration.current;
                  const result = await unwrap(
                    window.studio.videoPrompts.preview({
                      ...requestInput,
                      example: false,
                    }),
                  );
                  if (previewGeneration.current === generation)
                    setPreview(previewValue(JSON.stringify(result.messages, null, 2)));
                })
              }
            >
              预览请求
            </Button>
          </div>
          {preview && (
            <Field label="展开后的完整请求（当前视频）">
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
      <NoticeToast message={error} />
    </Modal>
  );
}
