import { uiText } from '../../renderer/i18n/text';
import React, { useState } from 'react';
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs';
import type { PromptPairTemplate } from './catalog';
import { TemplateTextEditor } from './TemplateTextEditor';
import { buildTemplateEditorContext } from './placeholder-catalog';
import type { TemplateEditorContext, TemplatePreviewProvider } from './editor-types';

/**
 * 模板正文编辑区。文字模型环节分“系统提示词 / 任务提示词”两节；
 * 图片提示词（single）整段直接发给图片模型，只有一个正文框，内部仍存为一对、第二节为空。
 */
export function TemplateFields({
  value,
  onChange,
  variables,
  editorContext,
  previewProvider,
  readOnly = false,
  single = false,
}: {
  value: PromptPairTemplate;
  onChange: (pair: PromptPairTemplate) => void;
  variables: readonly string[];
  editorContext?: TemplateEditorContext;
  previewProvider?: TemplatePreviewProvider;
  readOnly?: boolean;
  single?: boolean;
}) {
  const [activeField, setActiveField] = useState('system');
  const context =
    editorContext ?? buildTemplateEditorContext(uiText('模板'), { allowedVariables: variables });
  if (single) {
    // 旧的修改可能仍分两节，按实际发送时的拼接方式合成一段显示，保存后只剩一段。
    const text = [value.systemPrompt, value.taskPrompt].filter(Boolean).join('\n\n');
    return (
      <div className="template-fields">
        <div className="template-fields-panel">
          <TemplateTextEditor
            aria-label={uiText('图片提示词模板')}
            className="code-input"
            rows={18}
            spellCheck={false}
            readOnly={readOnly}
            value={text}
            onChange={(e) => onChange({ systemPrompt: e.target.value, taskPrompt: '' })}
            editorContext={context}
            previewProvider={previewProvider}
          />
        </div>
      </div>
    );
  }
  return (
    <Tabs className="template-fields" value={activeField} onValueChange={setActiveField}>
      <TabsList aria-label={uiText('提示词内容')}>
        <TabsTrigger value="system">{uiText('系统提示词')}</TabsTrigger>
        <TabsTrigger value="task">{uiText('任务提示词')}</TabsTrigger>
      </TabsList>
      <div className="template-fields-panel" hidden={activeField !== 'system'}>
        <TemplateTextEditor
          aria-label={uiText('系统提示词模板')}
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
          aria-label={uiText('任务提示词模板')}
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
