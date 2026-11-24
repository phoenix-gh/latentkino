import { uiText } from '../../renderer/i18n/text';
import { confirmAction } from '../../renderer/dialogs';
import React, { useEffect, useState } from 'react';
import type { StylePreset } from '../../shared/visual-style';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Button, Field, Modal, unwrap } from '../../renderer/ui';

export function StylePresetEditor({
  preset,
  initial,
  onSaved,
  onClose,
  onDirtyChange,
}: {
  preset?: StylePreset;
  initial?: { name: string; prompt: string };
  onSaved: (preset: StylePreset) => Promise<void> | void;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const base = preset ?? initial ?? { name: '', prompt: '' };
  const [name, setName] = useState(base.name),
    [prompt, setPrompt] = useState(base.prompt),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const dirty = name !== base.name || prompt !== base.prompt;
  useEffect(() => {
    onDirtyChange?.(dirty || busy);
    return () => onDirtyChange?.(false);
  }, [dirty, busy, onDirtyChange]);
  const close = async () => {
    if (!busy && (!dirty || (await confirmAction(uiText('风格有未保存修改，放弃并关闭？')))))
      onClose();
  };
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const saved = await unwrap(
        window.studio.styles.save({
          id: preset?.id,
          expectedRevision: preset?.revision,
          name,
          prompt,
        }),
      );
      await onSaved(saved);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={preset ? uiText('编辑风格预设') : uiText('新增风格预设')} onClose={close}>
      <p className="muted">
        {uiText('描述画面的材质、色彩、光线和表现方式，供不同视频重复使用。')}
      </p>
      <Field label={uiText('风格名称')}>
        <Input
          autoFocus
          maxLength={100}
          value={name}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          placeholder={uiText('例如：温暖毛毡动画')}
        />
      </Field>
      <Field label={uiText('风格描述')}>
        <Textarea
          rows={8}
          maxLength={12000}
          value={prompt}
          disabled={busy}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={uiText(
            '例如：手工羊毛毡质感，清晰可见的纤维，圆润造型，暖色柔光，低饱和配色。',
          )}
        />
      </Field>
      <p className="muted">{uiText('修改预设不会改变视频中已应用的风格。')}</p>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <Button disabled={busy} onClick={close}>
          {uiText('取消')}
        </Button>
        <Button
          primary
          disabled={busy || !name.trim() || !prompt.trim() || (!!preset && !dirty)}
          onClick={save}
        >
          {uiText('保存风格预设')}
        </Button>
      </div>
    </Modal>
  );
}
