import React, { useState } from 'react';
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs';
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
  const [activeField, setActiveField] = useState('system');
  const context =
    editorContext ?? buildTemplateEditorContext('模板', { allowedVariables: variables });
  return (
    <Tabs className="template-fields" value={activeField} onValueChange={setActiveField}>
      <TabsList aria-label="提示词内容">
        <TabsTrigger value="system">系统提示词</TabsTrigger>
        <TabsTrigger value="task">任务提示词</TabsTrigger>
      </TabsList>
      <div className="template-fields-panel" hidden={activeField !== 'system'}>
        <TemplateTextEditor
          aria-label="系统提示词模板"
          className="code-input"
          rows={18}
          spellCheck={false}
          readOnly={readOnly}
          value={value.systemPrompt}
          onChange={(e) => onChange({ ...value, systemPrompt: e.target.value })}
          editorContext={context}
          previewProvider={previewProvider}
        />
      </div>
      <div className="template-fields-panel" hidden={activeField !== 'task'}>
        <TemplateTextEditor
          aria-label="任务提示词模板"
          className="code-input"
          rows={18}
          spellCheck={false}
          readOnly={readOnly}
          value={value.taskPrompt}
          onChange={(e) => onChange({ ...value, taskPrompt: e.target.value })}
          editorContext={context}
          previewProvider={previewProvider}
        />
      </div>
    </Tabs>
  );
}
