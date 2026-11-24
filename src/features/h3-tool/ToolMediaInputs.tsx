import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { FileAudio, ImagePlus, Plus, X } from 'lucide-react';
import { Button, Modal, mediaUrl } from '../../renderer/ui';
import { toolReferences } from './references';
import { toolFrame } from './storyboard-state';
import { ReferenceRetentionDialog } from '../storyboard/ReferenceRetentionDialog';
import {
  RETENTION_LABELS,
  RETENTION_LEVELS,
  type ReferenceRetention,
} from '../../shared/reference-retention';
import { ActionMenu } from '../../components/action-menu/ActionMenu';
import { unwrap } from '../../renderer/ui';
import { toast } from 'sonner';
import type { H3ToolInput, ToolMedia, ToolMediaKind } from './types';
import { useToolMediaPaste } from './useToolMediaPaste';
import { ToolReferenceImage } from './ToolReferenceImage';

export type ImageDestination = 'first' | 'last' | 'reference';

/** 素材按提交顺序排列；本地文件使用系统对话框，收藏从应用内选择。 */
export function ToolMediaInputs({
  input,
  disabled,
  onPick,
  onRemove,
  onGenerate,
  onFavorite,
  onRetentionChange,
  onPaste,
  onError,
  favoriteOpen,
}: {
  input: H3ToolInput;
  disabled: boolean;
  onPick: (kind: ToolMediaKind, destination: ImageDestination) => void;
  onRemove: (destination: ImageDestination, index?: number) => void;
  onGenerate: (destination: ImageDestination) => void;
  onFavorite: (destination: ImageDestination) => void;
  onRetentionChange: (index: number, retention?: ReferenceRetention) => void;
  onPaste: (files: File[]) => Promise<void>;
  onError: (message: string) => void;
  favoriteOpen: boolean;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  useToolMediaPaste({
    disabled,
    pickerSelector: pickerOpen
      ? '.h3-material-source-actions'
      : favoriteOpen
        ? '.favorite-picker-grid'
        : undefined,
    onError,
    onFiles: async (files) => {
      await onPaste(files);
      setPickerOpen(false);
    },
  });
  const canSelectMedia = input.mode !== 'T2VA';
  const references = toolReferences(input).slice(
    0,
    input.mode === 'Reference' ? input.references.length : undefined,
  );
  const firstFrame = toolFrame(input, 'first');
  const lastFrame = toolFrame(input, 'last');
  const firstEnabled = ['I2VA', 'FL2VA'].includes(input.mode);
  const lastEnabled = ['L2VA', 'FL2VA'].includes(input.mode);
  const defaultDestination =
    input.mode === 'Reference' ? 'reference' : input.mode === 'L2VA' ? 'last' : 'first';

  function pick(kind: ToolMediaKind, destination: ImageDestination) {
    setPickerOpen(false);
    onPick(kind, destination);
  }
  function generate(destination: ImageDestination) {
    setPickerOpen(false);
    onGenerate(destination);
  }
  function pickFavorite(destination: ImageDestination) {
    setPickerOpen(false);
    onFavorite(destination);
  }
  function removeReference(index: number) {
    const destination =
      input.mode === 'Reference'
        ? 'reference'
        : input.mode === 'L2VA' || (input.mode === 'FL2VA' && (index > 0 || !firstFrame))
          ? 'last'
          : 'first';
    onRemove(destination, index);
  }

  return (
    <section className="h3-tool-materials" aria-label={uiText('生成素材')} tabIndex={-1}>
      <div className="h3-editor-section-heading">
        <span className="h3-editor-step">1</span>
        <h2>
          {input.mode === 'Reference'
            ? uiText('参考素材')
            : input.mode === 'T2VA'
              ? uiText('生成素材')
              : uiText('首尾帧素材')}
        </h2>
        <p>
          {input.mode === 'T2VA'
            ? uiText('按 Ctrl+V 粘贴素材可切换到参考模式')
            : uiText('可按 Ctrl+V 粘贴素材，排列顺序即提交顺序')}
        </p>
        <Button small disabled={disabled || !canSelectMedia} onClick={() => setPickerOpen(true)}>
          <Plus size={16} />
          {uiText('选择素材')}
        </Button>
      </div>
      <div className="h3-reference-list">
        {references.map((reference, index) => (
          <MediaCard
            key={`${reference.id}-${index}`}
            item={{ ...reference.media, name: reference.displayName }}
            label={
              input.mode === 'Reference'
                ? reference.badge
                : input.mode === 'L2VA' || (input.mode === 'FL2VA' && (index > 0 || !firstFrame))
                  ? uiText('尾帧')
                  : uiText('首帧')
            }
            tag={reference.tag}
            onRetentionChange={
              input.mode === 'Reference' && reference.media.kind === 'image'
                ? (retention) => onRetentionChange(index, retention)
                : undefined
            }
            disabled={disabled}
            onRemove={() => removeReference(index)}
          />
        ))}
        {firstEnabled && !firstFrame && (
          <FramePlaceholder
            label={uiText('首帧')}
            disabled={disabled}
            onPick={() => pick('image', 'first')}
          />
        )}
        {lastEnabled && !lastFrame && (
          <FramePlaceholder
            label={uiText('尾帧')}
            disabled={disabled}
            onPick={() => pick('image', 'last')}
          />
        )}
        {!references.length && input.mode === 'Reference' && (
          <button
            type="button"
            className="h3-material-placeholder"
            disabled={disabled}
            onClick={() => setPickerOpen(true)}
          >
            <Plus size={23} />
            <span>{uiText('添加参考素材')}</span>
          </button>
        )}
      </div>
      {pickerOpen && canSelectMedia && (
        <Modal title={uiText('选择素材')} onClose={() => setPickerOpen(false)}>
          <div className="h3-material-source-actions">
            <Button onClick={() => pickFavorite(defaultDestination)}>
              {input.mode === 'FL2VA' ? uiText('从收藏库选择首帧') : uiText('从收藏库选择')}
            </Button>
            {input.mode === 'FL2VA' && (
              <Button onClick={() => pickFavorite('last')}>{uiText('从收藏库选择尾帧')}</Button>
            )}
            {input.mode === 'Reference' ? (
              <>
                <Button onClick={() => pick('image', 'reference')}>{uiText('添加参考图片')}</Button>
                <Button onClick={() => pick('video', 'reference')}>{uiText('添加参考视频')}</Button>
                <Button onClick={() => pick('audio', 'reference')}>{uiText('添加参考音频')}</Button>
              </>
            ) : (
              <>
                {firstEnabled && (
                  <Button onClick={() => pick('image', 'first')}>{uiText('选择首帧图片')}</Button>
                )}
                {lastEnabled && (
                  <Button onClick={() => pick('image', 'last')}>{uiText('选择尾帧图片')}</Button>
                )}
              </>
            )}
            <Button onClick={() => generate(defaultDestination)}>
              <ImagePlus size={16} />
              {uiText('生成图片素材')}
            </Button>
            {input.mode === 'FL2VA' && (
              <Button onClick={() => generate('last')}>
                <ImagePlus size={16} />
                {uiText('生成尾帧图片')}
              </Button>
            )}
          </div>
        </Modal>
      )}
    </section>
  );
}

function FramePlaceholder({
  label,
  disabled,
  onPick,
}: {
  label: string;
  disabled: boolean;
  onPick: () => void;
}) {
  return (
    <button type="button" className="h3-material-placeholder" disabled={disabled} onClick={onPick}>
      <ImagePlus size={23} />
      <span>
        {uiText('选择')}
        {uiText(label)}
        {uiText('图片')}
      </span>
    </button>
  );
}

function MediaCard({
  item,
  label,
  tag,
  disabled,
  onRemove,
  onRetentionChange,
}: {
  item: ToolMedia;
  label: string;
  tag: string;
  disabled: boolean;
  onRemove: () => void;
  onRetentionChange?: (retention?: ReferenceRetention) => void;
}) {
  const [editingRetention, setEditingRetention] = useState(false);
  const [menu, setMenu] = useState<{ left: number; top: number }>();
  const level = item.retention?.level ?? 'fully_preserved';
  return (
    <div className="h3-media-card" title={`${item.name} · ${tag}`}>
      <div
        className="h3-media-thumbnail"
        onContextMenu={(event) => {
          if (!onRetentionChange || disabled || !event.currentTarget.contains(event.target as Node))
            return;
          event.preventDefault();
          setMenu({ left: event.clientX, top: event.clientY });
        }}
      >
        {item.kind === 'image' ? (
          <ToolReferenceImage media={item} />
        ) : item.kind === 'video' ? (
          <video
            src={mediaUrl(item.fileId)}
            controls
            preload="metadata"
            aria-label={uiText('参考视频 {0}', item.name)}
          />
        ) : (
          <div className="h3-audio-thumbnail">
            <FileAudio size={30} />
            <audio src={mediaUrl(item.fileId)} controls preload="metadata" />
          </div>
        )}
        <span className="h3-media-number" title={tag}>
          {uiText(label)}
        </span>
        {onRetentionChange && (
          <button
            type="button"
            className="tool-retention-button"
            disabled={disabled}
            aria-label={uiText('参考方式 {0}', item.name)}
            onClick={() => setEditingRetention(true)}
          >
            {uiText(RETENTION_LABELS[item.retention?.level ?? 'fully_preserved'])}
          </button>
        )}
        <button
          type="button"
          className="h3-media-remove"
          aria-label={uiText('移除{0}', tag)}
          disabled={disabled}
          onClick={onRemove}
        >
          <X size={15} />
        </button>
      </div>
      <div className="h3-media-caption">
        <span title={item.name}>{item.name}</span>
      </div>
      {editingRetention && onRetentionChange && (
        <ReferenceRetentionDialog
          name={item.name}
          assetType="image"
          value={item.retention}
          onSave={onRetentionChange}
          onClose={() => setEditingRetention(false)}
        />
      )}
      {menu && onRetentionChange && (
        <ActionMenu
          {...menu}
          label={uiText('参考图片操作')}
          onClose={() => setMenu(undefined)}
          actions={[
            {
              label: uiText('复制图片'),
              onSelect: () => {
                void unwrap(window.studio.desktop.copyImageAt({ x: menu.left, y: menu.top })).catch(
                  (error: Error) => toast.error(error.message),
                );
              },
            },
            {
              label: uiText('参考方式'),
              onSelect: () => {},
              children: [
                ...RETENTION_LEVELS.map((option) => ({
                  label: RETENTION_LABELS[option],
                  checked: option === level,
                  onSelect: () => {
                    if (option !== level)
                      onRetentionChange(
                        option === 'fully_preserved' ? undefined : { level: option },
                      );
                  },
                })),
                { label: uiText('编辑保留说明…'), onSelect: () => setEditingRetention(true) },
              ],
            },
          ]}
        />
      )}
    </div>
  );
}
