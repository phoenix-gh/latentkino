import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { Asset, AssetDraft } from '../../shared/domain';
import { assetEditableContent, assetWithDraft } from '../../shared/asset-editing';
import { unwrap } from '../../renderer/ui';
import { AssetDraftAutosaver } from './draft-autosave';

const AUTO_SAVE_DELAY_MS = 10_000;

/** 编辑缓存在独立 last edit；保存响应只确认修订号，不能把旧输入回填到表单。 */
export function useAssetDraft(asset: Asset) {
  const [draft, setLocalDraft] = useState(asset);
  const [savedDraft, setSavedDraft] = useState<AssetDraft>();
  const [saving, setSaving] = useState(false);
  const [secondsUntilSave, setSecondsUntilSave] = useState<number | null>(null);
  const [error, setError] = useState('');
  const alive = useRef(true);
  const currentAsset = useRef(asset);
  const autosaver = useRef<AssetDraftAutosaver | null>(null);
  currentAsset.current = asset;

  if (!autosaver.current) {
    autosaver.current = new AssetDraftAutosaver({
      load: () => unwrap(window.studio.assets.getDraft({ assetId: asset.id })),
      save: (input) => unwrap(window.studio.assets.saveDraft({ assetId: asset.id, ...input })),
      onSaved: (record) => {
        if (alive.current) setSavedDraft(record);
      },
    });
  }

  const dirty =
    !!savedDraft &&
    JSON.stringify(assetEditableContent(draft)) !== JSON.stringify(savedDraft.content);
  const ready = !!savedDraft;

  const reportError = useCallback((reason: unknown) => {
    const message = reason instanceof Error ? reason.message : String(reason);
    if (alive.current) {
      setError(message);
      toast.error(`草稿保存失败：${message}`);
    }
  }, []);

  const flush = useCallback(async () => {
    if (alive.current) {
      setSaving(true);
      setError('');
    }
    try {
      return await autosaver.current!.flush();
    } catch (reason) {
      reportError(reason);
      throw reason;
    } finally {
      if (alive.current) setSaving(false);
    }
  }, [reportError]);

  const saveAutomatically = useCallback(async () => {
    if (alive.current) {
      setSaving(true);
      setError('');
    }
    try {
      return await autosaver.current!.saveOnce();
    } catch (reason) {
      reportError(reason);
      throw reason;
    } finally {
      if (alive.current) setSaving(false);
    }
  }, [reportError]);

  useEffect(() => {
    alive.current = true;
    void autosaver
      .current!.load()
      .then((record) => {
        if (alive.current) setLocalDraft(assetWithDraft(currentAsset.current, record));
      })
      .catch(reportError);
    return () => {
      alive.current = false;
    };
  }, [reportError]);

  useEffect(() => {
    if (!ready || !dirty || error) {
      setSecondsUntilSave(null);
      return;
    }
    const deadline = Date.now() + AUTO_SAVE_DELAY_MS;
    setSecondsUntilSave(AUTO_SAVE_DELAY_MS / 1000);
    const interval = window.setInterval(() => {
      setSecondsUntilSave(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    }, 250);
    const timeout = window.setTimeout(() => {
      setSecondsUntilSave(null);
      void saveAutomatically().catch(() => {});
    }, AUTO_SAVE_DELAY_MS);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(timeout);
    };
  }, [draft, ready, dirty, error, saveAutomatically]);

  function setDraft(updated: Asset) {
    autosaver.current!.update(assetEditableContent(updated));
    setLocalDraft(updated);
    setError('');
  }

  async function reload() {
    const record = await autosaver.current!.reload();
    if (alive.current) {
      setLocalDraft(assetWithDraft(currentAsset.current, record));
      setError('');
    }
    return record;
  }

  async function retrySave() {
    if (!ready) {
      const record = await autosaver.current!.load();
      if (alive.current) {
        setLocalDraft(assetWithDraft(currentAsset.current, record));
        setError('');
      }
    }
    return flush();
  }

  return {
    draft,
    setDraft,
    dirty,
    ready,
    saving,
    error,
    secondsUntilSave,
    flush,
    reload,
    retrySave,
  };
}
