import React from 'react';
import { Field } from '../../renderer/ui';
import type { PromptPairTemplate } from './catalog';
import { TemplateTextEditor } from './TemplateTextEditor';
import { buildTemplateEditorContext } from './placeholder-catalog';
import type { TemplateEditorContext, TemplatePreviewProvider } from './editor-types';
export function TemplateFields({
  value,
  onChange,
  variables,
  editorContext,
  previewProvider,
  readOnly = false,
}: {
  value: PromptPairTemplate;
  onChange: (pair: PromptPairTemplate) => void;
  variables: readonly string[];
  editorContext?: TemplateEditorContext;
  previewProvider?: TemplatePreviewProvider;
  readOnly?: boolean;
}) {
  const context =
    editorContext ?? buildTemplateEditorContext('模板', { allowedVariables: variables });
  return (
    <>
      <Field label="系统提示词">
        <TemplateTextEditor
          aria-label="系统提示词模板"
          className="code-input"
          rows={7}
          readOnly={readOnly}
          value={value.systemPrompt}
          onChange={(e) => onChange({ ...value, systemPrompt: e.target.value })}
          editorContext={context}
          previewProvider={previewProvider}
        />
      </Field>
      <Field label="任务提示词">
        <TemplateTextEditor
          aria-label="任务提示词模板"
          className="code-input"
          rows={7}
          readOnly={readOnly}
          value={value.taskPrompt}
          onChange={(e) => onChange({ ...value, taskPrompt: e.target.value })}
          editorContext={context}
          previewProvider={previewProvider}
        />
      </Field>
    </>
  );
}
