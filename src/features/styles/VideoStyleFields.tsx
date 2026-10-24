import React, { useEffect, useState } from 'react';
import type { StylePreset, VideoVisualStyle } from '../../shared/visual-style';
import { NativeSelect } from '../../components/ui/native-select';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Button, Field, unwrap } from '../../renderer/ui';
import { StylePresetEditor } from './StylePresetEditor';

export function VideoStyleFields({
  value,
  onChange,
  projectStyle,
  presets,
  disabled,
  onEditingChange,
  onPresetsChanged,
}: {
  value: VideoVisualStyle;
  onChange: (value: VideoVisualStyle) => void;
  projectStyle: string;
  presets: StylePreset[];
  disabled: boolean;
  onEditingChange: (editing: boolean) => void;
  onPresetsChanged: () => Promise<void>;
}) {
  const [list, setList] = useState(presets),
    [editor, setEditor] = useState<{ initial?: { name: string; prompt: string } }>(),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    unwrap(window.studio.styles.list())
      .then((items) => {
        if (live) setList(items);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    onEditingChange(!!editor);
    return () => onEditingChange(false);
  }, [!!editor, onEditingChange]);
  const apply = (p: StylePreset) =>
    onChange({
      mode: 'custom',
      name: p.name,
      prompt: p.prompt,
      presetId: p.id,
      presetRevision: p.revision,
    });
  return (
    <section aria-label="当前视频风格" style={{ margin: '20px 0' }}>
      <h3>视觉风格</h3>
      <Field label="选择风格">
        <NativeSelect
          value={value.mode === 'custom' ? 'current' : value.mode}
          disabled={disabled}
          onChange={(e) => {
            const key = e.target.value;
            if (key === 'inherit' || key === 'none') onChange({ mode: key });
            else if (key === 'custom')
              onChange({ mode: 'custom', name: '自定义风格', prompt: projectStyle });
            else {
              const preset = list.find((p) => `preset:${p.id}` === key);
              if (preset) apply(preset);
            }
          }}
        >
          <option value="inherit">沿用项目风格</option>
          <option value="none">不指定风格</option>
          {value.mode === 'custom' && (
            <option value="current">当前视频：{value.name || '自定义风格'}</option>
          )}
          {list.map((p) => (
            <option key={p.id} value={`preset:${p.id}`}>
              {p.name}
            </option>
          ))}
          <option value="custom">自定义当前视频风格…</option>
        </NativeSelect>
      </Field>
      {value.mode === 'custom' ? (
        <>
          <Field label="当前视频风格名称">
            <Input
              disabled={disabled}
              maxLength={100}
              value={value.name}
              onChange={(e) => onChange({ ...value, name: e.target.value })}
            />
          </Field>
          <Field label="当前视频风格描述">
            <Textarea
              disabled={disabled}
              rows={5}
              maxLength={12000}
              value={value.prompt}
              onChange={(e) => onChange({ ...value, prompt: e.target.value })}
            />
          </Field>
          <p className="muted">这里的微调仅用于当前视频，不会改动全局预设。</p>
        </>
      ) : (
        <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>
          {value.mode === 'inherit'
            ? projectStyle || '项目尚未设置风格，将不附加风格描述。'
            : '生成提示词时不附加风格描述。'}
        </p>
      )}
      <div className="row">
        <Button disabled={disabled} onClick={() => setEditor({})}>
          新增风格
        </Button>
        {value.mode === 'custom' && (
          <Button
            disabled={disabled || !value.name.trim() || !value.prompt.trim()}
            onClick={() => setEditor({ initial: { name: value.name, prompt: value.prompt } })}
          >
            另存为风格预设
          </Button>
        )}
      </div>
      <p className="muted">
        保存后用于后续脚本、素材、分镜和视频提示词生成。已有提示词保持原样，需要重新生成才能应用新风格。
      </p>
      {error && <p className="inline-error">{error}</p>}
      {editor && (
        <StylePresetEditor
          {...editor}
          onClose={() => setEditor(undefined)}
          onSaved={async (p) => {
            setList((previous) => [...previous, p]);
            apply(p);
            setEditor(undefined);
            await onPresetsChanged();
          }}
        />
      )}
    </section>
  );
}
