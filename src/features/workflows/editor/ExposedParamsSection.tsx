import { uiText } from '../../../renderer/i18n/text';
import { Plus, Trash2 } from 'lucide-react';
import { Input } from '../../../components/ui/input';
import { NativeSelect } from '../../../components/ui/native-select';
import { Button } from '../../../renderer/ui';
import type { ApiWorkflow, ExposedParamType, ExposedWorkflowParam } from '../../../shared/domain';
import { nodeDisplayName } from '../template-nodes';

function isNodeLink(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'string' &&
    Number.isInteger(value[1])
  );
}

function inferParamType(value: unknown): ExposedParamType {
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  return 'text';
}

function scalarDefault(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  return undefined;
}

/** 将工作流中的标量节点输入暴露到生成页面的「高级参数」中。 */
export function ExposedParamsSection({
  template,
  exposedParams,
  onChange,
}: {
  template: ApiWorkflow;
  exposedParams: ExposedWorkflowParam[];
  onChange: (next: ExposedWorkflowParam[]) => void;
}) {
  const bindableNodes = Object.entries(template).filter(([, node]) =>
    Object.values(node.inputs ?? {}).some((value) => !isNodeLink(value)),
  );

  function addParam() {
    const firstNode = bindableNodes[0];
    const firstNodeId = firstNode?.[0] ?? '';
    const firstEntry = firstNode
      ? Object.entries(firstNode[1].inputs ?? {}).find(([, value]) => !isNodeLink(value))
      : undefined;
    const inputName = firstEntry?.[0] ?? '';
    const rawValue = firstEntry?.[1];
    onChange([
      ...exposedParams,
      {
        id: crypto.randomUUID(),
        label: inputName || uiText('自定义参数'),
        nodeId: firstNodeId,
        input: inputName,
        type: inferParamType(rawValue),
        defaultValue: scalarDefault(rawValue),
      },
    ]);
  }

  function updateParam(index: number, patch: Partial<ExposedWorkflowParam>) {
    onChange(
      exposedParams.map((item, current) => (current === index ? { ...item, ...patch } : item)),
    );
  }

  function removeParam(index: number) {
    onChange(exposedParams.filter((_, current) => current !== index));
  }

  function handleNodeChange(index: number, nodeId: string) {
    const node = template[nodeId];
    const firstEntry = node
      ? Object.entries(node.inputs ?? {}).find(([, value]) => !isNodeLink(value))
      : undefined;
    const inputName = firstEntry?.[0] ?? '';
    const rawValue = firstEntry?.[1];
    const current = exposedParams[index];
    const shouldAutoLabel = !current.label || current.label === current.input;
    updateParam(index, {
      nodeId,
      input: inputName,
      type: inferParamType(rawValue),
      defaultValue: scalarDefault(rawValue),
      ...(shouldAutoLabel && inputName ? { label: inputName } : {}),
    });
  }

  function handleInputChange(index: number, inputName: string) {
    const current = exposedParams[index];
    const rawValue = template[current.nodeId]?.inputs?.[inputName];
    const shouldAutoLabel = !current.label || current.label === current.input;
    updateParam(index, {
      input: inputName,
      type: inferParamType(rawValue),
      defaultValue: scalarDefault(rawValue),
      ...(shouldAutoLabel && inputName ? { label: inputName } : {}),
    });
  }

  return (
    <section className="workflow-editor-section" aria-label={uiText('暴露到高级参数')}>
      <div className="workflow-editor-section-heading">
        <h3>{uiText('暴露到高级参数')}</h3>
        <Button small disabled={!bindableNodes.length} onClick={addParam}>
          <Plus size={14} />
          {uiText('添加暴露参数')}
        </Button>
      </div>
      <p className="muted workflow-editor-hint">
        {uiText(
          '将工作流中的标量节点输入（如 BPM、调式、步数、CFG 等）暴露给界面「高级参数」区，供生成时直接微调。',
        )}
      </p>
      {!exposedParams.length ? (
        <p className="muted">{uiText('尚未暴露额外参数。')}</p>
      ) : (
        <div className="exposed-params-list">
          {exposedParams.map((item, index) => {
            const nodeInputs = Object.entries(template[item.nodeId]?.inputs ?? {}).filter(
              ([, value]) => !isNodeLink(value),
            );
            return (
              <div key={item.id} className="exposed-param-row">
                <div className="exposed-param-main">
                  <NativeSelect
                    aria-label={uiText('目标节点')}
                    value={item.nodeId}
                    onChange={(event) => handleNodeChange(index, event.target.value)}
                  >
                    <option value="">{uiText('选择节点')}</option>
                    {bindableNodes.map(([nodeId]) => (
                      <option key={nodeId} value={nodeId}>
                        {nodeDisplayName(template, nodeId)}
                      </option>
                    ))}
                  </NativeSelect>
                  <NativeSelect
                    aria-label={uiText('目标输入')}
                    value={item.input}
                    onChange={(event) => handleInputChange(index, event.target.value)}
                  >
                    <option value="">{uiText('选择输入')}</option>
                    {nodeInputs.map(([inputName, value]) => (
                      <option key={inputName} value={inputName}>
                        {inputName}（{String(value)}）
                      </option>
                    ))}
                  </NativeSelect>
                  <Input
                    aria-label={uiText('参数显示名称')}
                    placeholder={uiText('显示名称（如 BPM）')}
                    value={item.label}
                    onChange={(event) => updateParam(index, { label: event.target.value })}
                  />
                  <NativeSelect
                    aria-label={uiText('控件类型')}
                    value={item.type}
                    onChange={(event) =>
                      updateParam(index, { type: event.target.value as ExposedParamType })
                    }
                  >
                    <option value="number">{uiText('数值')}</option>
                    <option value="text">{uiText('文本')}</option>
                    <option value="boolean">{uiText('开关')}</option>
                    <option value="select">{uiText('下拉选项')}</option>
                  </NativeSelect>
                  <Button
                    small
                    aria-label={uiText('删除暴露参数 {0}', item.label)}
                    title={uiText('删除')}
                    onClick={() => removeParam(index)}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
                {item.type === 'number' && (
                  <div className="exposed-param-extra">
                    <Input
                      type="number"
                      aria-label={uiText('最小值')}
                      placeholder={uiText('最小值（可选）')}
                      value={item.min ?? ''}
                      onChange={(event) =>
                        updateParam(index, {
                          min: event.target.value === '' ? undefined : Number(event.target.value),
                        })
                      }
                    />
                    <Input
                      type="number"
                      aria-label={uiText('最大值')}
                      placeholder={uiText('最大值（可选）')}
                      value={item.max ?? ''}
                      onChange={(event) =>
                        updateParam(index, {
                          max: event.target.value === '' ? undefined : Number(event.target.value),
                        })
                      }
                    />
                    <Input
                      type="number"
                      aria-label={uiText('步长')}
                      placeholder={uiText('步长（如 1 或 0.1）')}
                      step="any"
                      value={item.step ?? ''}
                      onChange={(event) =>
                        updateParam(index, {
                          step: event.target.value === '' ? undefined : Number(event.target.value),
                        })
                      }
                    />
                  </div>
                )}
                {item.type === 'select' && (
                  <div className="exposed-param-extra">
                    <Input
                      aria-label={uiText('下拉可选项')}
                      placeholder={uiText(
                        '多个选项用英文逗号分隔，例如：C major, E minor, G major',
                      )}
                      value={(item.options ?? []).join(', ')}
                      onChange={(event) =>
                        updateParam(index, {
                          options: event.target.value
                            .split(',')
                            .map((value) => value.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
