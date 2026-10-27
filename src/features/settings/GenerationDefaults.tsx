import React, { useEffect, useState } from 'react';
import type { Settings, VideoGenerationSettings } from '../../shared/domain';
import { NoticeToast } from '../../renderer/NoticeToast';
import { Button, unwrap, type ViewProps } from '../../renderer/ui';
import { GenerationSettingsFields } from './GenerationSettingsFields';
export function GenerationDefaults({
  settings,
  onDirtyChange,
  ...view
}: ViewProps & { settings: Settings; onDirtyChange: (dirty: boolean) => void }) {
  const [draft, setDraft] = useState<VideoGenerationSettings>(settings.generationDefaults ?? {});
  const [notice, setNotice] = useState('');

  const draftSignature = JSON.stringify(draft);
  const savedSignature = JSON.stringify(settings.generationDefaults ?? {});

  useEffect(() => {
    onDirtyChange(draftSignature !== savedSignature);
  }, [draftSignature, savedSignature, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => setDraft(settings.generationDefaults ?? {}), [savedSignature]);

  function saveDefaults() {
    return view.run(async () => {
      setNotice('');
      await unwrap(window.studio.settings.setGenerationDefaults(draft));
      await view.refresh();
      setNotice('全局默认已保存。');
    });
  }

  return (
    <section aria-label="全局视频默认设置" className="panel" style={{ marginBottom: 20 }}>
      <NoticeToast message={notice} />
      <h2>全局视频默认设置</h2>
      <p className="muted">
        视频和项目集都未单独设置时使用。未指定提示词规范时，采用所选工作流的规范。
      </p>
      <fieldset className="form-grid settings-default-fields" disabled={view.busy}>
        <GenerationSettingsFields
          value={draft}
          onChange={setDraft}
          settings={settings}
          inheritLabel="未单独指定"
        />
      </fieldset>
      <Button disabled={view.busy} onClick={saveDefaults}>
        保存全局默认
      </Button>
    </section>
  );
}
