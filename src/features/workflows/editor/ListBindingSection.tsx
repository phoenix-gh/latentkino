/**
 * 参数绑定中的参考素材列表：概览显示状态，节点详情和启停操作放在独立弹窗中。
 * 启用后，提交时按实际素材数量复制加载节点并连到 {n} 槽位，导出时留下的槽位会被替换。
 */
import React from 'react';
import { Badge } from '../../../components/ui/badge';
import { Settings2 } from 'lucide-react';
import { Button, Modal } from '../../../renderer/ui';
import type { ApiWorkflow, ListBinding, Mapping } from '../../../shared/domain';
import { existingSlots, slotInputName, LIST_SOURCE_BY_KIND } from '../list-bindings';
import { nodeDisplayName } from '../template-nodes';

const MEDIA_LABELS: Record<ListBinding['mediaKind'], string> = {
  image: '参考图',
  audio: '参考音频',
  video: '参考视频',
};

function sameGroup(left: ListBinding, right: ListBinding) {
  return left.nodeId === right.nodeId && left.inputPattern === right.inputPattern;
}

export function ListBindingSection({
  activeSource,
  setActiveSource,
  template,
  listBindings,
  detected,
  onChange,
  fixedReferenceSettings,
  fixedMappings,
}: {
  activeSource: string | null;
  setActiveSource: (source: string | null) => void;
  template: ApiWorkflow;
  listBindings: ListBinding[];
  detected: ListBinding[];
  onChange: (listBindings: ListBinding[]) => void;
  fixedReferenceSettings: React.ReactNode;
  fixedMappings: Mapping[];
}) {
  const activeKind = (Object.keys(MEDIA_LABELS) as ListBinding['mediaKind'][]).find(
    (kind) => LIST_SOURCE_BY_KIND[kind] === activeSource,
  );
  const statusId = React.useId();
  const suggestions = detected.filter(
    (candidate) => !listBindings.some((binding) => sameGroup(binding, candidate)),
  );
  const mediaKinds: ListBinding['mediaKind'][] = ['image', 'audio', 'video'];

  function updateBinding(index: number, change: Partial<ListBinding>) {
    onChange(
      listBindings.map((binding, current) =>
        current === index ? { ...binding, ...change } : binding,
      ),
    );
  }

  return (
    <>
      {mediaKinds.map((mediaKind) => {
        const label = mediaKind === 'image' ? '参考图' : `${MEDIA_LABELS[mediaKind]}列表`;
        const fixedCount =
          mediaKind === 'image'
            ? fixedMappings.filter((mapping) => mapping.nodeId && mapping.input).length
            : 0;
        const incompleteCount = mediaKind === 'image' ? fixedMappings.length - fixedCount : 0;
        const enabledCount = listBindings.filter(
          (binding) => binding.mediaKind === mediaKind,
        ).length;
        const detectedCount = suggestions.filter(
          (binding) => binding.mediaKind === mediaKind,
        ).length;
        return (
          <div className="binding-parameter" aria-label={`参数：${label}`} key={mediaKind}>
            <button
              type="button"
              className="binding-parameter-heading"
              aria-label={`设置${label}绑定`}
              aria-haspopup="dialog"
              aria-describedby={`${statusId}-${mediaKind}`}
              onClick={() => setActiveSource(LIST_SOURCE_BY_KIND[mediaKind])}
            >
              <strong>{label}</strong>
              <span className="binding-parameter-status" id={`${statusId}-${mediaKind}`}>
                <Badge
                  variant={
                    incompleteCount
                      ? 'warning'
                      : enabledCount || fixedCount
                        ? mediaKind === 'image'
                          ? 'success'
                          : 'warning'
                        : 'outline'
                  }
                >
                  {incompleteCount
                    ? '待完善'
                    : enabledCount
                      ? mediaKind === 'image'
                        ? `已启用 ${enabledCount} 项`
                        : '已启用 · 暂无来源'
                      : fixedCount
                        ? `已绑定 ${fixedCount} 项`
                        : detectedCount
                          ? '已识别，未启用'
                          : '未识别输入'}
                </Badge>
              </span>
              <span className="binding-parameter-action">
                设置
                <Settings2 size={14} aria-hidden="true" />
              </span>
            </button>
          </div>
        );
      })}
      {activeKind && (
        <Modal
          title={`${MEDIA_LABELS[activeKind]}${activeKind === 'image' ? '' : '列表'}绑定设置`}
          wide
          onClose={() => setActiveSource(null)}
        >
          <div className="binding-parameter-dialog">
            {activeKind === 'image' && <h4>列表输入（数量可变）</h4>}
            <p className="muted workflow-editor-hint">
              用于数量可变的素材输入，例如
              ref_images.ref_image_0、ref_image_1……。提交时有几份素材就生成几个槽位， 顺序即提示词中
              Picture 1、Picture 2 的顺序。
            </p>
            {![...listBindings, ...suggestions].some(
              (binding) => binding.mediaKind === activeKind,
            ) && (
              <p className="muted binding-list-empty">
                {Object.keys(template).length
                  ? `未在工作流中识别到${MEDIA_LABELS[activeKind]}列表输入。${activeKind === 'image' ? '可在下方按固定序号绑定。' : ''}`
                  : '导入工作流后自动识别。'}
              </p>
            )}
            {listBindings.map(
              (binding, index) =>
                binding.mediaKind === activeKind && (
                  <ListBindingCard
                    key={`${binding.nodeId}:${binding.inputPattern}`}
                    template={template}
                    binding={binding}
                    onRequiredChange={(required) => updateBinding(index, { required })}
                    action={
                      <Button
                        small
                        onClick={() =>
                          onChange(listBindings.filter((_, current) => current !== index))
                        }
                      >
                        停用
                      </Button>
                    }
                  />
                ),
            )}
            {suggestions
              .filter((candidate) => candidate.mediaKind === activeKind)
              .map((candidate) => (
                <ListBindingCard
                  key={`${candidate.nodeId}:${candidate.inputPattern}`}
                  template={template}
                  binding={candidate}
                  suggested
                  action={
                    <Button small primary onClick={() => onChange([...listBindings, candidate])}>
                      启用列表绑定
                    </Button>
                  }
                />
              ))}
            {activeKind === 'image' && (
              <section aria-label="固定序号输入">
                <h4>固定序号输入</h4>
                {fixedReferenceSettings}
              </section>
            )}
          </div>
          <div className="modal-actions binding-parameter-dialog-actions">
            <span className="muted">更改将随工作流一并保存</span>
            <Button primary onClick={() => setActiveSource(null)}>
              完成
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

function ListBindingCard({
  template,
  binding,
  suggested = false,
  action,
  onRequiredChange,
}: {
  template: ApiWorkflow;
  binding: ListBinding;
  suggested?: boolean;
  action: React.ReactNode;
  onRequiredChange?: (required: boolean) => void;
}) {
  const label = MEDIA_LABELS[binding.mediaKind];
  const slotCount = existingSlots(template, binding).length;
  const firstSlot = slotInputName(binding, 0);
  const supported = binding.mediaKind === 'image';

  return (
    <div className="list-binding-card" aria-label={`${label}列表：${binding.nodeId}`}>
      <div className="list-binding-heading">
        <strong>{label}列表</strong>
        {suggested ? (
          <Badge variant="outline">已识别，未启用</Badge>
        ) : (
          <Badge variant="success">已启用</Badge>
        )}
        {!supported && <Badge variant="warning">暂无素材来源</Badge>}
        <span className="list-binding-action">{action}</span>
      </div>
      <dl className="list-binding-details">
        <dt>写入节点</dt>
        <dd>{nodeDisplayName(template, binding.nodeId)}</dd>
        <dt>槽位输入</dt>
        <dd>
          <code>{binding.inputPattern}</code>（从 <code>{firstSlot}</code> 开始，导出时含{' '}
          {slotCount} 个）
        </dd>
        <dt>加载节点模板</dt>
        <dd>
          {nodeDisplayName(template, binding.loader.nodeId)} → <code>{binding.loader.input}</code>
        </dd>
      </dl>
      {!supported && <p className="muted">应用暂不提供{label}素材，提交时会清空这些槽位。</p>}
      {onRequiredChange && (
        <label className="check-row">
          <input
            type="checkbox"
            checked={binding.required ?? false}
            onChange={(event) => onRequiredChange(event.target.checked)}
          />
          至少需要一份{label}
        </label>
      )}
    </div>
  );
}
