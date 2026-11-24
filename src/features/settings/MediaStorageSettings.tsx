import { uiText } from '../../renderer/i18n/text';
import { FolderOpen } from 'lucide-react';
import { Input } from '../../components/ui/input';
import { Button, Field, unwrap, type ViewProps } from '../../renderer/ui';
import { SettingsSectionHeading } from './SettingsSectionHeading';

export function MediaStorageSettings({
  mediaRoot,
  onNotice,
  ...view
}: ViewProps & { mediaRoot: string; onNotice: (message: string) => void }) {
  function chooseMediaRoot() {
    return view.run(async () => {
      const selection = await unwrap(window.studio.system.chooseMediaRoot());
      if (!selection) return;
      await view.refresh();
      onNotice(uiText('媒体存储目录已更新。'));
    });
  }

  return (
    <>
      <SettingsSectionHeading
        title={uiText('媒体存储')}
        description={uiText('设置图片、生成视频与成片的保存位置。')}
      />
      <section className="panel settings-storage">
        <Field label={uiText('图片、生成视频与成片目录')}>
          <Input value={mediaRoot} readOnly />
        </Field>
        <Button disabled={view.busy} onClick={chooseMediaRoot}>
          <FolderOpen size={16} />
          {uiText('选择存储目录')}
        </Button>
        <p className="muted">
          {uiText('新媒体写入所选目录，旧文件仍按原位置读取。备份时请同时保留应用数据与媒体目录。')}
        </p>
      </section>
    </>
  );
}
