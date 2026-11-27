/**
 * 参考素材的参考方式：完整保留、部分保留或弱参考，加一句保留说明（H3 retention_analysis）。
 * 说明为空或和默认说明一样时不单独记录，以后默认说明调整也会跟着变；完整保留且用默认说明时删除记录。
 */
import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { Button, Field, Modal } from '../../renderer/ui';
import { Textarea } from '../../components/ui/textarea';
import {
  RETENTION_LABELS,
  RETENTION_LEVELS,
  defaultRetentionNote,
  resolveReferenceRetention,
  type ReferenceRetention,
  type RetentionLevel,
} from '../../shared/reference-retention';

const LEVEL_HINTS: Record<RetentionLevel, string> = {
  fully_preserved: '参考图里的内容原样保留。',
  partially_preserved: '还用这张参考图，但其中一部分按镜头描述改变（换装、换光线、雨夜版）。',
  weak_reference: '只参考大致的风格和氛围，不照搬参考图；场景不沿用它的机位和构图。',
};

export function ReferenceRetentionDialog({
  name,
  assetType,
  value,
  defaultRetention,
  onSave,
  onClose,
}: {
  name: string;
  assetType: string;
  value: ReferenceRetention | undefined;
  /** 素材自身的默认参考方式；分镜未单独覆盖时沿用它，保存为相同值时清除分镜覆盖。 */
  defaultRetention?: ReferenceRetention;
  /** 保存后的参考方式；undefined 表示跟随素材默认（或系统默认完整保留）。 */
  onSave: (retention: ReferenceRetention | undefined) => void;
  onClose: () => void;
}) {
  const effectiveDefault = resolveReferenceRetention(undefined, assetType, defaultRetention);
  const initial = resolveReferenceRetention(value, assetType, defaultRetention);
  const [level, setLevel] = useState<RetentionLevel>(initial.level);
  const [note, setNote] = useState(initial.note);

  function fallbackNote(targetLevel: RetentionLevel): string {
    if (
      defaultRetention &&
      defaultRetention.level === targetLevel &&
      defaultRetention.note?.trim()
    ) {
      return defaultRetention.note.trim();
    }
    return defaultRetentionNote(targetLevel, assetType);
  }

  /** 换等级时，说明还是上一个等级的默认说明就换成新等级的默认说明；用户改写过的保留。 */
  function changeLevel(next: RetentionLevel) {
    const trimmed = note.trim();
    if (
      !trimmed ||
      trimmed === defaultRetentionNote(level, assetType) ||
      trimmed === fallbackNote(level)
    ) {
      setNote(fallbackNote(next));
    }
    setLevel(next);
  }

  function save() {
    const trimmed = note.trim();
    const resolvedNote = trimmed || fallbackNote(level);
    if (level === effectiveDefault.level && resolvedNote === effectiveDefault.note) {
      onSave(undefined);
    } else {
      const customNote = trimmed && trimmed !== defaultRetentionNote(level, assetType);
      onSave(customNote ? { level, note: trimmed } : { level });
    }
    onClose();
  }

  return (
    <Modal title={uiText('参考方式：{0}', name)} onClose={onClose}>
      <div className="reference-retention-form">
        <div className="board-mode-options" role="radiogroup" aria-label={uiText('参考方式')}>
          {RETENTION_LEVELS.map((option) => (
            <label key={option} className={level === option ? 'is-checked' : ''}>
              <input
                type="radio"
                name="reference-retention"
                checked={level === option}
                onChange={() => changeLevel(option)}
              />
              {uiText(RETENTION_LABELS[option])}
            </label>
          ))}
        </div>
        <p className="muted">{uiText(LEVEL_HINTS[level])}</p>
        <Field
          label={uiText('保留说明')}
          hint={uiText('写进 H3 提示词的 retention_analysis，只用于参考生视频。')}
        >
          <Textarea
            aria-label={uiText('保留说明')}
            value={note}
            maxLength={500}
            rows={3}
            placeholder={defaultRetentionNote(level, assetType)}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
        <div className="modal-actions">
          <Button onClick={onClose}>{uiText('取消')}</Button>
          <Button primary onClick={save}>
            {uiText('保存')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
