import { uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import type { ImageGenerationTarget, Settings } from '../../shared/domain';
import { Button, unwrap, type ViewProps } from '../../renderer/ui';
import { ImageGenerationFields } from './ImageGenerationFields';
import { SettingsSectionHeading } from './SettingsSectionHeading';

type ImageGenerationSettingsProps = ViewProps & {
  settings: Settings;
  onDirtyChange: (dirty: boolean) => void;
  onNotice: (message: string) => void;
};

export function ImageGenerationSettings({
  settings,
  onDirtyChange,
  onNotice,
  ...view
}: ImageGenerationSettingsProps) {
  const [draft, setDraft] = useState<ImageGenerationTarget | undefined>(
    settings.imageGenerationDefaults,
  );
  const draftSignature = JSON.stringify(draft);
  const savedSignature = JSON.stringify(settings.imageGenerationDefaults);

  useEffect(() => {
    onDirtyChange(draftSignature !== savedSignature);
  }, [draftSignature, savedSignature, onDirtyChange]);

  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  useEffect(() => {
    setDraft(settings.imageGenerationDefaults);
  }, [savedSignature]);

  function saveDefaults() {
    return view.run(async () => {
      await unwrap(window.studio.settings.setImageGenerationDefaults(draft));
      await view.refresh();
      onNotice(uiText('图片生成默认已保存。'));
    });
  }

  return (
    <>
      <SettingsSectionHeading
        title={uiText('图片生成')}
        description={uiText('选择工作站默认生图方式，项目可单独覆盖。')}
      />
      <section className="panel" aria-label={uiText('工作站图片生成设置')}>
        <fieldset className="settings-default-fields" disabled={view.busy}>
          <ImageGenerationFields value={draft} settings={settings} onChange={setDraft} />
        </fieldset>
        <p className="muted">
          {uiText(
            '未单独指定的项目使用这里的配置。已有项目的图片工作流继续有效，生成历史保持原样。',
          )}
        </p>
        <Button disabled={view.busy} onClick={saveDefaults}>
          {uiText('保存图片生成默认')}
        </Button>
      </section>
    </>
  );
}
