/**
 * 素材默认参考方式入口：以标题栏紧凑按钮呈现，不占用主编辑区空间；
 * 点击后弹窗修改该素材被引用时的默认参考方式与范围说明，或恢复系统按类型定义的默认值。
 */
import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import type { Asset } from '../../shared/domain';
import { Button, Field, Modal, unwrap } from '../../renderer/ui';
import { Textarea } from '../../components/ui/textarea';
import {
  RETENTION_LABELS,
  RETENTION_LEVELS,
  defaultRetentionLevel,
  defaultRetentionNote,
  normalizeReferenceRetention,
  resolveReferenceRetention,
  type RetentionLevel,
} from '../../shared/reference-retention';

const LEVEL_HINTS: Record<RetentionLevel, string> = {
  fully_preserved: '参考图里的主体特征原样保留，姿态或视角按说明融入镜头。',
  partially_preserved: '保留参考图的核心结构或特征，其余部分按镜头描述变化。',
  weak_reference: '只参考大致的风格、色调或氛围，不照搬参考图的主体与细节。',
};

export function AssetReferenceRetentionField({
  asset,
  disabled,
  onSaved,
}: {
  asset: Asset;
  disabled?: boolean;
  onSaved: () => Promise<void> | void;
}) {
  const systemLevel = defaultRetentionLevel(asset.type);
  const current = resolveReferenceRetention(undefined, asset.type, asset.defaultReferenceRetention);
  const isCustomized = !!normalizeReferenceRetention(asset.defaultReferenceRetention, asset.type);

  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState<RetentionLevel>(current.level);
  const [note, setNote] = useState(current.note);
  const [saving, setSaving] = useState(false);

  function openDialog() {
    const resolved = resolveReferenceRetention(
      undefined,
      asset.type,
      asset.defaultReferenceRetention,
    );
    setLevel(resolved.level);
    setNote(resolved.note);
    setOpen(true);
  }

  function changeLevel(nextLevel: RetentionLevel) {
    const trimmed = note.trim();
    const isDefaultNoteForCurrent = !trimmed || trimmed === defaultRetentionNote(level, asset.type);
    if (isDefaultNoteForCurrent) {
      setNote(defaultRetentionNote(nextLevel, asset.type));
    }
    setLevel(nextLevel);
  }

  async function save(nextLevel: RetentionLevel, nextNote: string, notice: string) {
    const normalized = normalizeReferenceRetention(
      { level: nextLevel, note: nextNote },
      asset.type,
    );
    setSaving(true);
    try {
      await unwrap(
        window.studio.assets.setDefaultReferenceRetention({
          assetId: asset.id,
          expectedRevision: asset.revision,
          retention: normalized,
        }),
      );
      await onSaved();
      setOpen(false);
      toast.success(uiText(notice), { duration: 3500 });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error), { duration: 3500 });
    } finally {
      setSaving(false);
    }
  }

  const label = uiText(RETENTION_LABELS[current.level]);
  const tooltip = [
    isCustomized
      ? uiText('默认参考：{0}（已自定义）', label)
      : uiText('默认参考：{0}（系统默认）', label),
    current.note,
    uiText('点击可调整该素材被引用时的默认参考方式与范围。'),
  ].join('\n');

  const isEditingSystemDefault =
    level === systemLevel &&
    (!note.trim() || note.trim() === defaultRetentionNote(systemLevel, asset.type));

  return (
    <>
      <Button
        small
        disabled={disabled}
        aria-label={uiText('默认参考方式')}
        title={tooltip}
        onClick={openDialog}
      >
        <SlidersHorizontal size={15} />
        {uiText('参考：{0}', label)}
      </Button>
      {open && (
        <Modal
          title={uiText('默认参考方式：{0}', asset.name)}
          onClose={() => {
            if (!saving) setOpen(false);
          }}
        >
          <div className="asset-retention-form">
            <div
              className="asset-retention-options"
              role="radiogroup"
              aria-label={uiText('默认参考方式')}
            >
              {RETENTION_LEVELS.map((option) => (
                <label key={option} className={level === option ? 'is-checked' : ''}>
                  <input
                    type="radio"
                    name="asset-default-reference-retention"
                    disabled={saving}
                    checked={level === option}
                    onChange={() => changeLevel(option)}
                  />
                  {option === systemLevel
                    ? uiText('{0}（默认）', uiText(RETENTION_LABELS[option]))
                    : uiText(RETENTION_LABELS[option])}
                </label>
              ))}
            </div>
            <p className="muted">{uiText(LEVEL_HINTS[level])}</p>
            <Field
              label={uiText('默认参考范围说明')}
              hint={uiText(
                '被引用为参考图时默认采用此方式与说明，分镜中仍可单独调整；不影响出图。',
              )}
            >
              <Textarea
                aria-label={uiText('默认参考描述')}
                rows={3}
                maxLength={500}
                disabled={saving}
                placeholder={defaultRetentionNote(level, asset.type)}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </Field>
            <div className="modal-actions">
              {(isCustomized || !isEditingSystemDefault) && (
                <Button
                  disabled={saving}
                  onClick={() =>
                    void save(
                      systemLevel,
                      defaultRetentionNote(systemLevel, asset.type),
                      '已恢复系统默认参考方式。',
                    )
                  }
                >
                  {uiText('恢复系统默认')}
                </Button>
              )}
              <Button disabled={saving} onClick={() => setOpen(false)}>
                {uiText('取消')}
              </Button>
              <Button
                primary
                loading={saving}
                disabled={saving}
                onClick={() => void save(level, note, '已保存默认参考方式。')}
              >
                {uiText('保存')}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
