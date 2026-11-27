/**
 * 角色、场景、道具的默认参考方式与保留说明设置：
 * 引入分镜或参考生视频时默认沿用，免去每次重复说明。不影响出图，修改后自动保存到正式素材。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { Asset } from '../../shared/domain';
import { Field, unwrap } from '../../renderer/ui';
import { NativeSelect } from '../../components/ui/native-select';
import { Textarea } from '../../components/ui/textarea';
import {
  RETENTION_LABELS,
  RETENTION_LEVELS,
  defaultRetentionNote,
  normalizeReferenceRetention,
  resolveReferenceRetention,
  type ReferenceRetention,
  type RetentionLevel,
} from '../../shared/reference-retention';

const SAVE_DELAY_MS = 800;

function serializeRetention(retention?: ReferenceRetention): string {
  return JSON.stringify(retention ?? null);
}

export function AssetReferenceRetentionField({
  asset,
  disabled,
  onSaved,
}: {
  asset: Asset;
  disabled?: boolean;
  onSaved: () => Promise<void> | void;
}) {
  const initial = resolveReferenceRetention(undefined, asset.type, asset.defaultReferenceRetention);
  const [level, setLevel] = useState<RetentionLevel>(initial.level);
  const [note, setNote] = useState(initial.note);
  const [saving, setSaving] = useState(false);

  const saved = useRef({
    serialized: serializeRetention(
      normalizeReferenceRetention(asset.defaultReferenceRetention, asset.type),
    ),
    revision: asset.revision,
  });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const queue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (asset.revision <= saved.current.revision) return;
    const currentNormalized = normalizeReferenceRetention({ level, note }, asset.type);
    const unchanged = serializeRetention(currentNormalized) === saved.current.serialized;
    const nextNormalized = normalizeReferenceRetention(asset.defaultReferenceRetention, asset.type);
    saved.current = {
      serialized: serializeRetention(nextNormalized),
      revision: asset.revision,
    };
    if (unchanged) {
      const resolved = resolveReferenceRetention(undefined, asset.type, nextNormalized);
      setLevel(resolved.level);
      setNote(resolved.note);
    }
  }, [asset.revision, asset.defaultReferenceRetention, asset.type]);

  useEffect(() => () => clearTimeout(timer.current), []);

  function commit(nextLevel: RetentionLevel, nextNote: string) {
    clearTimeout(timer.current);
    const normalized = normalizeReferenceRetention(
      { level: nextLevel, note: nextNote },
      asset.type,
    );
    const nextSerialized = serializeRetention(normalized);
    queue.current = queue.current.then(async () => {
      if (nextSerialized === saved.current.serialized) return;
      setSaving(true);
      try {
        const result = await unwrap(
          window.studio.assets.setDefaultReferenceRetention({
            assetId: asset.id,
            expectedRevision: saved.current.revision,
            retention: normalized,
          }),
        );
        const resultNormalized = normalizeReferenceRetention(
          result.defaultReferenceRetention,
          asset.type,
        );
        saved.current = {
          serialized: serializeRetention(resultNormalized),
          revision: result.revision,
        };
        await onSaved();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error), { duration: 3500 });
      } finally {
        setSaving(false);
      }
    });
  }

  function handleLevelChange(nextLevel: RetentionLevel) {
    const trimmed = note.trim();
    const nextNote =
      !trimmed || trimmed === defaultRetentionNote(level, asset.type)
        ? defaultRetentionNote(nextLevel, asset.type)
        : note;
    setLevel(nextLevel);
    setNote(nextNote);
    commit(nextLevel, nextNote);
  }

  function handleNoteChange(nextNote: string) {
    setNote(nextNote);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => commit(level, nextNote), SAVE_DELAY_MS);
  }

  return (
    <Field
      label={saving ? uiText('默认参考方式（保存中…）') : uiText('默认参考方式')}
      hint={uiText('被引用为参考图时默认采用此模式与描述，分镜中仍可单独调整；不影响出图。')}
    >
      <NativeSelect
        aria-label={uiText('默认参考方式')}
        disabled={disabled}
        value={level}
        onChange={(event) => handleLevelChange(event.target.value as RetentionLevel)}
      >
        {RETENTION_LEVELS.map((option) => (
          <option key={option} value={option}>
            {uiText(RETENTION_LABELS[option])}
          </option>
        ))}
      </NativeSelect>
      <Textarea
        aria-label={uiText('默认参考描述')}
        rows={3}
        maxLength={500}
        disabled={disabled}
        placeholder={defaultRetentionNote(level, asset.type)}
        value={note}
        onChange={(event) => handleNoteChange(event.target.value)}
        onBlur={() => commit(level, note)}
      />
    </Field>
  );
}
