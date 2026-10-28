import { confirmAction } from '../../renderer/dialogs';
import React, { useState } from 'react';
import { PromptFragmentLibrary } from './PromptFragmentLibrary';
import { PromptTemplateBrowser } from './PromptTemplateBrowser';
import { Button, type ViewProps } from '../../renderer/ui';

/** 设置中的提示词：模板（内置默认 + 自定义，见 ADR-0003）与可插入的提示词片段。 */
export function PromptSettings({
  onDirtyChange,
}: ViewProps & { onDirtyChange: (dirty: boolean) => void }) {
  const [tab, setTab] = useState<'templates' | 'fragments'>('templates');
  const [dirty, setDirty] = useState(false);

  async function change(next: typeof tab) {
    if (dirty && !(await confirmAction('有未保存的修改，放弃并切换？'))) return;
    setTab(next);
    setDirty(false);
    onDirtyChange(false);
  }

  function reportDirty(value: boolean) {
    setDirty(value);
    onDirtyChange(value);
  }

  return (
    <>
      <div className="row prompt-settings-nav">
        {(
          [
            ['templates', '提示词模板'],
            ['fragments', '提示词片段'],
          ] as const
        ).map(([key, label]) => (
          <Button key={key} primary={tab === key} onClick={() => void change(key)}>
            {label}
          </Button>
        ))}
      </div>
      {tab === 'templates' ? (
        <PromptTemplateBrowser onDirtyChange={reportDirty} />
      ) : (
        <PromptFragmentLibrary onDirtyChange={reportDirty} />
      )}
    </>
  );
}
