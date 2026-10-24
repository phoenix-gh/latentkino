import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert } from '../../shared/domain';
import { validateStyleContent, type StylePreset } from '../../shared/visual-style';
import { DEFAULT_STYLE_PRESETS } from './defaults';

export class StylePresetService {
  constructor(private db: StudioDb) {
    db.transaction(() => {
      for (const preset of DEFAULT_STYLE_PRESETS) {
        // Soft-deleted or edited defaults belong to the user; never recreate or overwrite them.
        if (!db.get('style_preset', preset.id))
          db.put('style_preset', preset.id, validateStyleContent(preset), 0);
      }
    });
  }
  list(): StylePreset[] {
    return this.db.list<StylePreset>('style_preset').filter((p) => !p.deletedAt);
  }
  save(input: {
    id?: string;
    expectedRevision?: number;
    name: string;
    prompt: string;
  }): StylePreset {
    const content = validateStyleContent(input);
    if (input.id) {
      const old = this.db.require<StylePreset>('style_preset', input.id);
      assert(!old.deletedAt, 'STYLE_REMOVED', '这个风格已删除，可另存为新预设。');
      assert(
        Number.isSafeInteger(input.expectedRevision) && input.expectedRevision === old.revision,
        'REVISION_CONFLICT',
        '风格已更新，请重新打开后修改。',
      );
      return this.db.put('style_preset', old.id, { ...old, ...content }, input.expectedRevision)
        .data;
    }
    return this.db.put('style_preset', randomUUID(), content, 0).data;
  }
  remove(input: { id: string; expectedRevision: number }) {
    const old = this.db.require<StylePreset>('style_preset', input.id);
    assert(!old.deletedAt, 'STYLE_REMOVED', '这个风格已删除。');
    assert(
      Number.isSafeInteger(input.expectedRevision) && input.expectedRevision === old.revision,
      'REVISION_CONFLICT',
      '风格已更新，请刷新后再删除。',
    );
    this.db.put(
      'style_preset',
      old.id,
      { ...old, deletedAt: new Date().toISOString() },
      input.expectedRevision,
    );
    return { removed: true };
  }
}
