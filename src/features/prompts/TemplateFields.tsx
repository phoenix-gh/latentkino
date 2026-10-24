import { Textarea } from '../../components/ui/textarea';
import React from 'react';
import { Field, Button } from '../../renderer/ui';
import type { PromptPairTemplate } from './catalog';
export function TemplateFields({
  value,
  onChange,
  variables,
}: {
  value: PromptPairTemplate;
  onChange: (pair: PromptPairTemplate) => void;
  variables: readonly string[];
}) {
  return (
    <>
      <Field label="系统提示词">
        <Textarea
          aria-label="系统提示词模板"
          className="code-input"
          rows={7}
          value={value.systemPrompt}
          onChange={(e) => onChange({ ...value, systemPrompt: e.target.value })}
        />
      </Field>
      <Field label="任务提示词">
        <Textarea
          aria-label="任务提示词模板"
          className="code-input"
          rows={7}
          value={value.taskPrompt}
          onChange={(e) => onChange({ ...value, taskPrompt: e.target.value })}
        />
      </Field>
      <details>
        <summary>可用占位符</summary>
        <div className="template-placeholders">
          {variables.map((name) => (
            <Button
              small
              key={name}
              onClick={() => onChange({ ...value, taskPrompt: value.taskPrompt + `{{${name}}}` })}
            >{`{{${name}}}`}</Button>
          ))}
        </div>
      </details>
    </>
  );
}
