/**
 * 参考素材列表区：展示已启用的可变数组绑定，以及从工作流中识别但尚未启用的输入组。
 * 启用后，提交时按实际素材数量复制加载节点并连到 {n} 槽位，导出时留下的槽位会被替换。
 */
import React from 'react';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../renderer/ui';
import type { ApiWorkflow, ListBinding } from '../../../shared/domain';
import { existingSlots, slotInputName } from '../list-bindings';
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
  template,
  listBindings,
  detected,
  onChange,
}: {
  template: ApiWorkflow;
  listBindings: ListBinding[];
  detected: ListBinding[];
  onChange: (listBindings: ListBinding[]) => void;
}) {
  const suggestions = detected.filter(
    (candidate) => !listBindings.some((binding) => sameGroup(binding, candidate)),
  );

  function updateBinding(index: number, change: Partial<ListBinding>) {
    onChange(
      listBindings.map((binding, current) =>
        current === index ? { ...binding, ...change } : binding,
      ),
    );
  }

  return (
    <section className="workflow-editor-section" aria-label="参考素材列表">
      <div className="workflow-editor-section-heading">
        <h3>参考素材列表</h3>
      </div>
      <p className="muted workflow-editor-hint">
        用于数量可变的素材输入，例如
        ref_images.ref_image_0、ref_image_1……。提交时有几份素材就生成几个槽位， 顺序即提示词中
        Picture 1、Picture 2 的顺序。
      </p>
      {!listBindings.length && !suggestions.length && (
        <p className="muted binding-list-empty">
          {Object.keys(template).length
            ? '未在工作流中识别到可变素材输入。固定数量的图片请在上方“图片输入”中按序号绑定。'
            : '导入工作流后自动识别。'}
        </p>
      )}
      {listBindings.map((binding, index) => (
        <ListBindingCard
          key={`${binding.nodeId}:${binding.inputPattern}`}
          template={template}
          binding={binding}
          onRequiredChange={(required) => updateBinding(index, { required })}
          action={
            <Button
              small
              onClick={() => onChange(listBindings.filter((_, current) => current !== index))}
            >
              停用
            </Button>
          }
        />
      ))}
      {suggestions.map((candidate) => (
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
    </section>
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
