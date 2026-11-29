/**
 * 「AI 设计封面」弹窗：
 * - 点击主界面「AI 设计」时弹出，避免左侧栏堆砌预设下拉框与额外要求输入框；
 * - 左侧可滚动列出内置预设与自定义预设（支持扩展到 50 个预设与新增/复制/删除）；
 * - 右侧直接显示当前预设的设计提示词：用户可直接在此修改或补充本集要求后点「开始设计」，
 *   需要复用时也可点「保存预设」保存到当前项目。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { Copy, Plus, RotateCcw, Trash2, WandSparkles } from 'lucide-react';
import {
  COVER_PLATFORMS,
  DEFAULT_COVER_DESIGN_PRESETS,
  isBuiltinCoverPreset,
  randomId,
  type CoverAspectRatio,
  type CoverDesignPreset,
  type CoverPlatformId,
} from '../../shared/cover';
import { confirmAction } from '../../renderer/dialogs';
import { Button, Field, Modal } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';

type CoverAiDesignDialogProps = {
  platform: CoverPlatformId;
  aspectRatio: CoverAspectRatio;
  presets: CoverDesignPreset[];
  activePresetId: string;
  saving: boolean;
  designing: boolean;
  onSavePresets: (
    nextPresets: CoverDesignPreset[],
    message: string,
    selectPresetId?: string,
  ) => Promise<void>;
  onStartDesign: (input: { presetId?: string; presetPrompt: string }) => void;
  onClose: () => void;
};

type PresetForm = {
  id?: string;
  name: string;
  description: string;
  prompt: string;
};

const NEW_KEY = '__new__';
const MAX_DESIGN_PRESETS = 50;

function toForm(preset: CoverDesignPreset): PresetForm {
  return {
    id: preset.id,
    name: preset.name,
    description: preset.description ?? '',
    prompt: preset.prompt,
  };
}

export function CoverAiDesignDialog(props: CoverAiDesignDialogProps) {
  const [selectedKey, setSelectedKey] = useState(
    () => props.activePresetId || props.presets[0]?.id || '',
  );
  const [form, setForm] = useState<PresetForm | undefined>(() => {
    const initial =
      props.presets.find((item) => item.id === props.activePresetId) ?? props.presets[0];
    return initial ? toForm(initial) : undefined;
  });

  const spec = COVER_PLATFORMS[props.platform];
  const builtinPresets = props.presets.filter((item) => isBuiltinCoverPreset(item.id));
  const customPresets = props.presets.filter((item) => !isBuiltinCoverPreset(item.id));
  const selectedPreset = props.presets.find((item) => item.id === selectedKey);
  const isNew = selectedKey === NEW_KEY;
  const isBuiltin = !!selectedPreset && isBuiltinCoverPreset(selectedPreset.id);
  const builtinDefault = selectedPreset
    ? DEFAULT_COVER_DESIGN_PRESETS.find((item) => item.id === selectedPreset.id)
    : undefined;

  const dirty =
    !!form &&
    (isNew
      ? Boolean(form.name.trim() || form.description.trim() || form.prompt.trim())
      : !!selectedPreset &&
        (form.name !== selectedPreset.name ||
          form.description !== (selectedPreset.description ?? '') ||
          form.prompt !== selectedPreset.prompt));

  const differsFromBuiltin =
    !!builtinDefault &&
    !!form &&
    (form.prompt.trim() !== builtinDefault.prompt.trim() ||
      form.description.trim() !== (builtinDefault.description ?? '').trim());

  const busy = props.saving || props.designing;
  const reachedPresetLimit = props.presets.length >= MAX_DESIGN_PRESETS;

  // 仅当当前选中的预设被外部移除时才回退选中项，避免父组件重渲染清空用户正在编辑的提示词。
  useEffect(() => {
    if (selectedKey === NEW_KEY) return;
    const match = props.presets.find((item) => item.id === selectedKey);
    if (match) return;
    const fallback =
      props.presets.find((item) => item.id === props.activePresetId) ?? props.presets[0];
    setSelectedKey(fallback?.id ?? '');
    setForm(fallback ? toForm(fallback) : undefined);
  }, [props.presets, props.activePresetId, selectedKey]);

  async function confirmLeave() {
    return !dirty || (await confirmAction(uiText('预设有未保存修改，放弃修改？')));
  }

  async function selectPresetItem(id: string) {
    if (id === selectedKey || !(await confirmLeave())) return;
    const target = props.presets.find((item) => item.id === id);
    if (!target) return;
    setSelectedKey(id);
    setForm(toForm(target));
  }

  async function startNew(source?: CoverDesignPreset) {
    if (reachedPresetLimit || !(await confirmLeave())) return;
    setSelectedKey(NEW_KEY);
    setForm({
      name: source ? uiText('{0}（副本）', uiText(source.name)) : '',
      description: source?.description ?? '',
      prompt: source?.prompt ?? '',
    });
  }

  async function savePreset() {
    if (!form) return;
    const name = form.name.trim();
    const prompt = form.prompt.trim();
    const description = form.description.trim();
    if (!name || !prompt) return;

    if (isNew) {
      if (reachedPresetLimit) return;
      const nextId = `custom-${randomId().slice(0, 8)}`;
      const created: CoverDesignPreset = {
        id: nextId,
        name,
        ...(description ? { description } : {}),
        prompt,
      };
      const nextPresets = [...props.presets, created];
      await props.onSavePresets(nextPresets, uiText('已新增「{0}」封面预设。', name), nextId);
      setSelectedKey(nextId);
      setForm(toForm(created));
      return;
    }

    if (!selectedPreset) return;
    const updated: CoverDesignPreset = {
      id: selectedPreset.id,
      name: isBuiltin ? selectedPreset.name : name,
      ...(description ? { description } : {}),
      prompt,
    };
    const nextPresets = props.presets.map((item) => (item.id === updated.id ? updated : item));
    await props.onSavePresets(
      nextPresets,
      uiText('已保存「{0}」预设提示词。', uiText(updated.name)),
    );
    setForm(toForm(updated));
  }

  async function resetToBuiltin() {
    if (!builtinDefault) return;
    const nextPresets = props.presets.map((item) =>
      item.id === builtinDefault.id ? { ...builtinDefault } : item,
    );
    await props.onSavePresets(
      nextPresets,
      uiText('已恢复「{0}」默认预设。', uiText(builtinDefault.name)),
    );
    setForm(toForm(builtinDefault));
  }

  async function removeCustom() {
    if (!selectedPreset || isBuiltin) return;
    const confirmed = await confirmAction(uiText('删除自定义预设「{0}」？', selectedPreset.name), {
      title: uiText('删除预设'),
      confirmLabel: uiText('删除'),
    });
    if (!confirmed) return;
    const nextPresets = props.presets.filter((item) => item.id !== selectedPreset.id);
    const fallbackId = nextPresets[0]?.id ?? DEFAULT_COVER_DESIGN_PRESETS[0].id;
    const selectNext = selectedPreset.id === props.activePresetId ? fallbackId : undefined;
    await props.onSavePresets(
      nextPresets,
      uiText('已删除预设「{0}」。', selectedPreset.name),
      selectNext,
    );
    setSelectedKey(fallbackId);
    const fallback = nextPresets.find((item) => item.id === fallbackId);
    setForm(fallback ? toForm(fallback) : undefined);
  }

  /** 使用当前右侧编辑框里的提示词立即开始 AI 设计（不强制要求先保存为预设）。 */
  function startDesign() {
    if (!form) return;
    const prompt = form.prompt.trim();
    if (!prompt) return;
    props.onStartDesign({
      presetId: isNew ? undefined : selectedPreset?.id,
      presetPrompt: prompt,
    });
  }

  async function close() {
    if (await confirmLeave()) props.onClose();
  }

  function renderListItem(preset: CoverDesignPreset) {
    const isCurrent = preset.id === props.activePresetId;
    return (
      <li key={preset.id}>
        <button
          type="button"
          className="cover-preset-manager-item"
          aria-pressed={preset.id === selectedKey}
          title={preset.description}
          onClick={() => void selectPresetItem(preset.id)}
        >
          <span>{isBuiltinCoverPreset(preset.id) ? uiText(preset.name) : preset.name}</span>
          {isCurrent && <em className="cover-preset-manager-tag">{uiText('上次')}</em>}
        </button>
      </li>
    );
  }

  return (
    <Modal
      title={uiText('AI 设计封面 · {0} ({1})', uiText(spec.label), props.aspectRatio)}
      wide
      onClose={() => void close()}
    >
      <div className="cover-preset-manager">
        <nav className="cover-preset-manager-list" aria-label={uiText('预设提示词列表')}>
          <Button
            small
            disabled={busy || reachedPresetLimit}
            title={
              reachedPresetLimit
                ? uiText('最多支持保存 {0} 个预设。', MAX_DESIGN_PRESETS)
                : undefined
            }
            onClick={() => void startNew()}
          >
            <Plus size={15} />
            {uiText('新增预设')}
          </Button>
          <p className="cover-preset-manager-group">{uiText('内置预设')}</p>
          <ul>{builtinPresets.map(renderListItem)}</ul>
          <p className="cover-preset-manager-group">{uiText('自定义预设')}</p>
          {customPresets.length > 0 ? (
            <ul>{customPresets.map(renderListItem)}</ul>
          ) : (
            <p className="cover-muted">{uiText('还没有自定义预设。')}</p>
          )}
        </nav>

        <section className="cover-preset-manager-editor" aria-label={uiText('设计提示词')}>
          {!form ? (
            <p className="cover-muted">{uiText('请在左侧选择一个预设，或新建一个预设。')}</p>
          ) : (
            <>
              <div className="cover-design-dialog-meta">
                <Field label={uiText('预设名称')}>
                  <Input
                    aria-label={uiText('预设名称')}
                    value={isBuiltin ? uiText(form.name) : form.name}
                    readOnly={isBuiltin}
                    maxLength={40}
                    placeholder={uiText('如：国风水墨海报 / 极简科普卡片')}
                    onChange={(event) => setForm({ ...form, name: event.target.value })}
                  />
                </Field>
                {!isBuiltin && (
                  <Field label={uiText('简要说明')}>
                    <Input
                      aria-label={uiText('简要说明')}
                      value={form.description}
                      maxLength={200}
                      placeholder={uiText('可选：适用场景或风格特点')}
                      onChange={(event) => setForm({ ...form, description: event.target.value })}
                    />
                  </Field>
                )}
              </div>

              <Field
                label={uiText('预设设计提示词')}
                hint={uiText(
                  '可直接在下方修改或补充本集要求（如角标、卖点、情绪）；点「开始设计」按当前内容立即设计，如需复用可点「保存预设」。',
                )}
              >
                <Textarea
                  aria-label={uiText('预设设计提示词')}
                  rows={10}
                  maxLength={4000}
                  value={form.prompt}
                  placeholder={uiText(
                    '描述封面构图、主体比例、留白位置、主副标题排版风格、角标样式与色调氛围，也可直接补充本集特别要求…',
                  )}
                  onChange={(event) => setForm({ ...form, prompt: event.target.value })}
                />
              </Field>

              <div className="cover-preset-manager-actions">
                <div className="cover-preset-manager-actions-left">
                  {selectedPreset && !isNew && (
                    <Button
                      small
                      disabled={busy || reachedPresetLimit}
                      title={
                        reachedPresetLimit
                          ? uiText('最多支持保存 {0} 个预设。', MAX_DESIGN_PRESETS)
                          : undefined
                      }
                      onClick={() => void startNew(selectedPreset)}
                    >
                      <Copy size={14} />
                      {uiText('复制为新预设')}
                    </Button>
                  )}
                  {isBuiltin && (
                    <Button
                      small
                      disabled={busy || !differsFromBuiltin}
                      onClick={() => void resetToBuiltin()}
                    >
                      <RotateCcw size={14} />
                      {uiText('恢复默认')}
                    </Button>
                  )}
                  {selectedPreset && !isBuiltin && !isNew && (
                    <Button small disabled={busy} onClick={() => void removeCustom()}>
                      <Trash2 size={14} />
                      {uiText('删除')}
                    </Button>
                  )}
                  <Button
                    small
                    loading={props.saving}
                    disabled={
                      busy || !form.name.trim() || !form.prompt.trim() || (!isNew && !dirty)
                    }
                    onClick={() => void savePreset()}
                  >
                    {uiText('保存预设')}
                  </Button>
                </div>

                <div className="cover-preset-manager-actions-right">
                  <Button
                    primary
                    loading={props.designing}
                    disabled={busy || !form.prompt.trim()}
                    onClick={startDesign}
                  >
                    <WandSparkles size={15} />
                    {uiText('开始设计')}
                  </Button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </Modal>
  );
}
