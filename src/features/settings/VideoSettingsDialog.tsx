import { uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { confirmAction } from '../../renderer/dialogs';
import { Button, Field, unwrap } from '../../renderer/ui';
import { NativeSelect } from '../../components/ui/native-select';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../../components/ui/dialog';
import type { Video, Project, Settings, VideoResolution } from '../../shared/domain';
import {
  VIDEO_RESOLUTIONS,
  videoResolution,
  videoResolutionLabel,
} from '../../shared/video-resolution';
import type { VideoVisualStyle } from '../../shared/visual-style';
import { VideoStyleFields } from '../styles/VideoStyleFields';
import { AspectRatioSelector } from './AspectRatioSelector';
import './video-settings-dialog.css';

/** 视频设置编辑画幅、生成分辨率和风格，生成目标由工作台按当前生成方式解析。 */
export function VideoSettingsDialog({
  video,
  project,
  settings,
  onClose,
  onSaved,
  onDirtyChange,
}: {
  video: Video;
  project: Project;
  settings: Settings;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [revision, setRevision] = useState(video.revision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [aspectRatio, setAspectRatio] = useState(video.spec.aspectRatio);
  const [initialRatio, setInitialRatio] = useState(video.spec.aspectRatio);
  const [resolution, setResolution] = useState(videoResolution(video.spec));
  const [initialResolution, setInitialResolution] = useState(videoResolution(video.spec));
  const [style, setStyle] = useState<VideoVisualStyle>(video.visualStyle ?? { mode: 'inherit' });
  const [initialStyle, setInitialStyle] = useState(style);
  const [editingStyle, setEditingStyle] = useState(false);

  const dirty =
    editingStyle ||
    JSON.stringify(style) !== JSON.stringify(initialStyle) ||
    aspectRatio !== initialRatio ||
    resolution !== initialResolution;

  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  async function close() {
    if (busy || editingStyle) return;
    if (!dirty || (await confirmAction(uiText('视频设置有未保存修改，放弃并关闭？')))) onClose();
  }

  async function save() {
    setBusy(true);
    setError('');
    try {
      const saved = await unwrap(
        window.studio.videos.saveGenerationSettings({
          videoId: video.id,
          expectedRevision: revision,
          aspectRatio,
          ...(resolution !== initialResolution ? { resolution } : {}),
          visualStyle: style,
        }),
      );
      setInitialStyle(saved.visualStyle ?? { mode: 'inherit' });
      setStyle(saved.visualStyle ?? { mode: 'inherit' });
      setInitialRatio(aspectRatio);
      setInitialResolution(resolution);
      setRevision(saved.revision);
      await onSaved();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void close();
      }}
    >
      <DialogContent className="video-settings-dialog" showCloseButton={false}>
        <header className="vs-heading">
          <div>
            <DialogTitle>{uiText('视频设置')}</DialogTitle>
            <DialogDescription>
              {uiText('设置当前视频的画幅、生成分辨率与视觉风格。')}
            </DialogDescription>
          </div>
          <Button
            small
            className="vs-close"
            aria-label={uiText('关闭视频设置')}
            disabled={busy || editingStyle}
            onClick={close}
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </header>
        <div className="vs-scroll">
          <div className="vs-appearance">
            <AspectRatioSelector
              value={aspectRatio}
              originalRatio={video.spec.aspectRatio}
              disabled={busy}
              locked={project.ratioLocked}
              onChange={setAspectRatio}
            />
            <Field label={uiText('生成分辨率')}>
              <NativeSelect
                aria-label={uiText('生成分辨率')}
                value={resolution}
                disabled={busy}
                onChange={(event) => setResolution(event.target.value as VideoResolution)}
              >
                {!VIDEO_RESOLUTIONS.some(
                  (item) => item.generation && item.value === resolution,
                ) && (
                  <option value={resolution} disabled>
                    {uiText(videoResolutionLabel(resolution))}
                  </option>
                )}
                {VIDEO_RESOLUTIONS.filter((item) => item.generation).map((item) => (
                  <option key={item.value} value={item.value}>
                    {uiText(item.label)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <VideoStyleFields
              value={style}
              onChange={setStyle}
              projectStyle={project.style}
              presets={settings.stylePresets ?? []}
              disabled={busy}
              onEditingChange={setEditingStyle}
              onPresetsChanged={onSaved}
            />
          </div>
        </div>
        <footer className="vs-footer">
          <div aria-live="polite">
            {error ? (
              <p className="inline-error" role="alert">
                {error}
              </p>
            ) : (
              <span className="muted">
                {dirty ? uiText('有未保存的修改') : uiText('设置已保存')}
              </span>
            )}
          </div>
          <div className="vs-footer-actions">
            <Button disabled={busy || editingStyle} onClick={close}>
              {uiText('取消')}
            </Button>
            <Button
              primary
              loading={busy}
              disabled={
                busy ||
                !dirty ||
                editingStyle ||
                (style.mode === 'custom' && (!style.name.trim() || !style.prompt.trim()))
              }
              onClick={save}
            >
              {uiText('保存视频设置')}
            </Button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
