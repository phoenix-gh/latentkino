import { useState } from 'react';
import { ImageViewer } from '../../renderer/ImageViewer';
import { Modal, mediaUrl } from '../../renderer/ui';
import type { ToolMedia } from './types';

export function ToolReferenceImage({ media }: { media: ToolMedia }) {
  const [open, setOpen] = useState(false);
  const src = mediaUrl(media.fileId);
  return (
    <>
      <button
        type="button"
        className="tool-reference-preview"
        aria-label={`查看大图 ${media.name}`}
        aria-haspopup="dialog"
        title="点击查看大图"
        onClick={() => setOpen(true)}
      >
        <img src={src} alt={media.name} />
      </button>
      {open && (
        <Modal title={`素材预览：${media.name}`} wide onClose={() => setOpen(false)}>
          <ImageViewer src={src} alt={media.name} />
        </Modal>
      )}
    </>
  );
}
