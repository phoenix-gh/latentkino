/**
 * 参数绑定区：按统一参数逐项列出，每项下面是它写入的节点输入。
 * 状态徽标固定在每项标题行，缺少当前生成方式所需的绑定时直接在该项标出，不另插提示行。
 */
import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Input } from '../../../components/ui/input';
import { NativeSelect } from '../../../components/ui/native-select';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../renderer/ui';
import type { ApiWorkflow, Mapping, VideoResolution, Workflow } from '../../../shared/domain';
import { VIDEO_RESOLUTIONS } from '../../../shared/video-resolution';
import { BINDING_SOURCE_INFO, modesRequiring, type BindingSourceInfo } from '../binding-rules';
import { nodeDisplayName } from '../template-nodes';

const GROUPS: { key: BindingSourceInfo['group']; title: string }[] = [
  { key: 'content', title: '内容' },
  { key: 'spec', title: '画面与时长' },
  { key: 'image', title: '图片输入（固定槽位）' },
  { key: 'advanced', title: '其他' },
];

type ParameterBindingSectionProps = {
  template: ApiWorkflow;
  draft: Pick<Workflow, 'outputType' | 'modes' | 'mappings' | 'listBindings'>;
  onMappingsChange: (mappings: Mapping[]) => void;
  toolbar: React.ReactNode;
};

export function ParameterBindingSection({
  template,
  draft,
  onMappingsChange,
  toolbar,
}: ParameterBindingSectionProps) {
  // 只有含标量输入的节点可作为目标；连线输入由其他节点提供，写入会破坏工作流结构。
  const bindableNodes = Object.entries(template).filter(([, node]) =>
    Object.values(node.inputs ?? {}).some((value) => !isNodeLink(value)),
  );

  function addTarget(source: string) {
    onMappingsChange([
      ...draft.mappings,
      { source, nodeId: '', input: '', required: false, transform: 'identity' },
    ]);
  }

  function updateTarget(index: number, change: Partial<Mapping>) {
    onMappingsChange(
      draft.mappings.map((mapping, current) =>
        current === index ? { ...mapping, ...change } : mapping,
      ),
    );
  }

  function removeTarget(index: number) {
    onMappingsChange(draft.mappings.filter((_, current) => current !== index));
  }

  return (
    <section className="workflow-editor-section" aria-label="参数绑定">
      <div className="workflow-editor-section-heading">
        <h3>参数绑定</h3>
        {toolbar}
      </div>
      <p className="muted workflow-editor-hint">
        每个统一参数可写入一个或多个节点输入；未绑定的参数保持工作流原值。比例默认传入 16:9
        这样的文本，节点要求其他写法时选择“比例值映射”。
      </p>
      {GROUPS.map((group) => (
        <div className="binding-group" key={group.key}>
          <h4>{group.title}</h4>
          <div className="binding-group-items">
            {BINDING_SOURCE_INFO.filter((info) => info.group === group.key).map((info) => (
              <ParameterBlock
                key={info.source}
                info={info}
                template={template}
                bindableNodes={bindableNodes}
                draft={draft}
                onAdd={() => addTarget(info.source)}
                onUpdate={updateTarget}
                onRemove={removeTarget}
              />
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

function ParameterBlock({
  info,
  template,
  bindableNodes,
  draft,
  onAdd,
  onUpdate,
  onRemove,
}: {
  info: BindingSourceInfo;
  template: ApiWorkflow;
  bindableNodes: [string, ApiWorkflow[string]][];
  draft: ParameterBindingSectionProps['draft'];
  onAdd: () => void;
  onUpdate: (index: number, change: Partial<Mapping>) => void;
  onRemove: (index: number) => void;
}) {
  const targets = draft.mappings
    .map((mapping, index) => ({ mapping, index }))
    .filter(({ mapping }) => mapping.source === info.source);
  const completeCount = targets.filter(({ mapping }) => mapping.nodeId && mapping.input).length;
  const requiredBy = modesRequiring(draft, info.source);
  const coveredByList = (draft.listBindings ?? []).some(
    (binding) => binding.source === info.source,
  );

  return (
    <div
      className={targets.length ? 'binding-parameter has-targets' : 'binding-parameter'}
      aria-label={`参数：${info.label}`}
    >
      <div className="binding-parameter-heading">
        <div>
          <strong>{info.label}</strong>
          <span className="muted">{info.hint}</span>
        </div>
        <BindingStatus
          targetCount={targets.length}
          completeCount={completeCount}
          coveredByList={coveredByList}
          requiredBy={requiredBy}
        />
        <Button small disabled={!bindableNodes.length} onClick={onAdd}>
          <Plus size={14} />
          添加目标
        </Button>
      </div>
      {targets.map(({ mapping, index }, order) => (
        <MappingTargetRow
          key={index}
          label={`${info.label} 目标 ${order + 1}`}
          mapping={mapping}
          template={template}
          bindableNodes={bindableNodes}
          onChange={(change) => onUpdate(index, change)}
          onRemove={() => onRemove(index)}
        />
      ))}
    </div>
  );
}

function BindingStatus({
  targetCount,
  completeCount,
  coveredByList,
  requiredBy,
}: {
  targetCount: number;
  completeCount: number;
  coveredByList: boolean;
  requiredBy: string[];
}) {
  if (coveredByList) return <Badge variant="success">由参考素材列表提供</Badge>;
  if (completeCount) return <Badge variant="success">已绑定 {completeCount} 项</Badge>;
  if (targetCount) return <Badge variant="outline">待选择节点输入</Badge>;
  if (requiredBy.length)
    return <Badge variant="warning">未绑定 · {requiredBy.join('、')} 需要</Badge>;
  return <Badge variant="outline">未绑定</Badge>;
}

function isNodeLink(value: unknown): value is [string, number] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string';
}

/** 输入下拉同时显示当前值，方便区分标量输入与节点连线。 */
function describeInput(value: unknown) {
  if (isNodeLink(value)) return `← 节点 ${value[0]}`;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return `= ${text.length > 24 ? text.slice(0, 24) + '…' : text}`;
}

function MappingTargetRow({
  label,
  mapping,
  template,
  bindableNodes,
  onChange,
  onRemove,
}: {
  label: string;
  mapping: Mapping;
  template: ApiWorkflow;
  bindableNodes: [string, ApiWorkflow[string]][];
  onChange: (change: Partial<Mapping>) => void;
  onRemove: () => void;
}) {
  const nodeInputs = template[mapping.nodeId]?.inputs ?? {};
  const nodeMissing = !!mapping.nodeId && !template[mapping.nodeId];
  const supportsAspectMap = mapping.source === 'aspectRatio';
  const supportsFrames = mapping.source === 'durationSeconds';
  const supportsResolutionMap = mapping.source === 'resolution';
  const numericInput = typeof nodeInputs[mapping.input] === 'number';

  /** 切换转换方式时保留已填写的档位，不推测工作流支持哪些分辨率。 */
  function changeTransform(transform: Mapping['transform']) {
    onChange({ transform });
  }

  function selectNode(nodeId: string) {
    const firstScalar = Object.entries(template[nodeId]?.inputs ?? {}).find(
      ([, value]) => !isNodeLink(value),
    );
    onChange({ nodeId, input: firstScalar?.[0] ?? '' });
  }

  return (
    <div className="binding-target">
      <div className="binding-target-fields">
        <NativeSelect
          aria-label={`${label} 节点`}
          value={mapping.nodeId}
          onChange={(event) => selectNode(event.target.value)}
        >
          <option value="">选择节点</option>
          {nodeMissing && (
            <option value={mapping.nodeId}>{nodeDisplayName(template, mapping.nodeId)}</option>
          )}
          {bindableNodes.map(([nodeId]) => (
            <option key={nodeId} value={nodeId}>
              {nodeDisplayName(template, nodeId)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label={`${label} 输入`}
          disabled={!mapping.nodeId || nodeMissing}
          value={mapping.input}
          onChange={(event) => onChange({ input: event.target.value })}
        >
          <option value="">选择输入</option>
          {Object.entries(nodeInputs).map(([input, value]) => (
            <option
              key={input}
              value={input}
              disabled={isNodeLink(value) && input !== mapping.input}
            >
              {input} {describeInput(value)}
            </option>
          ))}
        </NativeSelect>
        {(supportsAspectMap || supportsFrames || supportsResolutionMap) && (
          <NativeSelect
            aria-label={`${label} 转换`}
            value={mapping.transform ?? 'identity'}
            onChange={(event) => changeTransform(event.target.value as Mapping['transform'])}
          >
            <option value="identity">直接写入</option>
            {supportsAspectMap && <option value="aspectRatioMap">比例值映射</option>}
            {supportsFrames && <option value="secondsToFrames">秒 → 帧数</option>}
            {supportsResolutionMap && <option value="resolutionMap">分辨率映射</option>}
          </NativeSelect>
        )}
        {mapping.source === 'referenceImages' && (
          <label className="binding-inline-field">
            第
            <Input
              aria-label={`${label} 参考图序号`}
              type="number"
              min={1}
              value={(mapping.referenceIndex ?? 0) + 1}
              onChange={(event) =>
                onChange({ referenceIndex: Math.max(0, Number(event.target.value) - 1) })
              }
            />
            张
          </label>
        )}
        <label className="check-row binding-required">
          <input
            type="checkbox"
            checked={mapping.required ?? false}
            onChange={(event) => onChange({ required: event.target.checked })}
          />
          必填
        </label>
        <button className="icon-button" aria-label={`移除${label}`} onClick={onRemove}>
          <Trash2 size={15} />
        </button>
      </div>
      {mapping.transform === 'secondsToFrames' && (
        <FrameOptions label={label} mapping={mapping} onChange={onChange} />
      )}
      {mapping.transform === 'aspectRatioMap' && (
        <AspectRatioValues label={label} mapping={mapping} onChange={onChange} />
      )}
      {mapping.transform === 'resolutionMap' && (
        <ResolutionValues
          label={label}
          mapping={mapping}
          numericInput={numericInput}
          onChange={onChange}
        />
      )}
    </div>
  );
}

/**
 * 分辨率映射：每个档位一行，填工作流实际接收的值（如 megapixels）。
 * 留空表示此工作流不支持该档位，选到这个档位时提交会被拦下并提示。
 * 值的类型跟随节点输入当前的类型，避免把数字写成文本让节点校验失败。
 */
function ResolutionValues({
  label,
  mapping,
  numericInput,
  onChange,
}: {
  label: string;
  mapping: Mapping;
  numericInput: boolean;
  onChange: (change: Partial<Mapping>) => void;
}) {
  const rows = mapping.resolutionValues ?? [];

  function valueText(resolution: VideoResolution) {
    const row = rows.find((item) => item.resolution === resolution);
    return row === undefined ? '' : String(row.value);
  }

  function changeValue(resolution: VideoResolution, text: string) {
    const others = rows.filter((item) => item.resolution !== resolution);
    const trimmed = text.trim();
    const nextRows = trimmed
      ? [...others, { resolution, value: numericInput ? Number(trimmed) : trimmed }]
      : others;
    // 按档位顺序保存，方便阅读和比较。
    const ordered = VIDEO_RESOLUTIONS.flatMap((item) =>
      nextRows.filter((row) => row.resolution === item.value),
    );
    onChange({ resolutionValues: ordered });
  }

  return (
    <div className="binding-transform binding-resolution-values">
      <p className="muted">只填写工作流支持的档位及对应值，留空表示不支持。</p>
      {VIDEO_RESOLUTIONS.map((item) => (
        <label className="binding-inline-field" key={item.value}>
          <span className="binding-resolution-label">{item.label}</span>
          <Input
            aria-label={`${label} ${item.label} 工作流值`}
            type={numericInput ? 'number' : 'text'}
            step="any"
            value={valueText(item.value)}
            onChange={(event) => changeValue(item.value, event.target.value)}
          />
        </label>
      ))}
    </div>
  );
}

function FrameOptions({
  label,
  mapping,
  onChange,
}: {
  label: string;
  mapping: Mapping;
  onChange: (change: Partial<Mapping>) => void;
}) {
  return (
    <div className="binding-transform">
      <label className="binding-inline-field">
        帧数倍数
        <Input
          aria-label={`${label} 帧数倍数`}
          type="number"
          min={1}
          value={mapping.multiplier ?? 1}
          onChange={(event) => onChange({ multiplier: Number(event.target.value) })}
        />
      </label>
      <label className="binding-inline-field">
        偏移
        <Input
          aria-label={`${label} 偏移`}
          type="number"
          value={mapping.offset ?? 0}
          onChange={(event) => onChange({ offset: Number(event.target.value) })}
        />
      </label>
    </div>
  );
}

/** 比例值映射：视频比例 → 工作流实际接收的值；文本原样传入，数字按数值传入。 */
function AspectRatioValues({
  label,
  mapping,
  onChange,
}: {
  label: string;
  mapping: Mapping;
  onChange: (change: Partial<Mapping>) => void;
}) {
  const rows = mapping.aspectRatioValues ?? [];

  function updateRow(rowIndex: number, change: Partial<(typeof rows)[number]>) {
    onChange({
      aspectRatioValues: rows.map((row, current) =>
        current === rowIndex ? { ...row, ...change } : row,
      ),
    });
  }

  function parseValue(previous: string | number, text: string) {
    if (typeof previous !== 'number') return text;
    return text === '' ? NaN : Number(text);
  }

  return (
    <div className="binding-transform binding-aspect-values">
      <p className="muted">未配置的比例会阻止提交。</p>
      {rows.map((row, rowIndex) => (
        <div className="row" key={rowIndex}>
          <Input
            aria-label={`${label} 比例 ${rowIndex + 1}`}
            placeholder="16:9"
            value={row.ratio}
            onChange={(event) => updateRow(rowIndex, { ratio: event.target.value.trim() })}
          />
          <NativeSelect
            aria-label={`${label} 值类型 ${rowIndex + 1}`}
            value={typeof row.value}
            onChange={(event) =>
              updateRow(rowIndex, {
                value: event.target.value === 'number' ? 0 : String(row.value),
              })
            }
          >
            <option value="string">文本</option>
            <option value="number">数字</option>
          </NativeSelect>
          <Input
            aria-label={`${label} 工作流值 ${rowIndex + 1}`}
            placeholder="工作流实际接收值"
            type={typeof row.value === 'number' ? 'number' : 'text'}
            value={row.value}
            onChange={(event) =>
              updateRow(rowIndex, { value: parseValue(row.value, event.target.value) })
            }
          />
          <Button
            small
            onClick={() =>
              onChange({ aspectRatioValues: rows.filter((_, current) => current !== rowIndex) })
            }
          >
            移除比例
          </Button>
        </div>
      ))}
      <Button
        small
        onClick={() => onChange({ aspectRatioValues: [...rows, { ratio: '', value: '' }] })}
      >
        添加比例映射
      </Button>
    </div>
  );
}
