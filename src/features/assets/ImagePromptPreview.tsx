import { uiText } from '../../renderer/i18n/text';
import React, { useState } from 'react';
import { Button, Modal } from '../../renderer/ui';
import './image-prompt-preview.css';

export function ImagePromptPreview({
  prompt,
  label = uiText('预览最终提示词'),
  title = uiText('最终图片提示词'),
  disabled = false,
}: {
  prompt: string;
  label?: string;
  title?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button small disabled={disabled || !prompt.trim()} onClick={() => setOpen(true)}>
        {uiText(label)}
      </Button>
      {open && (
        <Modal title={title} wide onClose={() => setOpen(false)}>
          <pre className="asset-final-prompt" aria-label={title}>
            {prompt}
          </pre>
        </Modal>
      )}
    </>
  );
}
