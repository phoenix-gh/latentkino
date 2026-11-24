import { uiText } from '../../renderer/i18n/text';
import React, { useEffect, useState } from 'react';
import { Info } from 'lucide-react';
import type { StylePreset, VideoVisualStyle } from '../../shared/visual-style';
import { NativeSelect } from '../../components/ui/native-select';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Button, Field, unwrap } from '../../renderer/ui';
import { StylePresetEditor } from './StylePresetEditor';
import './video-style-fields.css';

const STYLE_USAGE_HELP =
  '风格用于后续脚本、素材、分镜和视频提示词生成。已有提示词保持原样，需要重新生成才会应用新风格。';

type PresetEditorState = {
  initial?: { name: string; prompt: string };
};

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
  const [availablePresets, setAvailablePresets] = useState(presets);
  const [presetEditor, setPresetEditor] = useState<PresetEditorState>();
  const [error, setError] = useState('');

  const editingPreset = Boolean(presetEditor);
  // 应用预设仍保存独立副本；内容相同时直接显示预设，微调后归入自定义，避免重复选项。
  const matchingPreset =
    value.mode === 'custom'
      ? availablePresets.find(
          (preset) =>
            preset.id === value.presetId &&
            preset.name === value.name &&
            preset.prompt === value.prompt,
        )
      : undefined;
  const selectedStyle =
    value.mode === 'custom'
      ? matchingPreset
        ? `preset:${matchingPreset.id}`
        : 'custom'
      : value.mode;
  const inheritedStyleSummary = projectStyle.trim()
    ? uiText('已沿用项目风格。')
    : uiText('项目尚未设置风格。');
  const styleHelp = [
    STYLE_USAGE_HELP,
    value.mode === 'custom' ? uiText('这里的微调仅用于当前视频，不会改动全局预设。') : '',
    value.mode === 'inherit' && projectStyle.trim()
      ? uiText('当前项目风格：{0}', projectStyle)
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  useEffect(() => {
    let live = true;
    unwrap(window.studio.styles.list())
      .then((items) => {
        if (live) setAvailablePresets(items);
      })
      .catch((loadError) => {
        if (live) setError(String(loadError));
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    // 子编辑器打开时锁定父设置窗口，避免分区切换或关闭丢失预设草稿。
    onEditingChange(editingPreset);
    return () => onEditingChange(false);
  }, [editingPreset, onEditingChange]);

  function applyPreset(preset: StylePreset) {
    // 视频保存预设内容的快照，后续微调不会反向修改全局预设。
    onChange({
      mode: 'custom',
      name: preset.name,
      prompt: preset.prompt,
      presetId: preset.id,
      presetRevision: preset.revision,
    });
  }

  function changeSelectedStyle(event: React.ChangeEvent<HTMLSelectElement>) {
    const selectedKey = event.target.value;
    if (selectedKey === 'inherit' || selectedKey === 'none') {
      onChange({ mode: selectedKey });
      return;
    }
    if (selectedKey === 'custom') {
      onChange({ mode: 'custom', name: uiText('自定义风格'), prompt: projectStyle });
      return;
    }
    const selectedPreset = availablePresets.find((preset) => `preset:${preset.id}` === selectedKey);
    if (selectedPreset) applyPreset(selectedPreset);
  }

  function changeStyleName(event: React.ChangeEvent<HTMLInputElement>) {
    if (value.mode === 'custom') onChange({ ...value, name: event.target.value });
  }

  function changeStylePrompt(event: React.ChangeEvent<HTMLTextAreaElement>) {
    if (value.mode === 'custom') onChange({ ...value, prompt: event.target.value });
  }

  function createPreset() {
    setPresetEditor({});
  }

  function saveCurrentStyleAsPreset() {
    if (value.mode !== 'custom') return;
    setPresetEditor({ initial: { name: value.name, prompt: value.prompt } });
  }

  function closePresetEditor() {
    setPresetEditor(undefined);
  }

  async function handlePresetSaved(preset: StylePreset) {
    setAvailablePresets((previous) => [...previous, preset]);
    applyPreset(preset);
    setPresetEditor(undefined);
    await onPresetsChanged();
  }

  return (
    <section className="video-style-fields" aria-label={uiText('当前视频风格')}>
      <div className="video-style-fields-selection">
        <Field label={uiText('视觉风格')}>
          <NativeSelect
            aria-label={uiText('选择风格')}
            value={selectedStyle}
            disabled={disabled}
            onChange={changeSelectedStyle}
          >
            <option value="inherit">{uiText('沿用项目风格')}</option>
            <option value="none">{uiText('不指定风格')}</option>
            {availablePresets.map((preset) => (
              <option key={preset.id} value={`preset:${preset.id}`}>
                {preset.name}
              </option>
            ))}
            <option value="custom">{uiText('自定义当前视频风格…')}</option>
          </NativeSelect>
        </Field>
        <span
          className="video-style-fields-help"
          role="img"
          tabIndex={0}
          title={styleHelp}
          aria-label={styleHelp}
        >
          <Info size={14} aria-hidden="true" />
        </span>
      </div>
      {value.mode === 'custom' ? (
        <div className="video-style-fields-custom">
          <Field label={uiText('当前视频风格名称')}>
            <Input
              disabled={disabled}
              maxLength={100}
              value={value.name}
              onChange={changeStyleName}
            />
          </Field>
          <Field label={uiText('当前视频风格描述')}>
            <Textarea
              disabled={disabled}
              rows={4}
              maxLength={12000}
              value={value.prompt}
              onChange={changeStylePrompt}
              placeholder={uiText('描述光线、色彩、材质和镜头气质…')}
            />
          </Field>
        </div>
      ) : (
        <p className="video-style-fields-note">
          {value.mode === 'inherit' ? inheritedStyleSummary : uiText('生成时不附加风格描述。')}
        </p>
      )}
      <div className="video-style-fields-actions">
        <Button small className="text-button" disabled={disabled} onClick={createPreset}>
          {uiText('新增风格')}
        </Button>
        {value.mode === 'custom' && (
          <Button
            small
            className="text-button"
            disabled={disabled || !value.name.trim() || !value.prompt.trim()}
            onClick={saveCurrentStyleAsPreset}
          >
            {uiText('另存为风格预设')}
          </Button>
        )}
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {presetEditor && (
        <StylePresetEditor
          {...presetEditor}
          onClose={closePresetEditor}
          onSaved={handlePresetSaved}
        />
      )}
    </section>
  );
}
