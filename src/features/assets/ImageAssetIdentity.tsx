import type { Asset } from '../../shared/domain';
import { Badge } from '../../components/ui/badge';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import './asset-image-creation.css';

const TYPE_LABELS = { character: '角色', scene: '场景', prop: '道具', frame: '镜头画面' };

export function ImageCreationDraftNote() {
  return (
    <p className="image-footnote">
      编辑内容自动保存为草稿。生成时保留完整快照，确认图片后再保存为正式素材。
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
      <h2>{name || '新素材'}</h2>
      <span className="image-asset-separator" aria-hidden="true">
        |
      </span>
      <Badge variant="secondary">{TYPE_LABELS[type]}</Badge>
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
        aria-label="素材名称"
        value={name}
        onChange={(event) => onNameChange(event.target.value)}
        placeholder="输入素材名称"
      />
      <span className="image-asset-separator" aria-hidden="true">
        |
      </span>
      <NativeSelect
        aria-label="类型"
        value={type}
        onChange={(event) => onTypeChange(event.target.value as Asset['type'])}
      >
        <option value="character">角色</option>
        <option value="scene">场景</option>
        <option value="prop">道具</option>
      </NativeSelect>
      <span className="image-draft-status muted">创作草稿</span>
    </fieldset>
  );
}
