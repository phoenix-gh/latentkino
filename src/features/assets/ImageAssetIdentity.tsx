import { uiText } from '../../renderer/i18n/text';
import type { Asset } from '../../shared/domain';
import { ASSET_TYPE_LABELS, LIBRARY_IMAGE_TYPES } from '../../shared/asset-content';
import { Badge } from '../../components/ui/badge';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import './asset-image-creation.css';

export function ImageCreationDraftNote() {
  return (
    <p className="image-footnote">
      {uiText('编辑内容自动保存为草稿。生成时保留完整快照，确认图片后再保存为正式素材。')}
    </p>
  );
}

/** 新建与已有素材共用身份区，名称输入和生成参数始终从相同位置开始。 */
export function ImageAssetHeading({
  name,
  type,
  status,
  statusTitle,
}: {
  name: string;
  type: Asset['type'];
  status: string;
  statusTitle?: string;
}) {
  return (
    <div className="image-asset-heading">
      <h2>{name || uiText('新素材')}</h2>
      <span className="image-asset-separator" aria-hidden="true">
        |
      </span>
      <Badge variant="secondary">{uiText(ASSET_TYPE_LABELS[type])}</Badge>
      <span className="image-draft-status muted" title={statusTitle}>
        {status}
      </span>
    </div>
  );
}

export function ImageAssetFields({
  name,
  type,
  disabled,
  onNameChange,
  onTypeChange,
}: {
  name: string;
  type: Asset['type'];
  disabled: boolean;
  onNameChange: (name: string) => void;
  onTypeChange: (type: Asset['type']) => void;
}) {
  return (
    <fieldset className="image-identity-fields" disabled={disabled}>
      <Input
        aria-label={uiText('素材名称')}
        value={name}
        onChange={(event) => onNameChange(event.target.value)}
        placeholder={uiText('输入素材名称')}
      />
      <span className="image-asset-separator" aria-hidden="true">
        |
      </span>
      <NativeSelect
        aria-label={uiText('类型')}
        value={type}
        onChange={(event) => onTypeChange(event.target.value as Asset['type'])}
      >
        {LIBRARY_IMAGE_TYPES.map((type) => (
          <option key={type} value={type}>
            {uiText(ASSET_TYPE_LABELS[type])}
          </option>
        ))}
      </NativeSelect>
      <span className="image-draft-status muted">{uiText('创作草稿')}</span>
    </fieldset>
  );
}
