/**
 * 参数绑定区：概览只展示系统参数与状态，具体设置在独立弹窗中编辑，避免列表跳动。
 * 弹窗直接编辑工作流草稿，关闭后保留修改，最终随工作流一起保存或取消。
 */
import { uiText } from '../../../renderer/i18n/text';
import React from 'react';
import { Settings2, Plus, Trash2 } from 'lucide-react';
import { Input } from '../../../components/ui/input';
import { NativeSelect } from '../../../components/ui/native-select';
import { Badge } from '../../../components/ui/badge';
import { Button, Modal } from '../../../renderer/ui';
import type { ApiWorkflow, Mapping, VideoResolution, Workflow } from '../../../shared/domain';
import { VIDEO_RESOLUTIONS } from '../../../shared/video-resolution';
import { BINDING_SOURCE_INFO, modesRequiring, type BindingSourceInfo } from '../binding-rules';
import { nodeDisplayName } from '../template-nodes';
import {
  DEFAULT_ASPECT_RATIO_VALUES,
  withDefaultAspectRatioValues,
} from '../aspect-ratio-defaults';

const GROUPS: { key: BindingSourceInfo['group']; title: string }[] = [
  { key: 'content', title: '内容' },
  { key: 'spec', title: '画面与时长' },
  { key: 'image', title: '参考素材' },
  { key: 'advanced', title: '其他' },
];

type ParameterBindingSectionProps = {
  activeSource: string | null;
  setActiveSource: (source: string | null) => void;
  template: ApiWorkflow;
  draft: Pick<Workflow, 'outputType' | 'modes' | 'mappings' | 'listBindings'>;
  onMappingsChange: (mappings: Mapping[]) => void;
  toolbar: React.ReactNode;
  children?: (fixedReferenceSettings: React.ReactNode) => React.ReactNode;
};

export function ParameterBindingSection({
  activeSource,
  setActiveSource,
  template,
  draft,
  onMappingsChange,
  toolbar,
  children,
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
    <section className="workflow-editor-section" aria-label={uiText('参数绑定')}>
      <div className="workflow-editor-section-heading">
        <h3>{uiText('参数绑定')}</h3>
        {toolbar}
      </div>
      <p className="muted workflow-editor-hint">
        {uiText('以下是系统可提供的参数，点击参数设置绑定；同一参数可写入多个节点输入。')}
      </p>
      {GROUPS.map((group) => (
        <div className="binding-group" key={group.key} aria-label={uiText(group.title)}>
          <h4>{uiText(group.title)}</h4>
          <div className="binding-group-items">
            {BINDING_SOURCE_INFO.filter(
              (info) =>
                info.group === group.key && (!children || info.source !== 'referenceImages'),
            ).map((info) => (
              <ParameterBlock
                key={info.source}
                info={info}
                template={template}
                bindableNodes={bindableNodes}
                draft={draft}
                open={activeSource === info.source}
                onOpen={() => setActiveSource(info.source)}
                onClose={() => setActiveSource(null)}
                onAdd={() => addTarget(info.source)}
                onUpdate={updateTarget}
                onRemove={removeTarget}
              />
            ))}
            {group.key === 'image' &&
              children?.(
                <ParameterBlock
                  info={BINDING_SOURCE_INFO.find((info) => info.source === 'referenceImages')!}
                  template={template}
                  bindableNodes={bindableNodes}
                  draft={draft}
                  embedded
                  open={false}
                  onOpen={() => {}}
                  onClose={() => {}}
                  onAdd={() => addTarget('referenceImages')}
                  onUpdate={updateTarget}
                  onRemove={removeTarget}
                />,
              )}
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
  open,
  onOpen,
  onClose,
  onAdd,
  onUpdate,
  onRemove,
  embedded = false,
}: {
  info: BindingSourceInfo;
  embedded?: boolean;
  template: ApiWorkflow;
  bindableNodes: [string, ApiWorkflow[string]][];
  draft: ParameterBindingSectionProps['draft'];
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onAdd: () => void;
  onUpdate: (index: number, change: Partial<Mapping>) => void;
  onRemove: (index: number) => void;
}) {
  const statusId = React.useId();
  const targets = draft.mappings
    .map((mapping, index) => ({ mapping, index }))
    .filter(({ mapping }) => mapping.source === info.source);
  const completeCount = targets.filter(({ mapping }) => mapping.nodeId && mapping.input).length;
  const requiredBy = modesRequiring(draft, info.source);
  const coveredByList = (draft.listBindings ?? []).some(
    (binding) => binding.source === info.source,
  );
  const bindingStatus = (
    <BindingStatus
      targetCount={targets.length}
      completeCount={completeCount}
      coveredByList={coveredByList}
      requiredBy={requiredBy}
    />
  );

  const targetEditor = (
    <div className="binding-parameter-dialog">
      <div className="binding-parameter-toolbar">
        <p className="muted workflow-editor-hint">
          {uiText(info.hint)}
          {info.source === 'aspectRatio' && uiText('；节点要求其他写法时选择“比例值映射”。')}
        </p>
        <Button small disabled={!bindableNodes.length} onClick={onAdd}>
          <Plus size={14} />
          {uiText('添加目标')}
        </Button>
      </div>
      {!targets.length && (
        <p className="muted workflow-editor-hint">
          {bindableNodes.length
            ? uiText('点击“添加目标”选择接收此参数的节点和输入。')
            : uiText('请先导入含可绑定输入的 API 格式工作流。')}
        </p>
      )}
      {targets.map(({ mapping, index }, order) => (
        <MappingTargetRow
          key={index}
          label={uiText('{0} 目标 {1}', uiText(info.label), order + 1)}
          mapping={mapping}
          template={template}
          bindableNodes={bindableNodes}
          onChange={(change) => onUpdate(index, change)}
          onRemove={() => onRemove(index)}
        />
      ))}
    </div>
  );
  if (embedded) return targetEditor;

  return (
    <div className="binding-parameter" aria-label={uiText('参数：{0}', uiText(info.label))}>
      <button
        type="button"
        className="binding-parameter-heading"
        aria-label={uiText('设置{0}绑定', uiText(info.label))}
        aria-describedby={statusId}
        aria-haspopup="dialog"
        onClick={onOpen}
      >
        <strong title={uiText(info.hint)}>{uiText(info.label)}</strong>
        <span className="binding-parameter-status" id={statusId}>
          {bindingStatus}
        </span>
        <span className="binding-parameter-action">
          {uiText('设置')}
          <Settings2 size={14} aria-hidden="true" />
        </span>
      </button>
      {open && (
        <Modal title={uiText('{0}绑定设置', uiText(info.label))} wide onClose={onClose}>
          {targetEditor}
          <div className="modal-actions binding-parameter-dialog-actions">
            {bindingStatus}
            <span className="muted">{uiText('更改将随工作流一并保存')}</span>
            <Button primary onClick={onClose}>
              {uiText('完成')}
            </Button>
          </div>
        </Modal>
      )}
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
  if (targetCount > completeCount)
    return (
      <Badge variant="warning">{uiText('待完善 · {0} 项', targetCount - completeCount)}</Badge>
    );
  if (coveredByList) return <Badge variant="success">{uiText('由参考素材列表提供')}</Badge>;
  if (completeCount)
    return <Badge variant="success">{uiText('已绑定 {0} 项', completeCount)}</Badge>;
  if (requiredBy.length)
    return (
      <Badge variant="warning" title={uiText('{0} 需要此参数', requiredBy.join('、'))}>
        {uiText('未绑定 · 必需')}
      </Badge>
    );
  return <Badge variant="outline">{uiText('未绑定')}</Badge>;
}

function isNodeLink(value: unknown): value is [string, number] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string';
}

/** 输入下拉同时显示当前值，方便区分标量输入与节点连线。 */
function describeInput(value: unknown) {
  if (isNodeLink(value)) return uiText('← 节点 {0}', value[0]);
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
  const supportsDefaultAspectValues = typeof nodeInputs[mapping.input] === 'string';

  /** 仅为首次启用的文本比例映射填入默认表；切换方式不得覆盖已编辑的映射。 */
  function changeTransform(transform: Mapping['transform']) {
    const initializeAspectValues =
      transform === 'aspectRatioMap' &&
      supportsDefaultAspectValues &&
      !mapping.aspectRatioValues?.length;
    onChange({
      transform,
      ...(initializeAspectValues ? { aspectRatioValues: withDefaultAspectRatioValues([]) } : {}),
    });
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
          aria-label={uiText('{0} 节点', uiText(label))}
          value={mapping.nodeId}
          onChange={(event) => selectNode(event.target.value)}
        >
          <option value="">{uiText('选择节点')}</option>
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
          aria-label={uiText('{0} 输入', uiText(label))}
          disabled={!mapping.nodeId || nodeMissing}
          value={mapping.input}
          onChange={(event) => onChange({ input: event.target.value })}
        >
          <option value="">{uiText('选择输入')}</option>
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
            aria-label={uiText('{0} 转换', uiText(label))}
            value={mapping.transform ?? 'identity'}
            onChange={(event) => changeTransform(event.target.value as Mapping['transform'])}
          >
            <option value="identity">{uiText('直接写入')}</option>
            {supportsAspectMap && <option value="aspectRatioMap">{uiText('比例值映射')}</option>}
            {supportsFrames && <option value="secondsToFrames">{uiText('秒 → 帧数')}</option>}
            {supportsResolutionMap && <option value="resolutionMap">{uiText('分辨率映射')}</option>}
          </NativeSelect>
        )}
        {mapping.source === 'referenceImages' && (
          <label className="binding-inline-field">
            {uiText('第')}
            <Input
              aria-label={uiText('{0} 参考图序号', uiText(label))}
              type="number"
              min={1}
              value={(mapping.referenceIndex ?? 0) + 1}
              onChange={(event) =>
                onChange({ referenceIndex: Math.max(0, Number(event.target.value) - 1) })
              }
            />
            {uiText('张')}
          </label>
        )}
        <label className="check-row binding-required">
          <input
            type="checkbox"
            checked={mapping.required ?? false}
            onChange={(event) => onChange({ required: event.target.checked })}
          />
          {uiText('必填')}
        </label>
        <button
          className="icon-button"
          aria-label={uiText('移除{0}', uiText(label))}
          onClick={onRemove}
        >
          <Trash2 size={15} />
        </button>
      </div>
      {mapping.transform === 'secondsToFrames' && (
        <FrameOptions label={uiText(label)} mapping={mapping} onChange={onChange} />
      )}
      {mapping.transform === 'aspectRatioMap' && (
        <AspectRatioValues
          label={uiText(label)}
          mapping={mapping}
          numericInput={numericInput}
          supportsDefaults={supportsDefaultAspectValues}
          onChange={onChange}
        />
      )}
      {mapping.transform === 'resolutionMap' && (
        <ResolutionValues
          label={uiText(label)}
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
      <p className="muted">{uiText('只填写工作流支持的档位及对应值，留空表示不支持。')}</p>
      {VIDEO_RESOLUTIONS.map((item) => (
        <label className="binding-inline-field" key={item.value}>
          <span className="binding-resolution-label">{uiText(item.label)}</span>
          <Input
            aria-label={uiText('{0} {1} 工作流值', uiText(label), uiText(item.label))}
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
        {uiText('帧数倍数')}
        <Input
          aria-label={uiText('{0} 帧数倍数', uiText(label))}
          type="number"
          min={1}
          value={mapping.multiplier ?? 1}
          onChange={(event) => onChange({ multiplier: Number(event.target.value) })}
        />
      </label>
      <label className="binding-inline-field">
        {uiText('偏移')}
        <Input
          aria-label={uiText('{0} 偏移', uiText(label))}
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
  numericInput,
  supportsDefaults,
  onChange,
}: {
  label: string;
  mapping: Mapping;
  numericInput: boolean;
  supportsDefaults: boolean;
  onChange: (change: Partial<Mapping>) => void;
}) {
  const ratioSuggestionsId = React.useId();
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
      <div className="binding-aspect-toolbar">
        <p className="muted">
          {uiText('每行一个比例，直接修改对应值即可。未配置的比例会阻止提交。')}
        </p>
        <Button
          small
          disabled={!supportsDefaults}
          title={
            supportsDefaults
              ? uiText(
                  '使用 MiniMax H3 Base 8steps lora 的 8 项默认表，只补充缺失比例，不覆盖已有值',
                )
              : uiText('默认表用于文本输入，请先选择接收文本的节点输入')
          }
          onClick={() => onChange({ aspectRatioValues: withDefaultAspectRatioValues(rows) })}
        >
          {uiText('补全默认比例')}
        </Button>
      </div>
      <datalist id={ratioSuggestionsId}>
        {DEFAULT_ASPECT_RATIO_VALUES.map((row) => (
          <option key={row.ratio} value={row.ratio} />
        ))}
      </datalist>
      <div className="binding-aspect-table-scroll">
        <table
          className="binding-aspect-table"
          aria-label={uiText('{0} 比例映射表', uiText(label))}
        >
          <thead>
            <tr>
              <th scope="col">{uiText('系统比例')}</th>
              <th scope="col">{uiText('工作流接收值')}</th>
              <th scope="col">{uiText('值类型')}</th>
              <th scope="col">
                <span className="sr-only">{uiText('操作')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr className="binding-aspect-row" key={rowIndex}>
                <td>
                  <Input
                    aria-label={uiText('{0} 比例 {1}', uiText(label), rowIndex + 1)}
                    list={ratioSuggestionsId}
                    placeholder="16:9"
                    value={row.ratio}
                    onChange={(event) => updateRow(rowIndex, { ratio: event.target.value.trim() })}
                  />
                </td>
                <td>
                  <Input
                    aria-label={uiText('{0} 工作流值 {1}', uiText(label), rowIndex + 1)}
                    placeholder={uiText('工作流实际接收值')}
                    type={typeof row.value === 'number' ? 'number' : 'text'}
                    value={
                      typeof row.value === 'number' && !Number.isFinite(row.value) ? '' : row.value
                    }
                    onChange={(event) =>
                      updateRow(rowIndex, { value: parseValue(row.value, event.target.value) })
                    }
                  />
                </td>
                <td>
                  <NativeSelect
                    aria-label={uiText('{0} 值类型 {1}', uiText(label), rowIndex + 1)}
                    value={typeof row.value}
                    onChange={(event) =>
                      updateRow(rowIndex, {
                        value: event.target.value === 'number' ? 0 : String(row.value),
                      })
                    }
                  >
                    <option value="string">{uiText('文本')}</option>
                    <option value="number">{uiText('数字')}</option>
                  </NativeSelect>
                </td>
                <td>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={uiText('移除{0} 比例 {1}', uiText(label), rowIndex + 1)}
                    title={uiText('移除此比例')}
                    onClick={() =>
                      onChange({
                        aspectRatioValues: rows.filter((_, current) => current !== rowIndex),
                      })
                    }
                  >
                    <Trash2 size={15} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Button
        small
        onClick={() =>
          onChange({ aspectRatioValues: [...rows, { ratio: '', value: numericInput ? 0 : '' }] })
        }
      >
        <Plus size={14} />
        {uiText('添加比例映射')}
      </Button>
    </div>
  );
}
