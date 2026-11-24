import { uiText } from '../../renderer/i18n/text';
import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import { Textarea } from '../../components/ui/textarea';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Button, Modal, unwrap, Field } from '../../renderer/ui';
import { TemplateFields } from './TemplateFields';
import { isImagePromptOperation } from '../../shared/asset-template';
import { OutputRequirementsHelp } from './OutputRequirementsHelp';
import { outputRequirements, requiresStructuredOutput } from './output-requirements';
import type { PromptPairTemplate } from './catalog';
import { getOperation, operationVariableKeys } from './operations';
import type { PromptOperation } from './preset-types';
import type { TemplateState } from './overrides';
import type { Mode } from '../../shared/domain';
import { buildTemplateEditorContext, previewMessages, previewValue } from './placeholder-catalog';
import { renderTemplateTexts } from './template-runtime';
import type { PromptValues, TemplateEditorPreview } from './editor-types';
import { NoticeToast } from '../../renderer/NoticeToast';
import { toast } from 'sonner';
type VideoTemplateState = TemplateState & { schemeId: string; schemeName: string };

/**
 * 在视频中编辑当前环节使用的模板。模板只有“内置默认 + 自定义”（ADR-0003）：
 * 保存即覆盖同一创作方案下所有视频使用的模板，重置即删除自定义。
 */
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
  const [state, setState] = useState<VideoTemplateState>();
  const [pair, setPair] = useState<PromptPairTemplate>({ systemPrompt: '', taskPrompt: '' });
  const [error, setError] = useState('');
  const [preview, setPreview] = useState('');
  const [currentValues, setCurrentValues] = useState<PromptValues>();
  const [unavailableReason, setUnavailableReason] = useState(uiText('正在读取当前任务上下文…'));
  const previewGeneration = useRef(0);
  const dirty = !!state && JSON.stringify(state.current) !== JSON.stringify(pair);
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
    setUnavailableReason(uiText('正在读取当前任务上下文…'));
    setPreview('');
    previewGeneration.current += 1;
    void unwrap(window.studio.videoPrompts.context(requestInput))
      .then((result) => {
        if (!live) return;
        setCurrentValues(result.currentValues);
        setUnavailableReason(uiText('当前操作缺少必要输入，暂时无法提供此变量。'));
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
    void unwrap(window.studio.videoPrompts.get({ videoId, operation }))
      .then((loaded) => {
        if (!live) return;
        setState(loaded);
        setPair(loaded.current);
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
    if (!dirty || (await confirmAction(uiText('模板有未保存修改，放弃并关闭？')))) onClose();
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
    <Modal title={uiText('编辑模板 · {0}', uiText(label))} wide onClose={close}>
      {state ? (
        <>
          <p className="muted">
            {uiText(
              '修改会用于所有使用「{0}」方案的视频；已生成的内容不受影响。{1}',
              state.schemeName,
              state.customized
                ? uiText('当前为自定义内容，重置可恢复默认。')
                : uiText('当前为默认内容。'),
            )}
          </p>
          {state.builtinChanged && (
            <p className="context-hint">
              {uiText('内置提示词在你修改之后有更新，可重置为最新的默认内容（会丢弃你的修改）。')}
            </p>
          )}
          {requiresStructuredOutput(operation) && (
            <OutputRequirementsHelp requirements={outputRequirements(operation)} />
          )}
          <TemplateFields
            single={isImagePromptOperation(operation)}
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
            {state.customized && (
              <Button
                onClick={() =>
                  perform(async () => {
                    if (
                      !(await confirmAction(uiText('重置将删除你的修改，恢复为默认提示词。继续？')))
                    )
                      return;
                    const reset = await unwrap(
                      window.studio.videoPrompts.reset({
                        videoId,
                        operation,
                        expectedRevision: state.revision,
                      }),
                    );
                    setState({ ...state, ...reset });
                    setPair(reset.current);
                    onSaved?.();
                  })
                }
              >
                {uiText('重置')}
              </Button>
            )}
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
              {uiText('预览请求')}
            </Button>
          </div>
          {preview && (
            <Field label={uiText('展开后的完整请求（当前视频）')}>
              <Textarea className="code-input" rows={9} readOnly value={preview} />
            </Field>
          )}
          <div className="modal-actions">
            <Button onClick={close}>{uiText('取消')}</Button>
            <Button
              primary
              onClick={() =>
                perform(async () => {
                  const saved = await unwrap(
                    window.studio.videoPrompts.save({
                      videoId,
                      operation,
                      ...pair,
                      expectedRevision: state.revision,
                    }),
                  );
                  if (saved.outputRequirementsInserted)
                    toast.success(uiText('已保存，并在任务提示词末尾自动插入输出格式占位符。'));
                  onDirtyChange?.(false);
                  onSaved?.();
                  onClose();
                })
              }
            >
              {uiText('保存')}
            </Button>
          </div>
        </>
      ) : (
        <p>{uiText('正在读取模板…')}</p>
      )}
      <NoticeToast message={error} />
    </Modal>
  );
}
