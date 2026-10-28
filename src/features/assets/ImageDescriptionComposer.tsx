import { useRef, useState, type ReactNode } from 'react';
import { ImagePlus, Sparkles, WandSparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import type { ReferenceImage } from '../../shared/domain';
import { MediaImage, unwrap } from '../../renderer/ui';
import { ReferenceDescriptionEditor } from './ReferenceDescriptionEditor';
import { referenceMentionChoices, removeReferenceMention } from './reference-description';
import { Button } from '../../renderer/ui';
import './images.css';

type ImageDescriptionComposerProps = {
  value: string;
  onChange: (value: string) => void;
  projectId: string;
  references: ReferenceImage[];
  onReferencesChange: (references: ReferenceImage[], description?: string) => void;
  modelControl: ReactNode;
  sizeControl: ReactNode;
  onExpand: () => void;
  onGenerate: () => void;
  expanding?: boolean;
  generating?: boolean;
  disabled?: boolean;
  expandDisabled?: boolean;
  generateDisabled?: boolean;
  hint?: ReactNode;
};

/** 画面描述与生成控件作为同一输入区展示，状态变化不向编辑区域插入说明行。 */
export function ImageDescriptionComposer({
  value,
  onChange,
  projectId,
  references,
  onReferencesChange,
  modelControl,
  sizeControl,
  onExpand,
  onGenerate,
  expanding = false,
  generating = false,
  disabled = false,
  expandDisabled = false,
  generateDisabled = false,
  hint,
}: ImageDescriptionComposerProps) {
  const [uploading, setUploading] = useState(false);
  const latestReferences = useRef(references);
  const onReferencesChangeRef = useRef(onReferencesChange);
  latestReferences.current = references;
  onReferencesChangeRef.current = onReferencesChange;
  async function uploadReferences() {
    if (uploading) return;
    setUploading(true);
    try {
      const images = await unwrap(window.studio.images.uploadReferences({ projectId }));
      if (images) onReferencesChangeRef.current([...latestReferences.current, ...images]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(false);
    }
  }
  function removeReference(image: ReferenceImage) {
    const nextValue = removeReferenceMention(value, image.id);
    onReferencesChange(
      references.filter((item) => item.id !== image.id),
      nextValue,
    );
  }
  return (
    <fieldset className="image-description-composer" disabled={disabled}>
      <label className="image-description-label">画面描述</label>
      <ReferenceDescriptionEditor
        value={value}
        onChange={onChange}
        choices={referenceMentionChoices(references)}
        disabled={disabled}
      />
      {references.length > 0 && (
        <div className="image-reference-list" aria-label="已上传参考图">
          {references.map((image, index) => (
            <div className="image-reference-item" key={image.id}>
              <MediaImage fileId={image.fileId} alt={`图${index + 1}`} />
              <span>图{index + 1}</span>
              <button
                type="button"
                aria-label={`移除参考图 图${index + 1}`}
                onClick={() => removeReference(image)}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="image-description-toolbar">
        <Button
          small
          className="image-reference-upload"
          aria-label="上传参考图"
          title="上传参考图"
          disabled={disabled || uploading}
          onClick={() => void uploadReferences()}
        >
          <ImagePlus size={16} />
        </Button>
        <div className="image-description-options">
          {modelControl}
          {sizeControl}
        </div>
        <div className="image-description-actions">
          {hint}
          <Button
            small
            className="image-description-expand"
            aria-label="扩写"
            title="扩写"
            disabled={disabled || expandDisabled || expanding}
            loading={expanding}
            onClick={onExpand}
          >
            <WandSparkles size={15} />
          </Button>
          <Button
            primary
            small
            disabled={disabled || generateDisabled || expanding || generating}
            loading={generating}
            onClick={onGenerate}
          >
            {!generating && <Sparkles size={15} />}
            {generating ? '生成中…' : '生成'}
          </Button>
        </div>
      </div>
    </fieldset>
  );
}
