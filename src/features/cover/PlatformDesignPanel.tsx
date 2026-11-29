/**
 * 左侧栏（纯图片提示词工作区，参考素材区内置于提示词卡片顶部）：
 * - 头部：封面生图提示词 + 平台与画幅 + 「AI 设计」弹窗入口；
 * - 参考素材区：已选参考图卡片（完整显示原图不裁切，素材名贴底贴边，点击放大查看大图，右上角 × 移除）+ 虚线「+ 添加参考素材」占位块；
 * - 主体编辑区：大号 Tiptap 提示词框（支持 @ 引用参考素材）+ 单行底部工具栏（生图模型 + AI 生成封面）；
 * - 底部一行（有封面时出现）：基于当前成品封面局部微调重绘。
 */
import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { Plus, RefreshCw, Sparkles, WandSparkles, X } from 'lucide-react';
import { Button, Modal, mediaUrl } from '../../renderer/ui';
import { ImageViewer } from '../../renderer/ImageViewer';
import { Input } from '../../components/ui/input';
import type { ImageGenerationTarget, Settings } from '../../shared/domain';
import { imageModelChoices } from '../../shared/image-generation';
import {
  COVER_PLATFORMS,
  type CoverDesignPreset,
  type CoverPlatformId,
  type CoverPlatformPlan,
} from '../../shared/cover';
import { ReferenceDescriptionEditor } from '../assets/ReferenceDescriptionEditor';
import { coverReferenceMentionChoices, type CoverReferenceItem } from './cover-references';

function serializeImageTarget(target: ImageGenerationTarget | undefined): string {
  if (!target) return '';
  if (target.source === 'workflow') return `workflow:${target.workflowId}`;
  return `openai:${JSON.stringify([target.modelRef.providerId, target.modelRef.modelId])}`;
}

function parseImageTarget(value: string): ImageGenerationTarget | undefined {
  if (!value) return undefined;
  if (value.startsWith('workflow:')) {
    return { source: 'workflow', workflowId: value.slice('workflow:'.length) };
  }
  if (value.startsWith('openai:')) {
    const [providerId, modelId] = JSON.parse(value.slice('openai:'.length)) as [string, string];
    return { source: 'openai', modelRef: { providerId, modelId } };
  }
  return undefined;
}

export function PlatformDesignPanel(props: {
  platform: CoverPlatformId;
  plan: CoverPlatformPlan;
  activePreset: CoverDesignPreset;
  promptValue: string;
  references: CoverReferenceItem[];
  settings?: Settings;
  imageTarget?: ImageGenerationTarget;
  hasCoverImage: boolean;
  busy: boolean;
  pending: string;
  generating: boolean;
  generateError?: string;
  onOpenDesignDialog: () => void;
  onChangeImageTarget: (target: ImageGenerationTarget | undefined) => void;
  onUpdatePlan: (patch: Partial<CoverPlatformPlan>, group?: string) => void;
  onOpenReferencePicker: () => void;
  onRemoveReference: (item: CoverReferenceItem) => void;
  onGenerateImage: () => void;
  onRefineImage: (instruction: string) => void;
}) {
  const [refineText, setRefineText] = useState('');
  const [zoomItem, setZoomItem] = useState<CoverReferenceItem | undefined>();

  const { platform, plan, busy, pending } = props;
  const spec = COVER_PLATFORMS[platform];
  const aspectRatio = plan.aspectRatio;
  const apiModels = props.settings ? imageModelChoices(props.settings) : [];
  const workflows =
    props.settings?.workflows.filter(
      (workflow) => workflow.enabled && workflow.outputType === 'image',
    ) ?? [];
  const mentionChoices = coverReferenceMentionChoices(props.references);
  const designing = pending === 'design-all' || pending === 'design-layout';

  function submitRefine() {
    const trimmed = refineText.trim();
    if (!trimmed) return;
    props.onRefineImage(trimmed);
    setRefineText('');
  }

  return (
    <div className="cover-prompt-sidebar">
      <fieldset className="cover-composer" disabled={busy && !props.generating}>
        <div className="cover-composer-head">
          <div className="cover-composer-title">
            <label>{uiText('封面生图提示词')}</label>
            <span className="cover-platform-pill">
              {uiText(spec.label)} · {aspectRatio}
            </span>
          </div>
          <Button
            small
            loading={designing}
            disabled={busy}
            title={uiText(
              '选择或编辑封面设计预设提示词，由 AI 生成封面生图提示词与合规文案（当前预设：{0}）',
              uiText(props.activePreset.name),
            )}
            onClick={props.onOpenDesignDialog}
          >
            <WandSparkles size={14} />
            {uiText('AI 设计')}
          </Button>
        </div>

        <div className="cover-references-strip" aria-label={uiText('封面参考素材')}>
          {props.references.map((item, index) => (
            <div className="cover-reference-card" key={item.id}>
              <button
                type="button"
                className="cover-reference-preview"
                aria-label={uiText('查看大图 {0}', item.label)}
                aria-haspopup="dialog"
                title={uiText('点击放大查看 {0}', item.label)}
                onClick={() => setZoomItem(item)}
              >
                <img src={mediaUrl(item.fileId)} alt={item.label} />
              </button>
              <span className="cover-reference-order">{uiText('图{0}', index + 1)}</span>
              <span className="cover-reference-name" title={item.label}>
                {item.label}
                {item.versionNumber && item.versionNumber > 0 ? (
                  <small> v{item.versionNumber}</small>
                ) : null}
              </span>
              <button
                type="button"
                className="cover-reference-remove"
                aria-label={uiText('移除参考图 {0}', item.label)}
                disabled={busy}
                onClick={() => props.onRemoveReference(item)}
              >
                <X size={13} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="cover-reference-add"
            aria-label={uiText('添加参考素材')}
            title={uiText('从项目素材库选择或本地上传参考图（可在提示词中输入 @ 引用）')}
            disabled={busy}
            onClick={props.onOpenReferencePicker}
          >
            <Plus size={18} />
            <span>{uiText('添加参考素材')}</span>
          </button>
        </div>

        <ReferenceDescriptionEditor
          value={props.promptValue}
          onChange={(nextValue) => props.onUpdatePlan({ imagePrompt: nextValue }, 'image-prompt')}
          choices={mentionChoices}
          disabled={busy && !props.generating}
          label={uiText('封面生图提示词')}
          placeholder={uiText(
            '点右上角「AI 设计」选择预设并由大模型生成完整海报提示词，或直接编辑画面与文字；输入 @ 可引用上方参考素材…',
          )}
          emptyHint={uiText('点上方「添加参考素材」选择项目素材或本地上传后，输入 @ 引用')}
          menuLabel={uiText('选择引用素材')}
        />

        <div className="cover-composer-toolbar">
          <select
            className="cover-model-select"
            aria-label={uiText('生图模型')}
            value={serializeImageTarget(props.imageTarget)}
            disabled={busy || props.generating}
            onChange={(event) => props.onChangeImageTarget(parseImageTarget(event.target.value))}
          >
            <option value="">{uiText('默认模型')}</option>
            {apiModels.map((choice) => {
              const value = `openai:${JSON.stringify([choice.provider.id, choice.model.id])}`;
              return (
                <option key={value} value={value}>
                  {choice.provider.name} · {choice.model.name || choice.model.model}
                </option>
              );
            })}
            {workflows.map((workflow) => {
              const value = `workflow:${workflow.id}`;
              return (
                <option key={value} value={value}>
                  ComfyUI · {workflow.name}
                </option>
              );
            })}
          </select>

          <span
            title={
              props.generateError ??
              (!props.promptValue.trim() ? uiText('请先生成或填写封面生图提示词。') : undefined)
            }
          >
            <Button
              small
              primary
              loading={pending === 'image' || props.generating}
              disabled={busy || props.generating || !props.promptValue.trim()}
              onClick={props.onGenerateImage}
            >
              <Sparkles size={14} />
              {uiText('AI 生成封面')}
            </Button>
          </span>
        </div>
      </fieldset>

      {props.hasCoverImage && (
        <div className="cover-refine-bar">
          <Input
            aria-label={uiText('微调重绘要求')}
            value={refineText}
            disabled={busy || props.generating}
            placeholder={uiText('基于当前封面局部微调，如：把角标改成第11集、文字再亮一点…')}
            onChange={(event) => setRefineText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submitRefine();
              }
            }}
          />
          <Button
            small
            loading={pending === 'refine'}
            disabled={busy || props.generating || !refineText.trim()}
            onClick={submitRefine}
          >
            <RefreshCw size={13} />
            {uiText('微调重绘')}
          </Button>
        </div>
      )}

      {zoomItem && (
        <Modal
          title={uiText('素材预览：{0}', zoomItem.label)}
          wide
          onClose={() => setZoomItem(undefined)}
        >
          <ImageViewer src={mediaUrl(zoomItem.fileId)} alt={zoomItem.label} />
        </Modal>
      )}
    </div>
  );
}
