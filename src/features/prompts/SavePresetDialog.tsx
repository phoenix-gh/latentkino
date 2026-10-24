import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import React, { useState } from 'react';
import { Modal, Field, Button, unwrap } from '../../renderer/ui';
export function SavePresetDialog({
  videoId,
  onClose,
  onSaved,
}: {
  videoId: string;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [name, setName] = useState(''),
    [description, setDescription] = useState(''),
    [error, setError] = useState('');
  return (
    <Modal title="另存为提示词模板" onClose={onClose}>
      <p className="muted">
        保存当前视频各环节的完整模板规则及模型规范，供下次制作选择。自动填入的视频内容、素材和切点不会保存到模板。
      </p>
      <Field label="模板名称">
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="说明（可选）">
        <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      {error && <p className="inline-error">{error}</p>}
      <div className="modal-actions">
        <Button onClick={onClose}>取消</Button>
        <Button
          primary
          disabled={!name.trim()}
          onClick={async () => {
            try {
              const c = await unwrap(window.studio.videoPrompts.get({ videoId }));
              await unwrap(
                window.studio.promptPresets.saveAs({
                  videoId,
                  name,
                  description,
                  expectedRevision: c.revision,
                }),
              );
              onSaved?.();
              onClose();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          保存新模板
        </Button>
      </div>
    </Modal>
  );
}
