import { uiText } from '../../renderer/i18n/text';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from '../../renderer/ui';
import './image-creation-editor.css';

/** 创作作为素材页面的一部分呈现，切换素材不遮挡列表或接管页面焦点。 */
export function ImageCreationEditorFrame({
  children,
  identity,
  headerActions,
  onClose,
}: {
  children: ReactNode;
  identity: ReactNode;
  headerActions?: ReactNode;
  onClose: () => void;
}) {
  return (
    <section className="image-creation-editor" aria-label={uiText('图片创作')}>
      <header className="image-creation-editor-heading">
        {identity}
        <div className="image-creation-editor-actions">
          {headerActions}
          <Button
            small
            aria-label={uiText('收起图片创作')}
            title={uiText('收起编辑器')}
            onClick={onClose}
          >
            <X size={16} />
          </Button>
        </div>
      </header>
      <div className="image-creation-editor-body">{children}</div>
    </section>
  );
}
