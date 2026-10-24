import React, { useState } from 'react';
import { Button, Modal } from '../../renderer/ui';
import './image-prompt-preview.css';

export function ImagePromptPreview({
  prompt,
  label = '预览最终提示词',
  title = '最终图片提示词',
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
        {label}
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
