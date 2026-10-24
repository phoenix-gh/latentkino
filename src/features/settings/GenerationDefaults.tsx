import React, { useEffect, useState } from 'react';
import type { Settings, VideoGenerationSettings } from '../../shared/domain';
import { Button, unwrap, type ViewProps } from '../../renderer/ui';
import { GenerationSettingsFields } from './GenerationSettingsFields';
export function GenerationDefaults({
  settings,
  onDirtyChange,
  ...view
}: ViewProps & { settings: Settings; onDirtyChange: (dirty: boolean) => void }) {
  const [draft, setDraft] = useState<VideoGenerationSettings>(settings.generationDefaults ?? {}),
    [notice, setNotice] = useState('');
  useEffect(() => {
    onDirtyChange(JSON.stringify(draft) !== JSON.stringify(settings.generationDefaults ?? {}));
    return () => onDirtyChange(false);
  }, [JSON.stringify(draft), JSON.stringify(settings.generationDefaults)]);
  useEffect(
    () => setDraft(settings.generationDefaults ?? {}),
    [JSON.stringify(settings.generationDefaults)],
  );
  return (
    <section aria-label="全局视频默认设置" className="panel" style={{ marginBottom: 20 }}>
      <h2>全局视频默认设置</h2>
      <p className="muted">
        视频和项目集都未单独设置时使用。未指定提示词规范时，采用所选工作流的规范。
      </p>
      <div className="form-grid">
        <GenerationSettingsFields
          value={draft}
          onChange={setDraft}
          settings={settings}
          inheritLabel="未单独指定"
        />
      </div>
      <Button
        disabled={view.busy}
        onClick={() =>
          view.run(async () => {
            await unwrap(window.studio.settings.setGenerationDefaults(draft));
            await view.refresh();
            setNotice('全局默认已保存。');
          })
        }
      >
        保存全局默认
      </Button>
      {notice && (
        <p role="status" className="muted">
          {notice}
        </p>
      )}
    </section>
  );
}
