import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Textarea } from '../../components/ui/textarea';
import { mergeSuggestedBindings } from './binding-merge';
import React, { useState, useRef } from 'react';
import { Plus, Trash2, Upload, Sparkles } from 'lucide-react';
import type { Settings, Workflow, Mapping, ApiWorkflow, Mode } from '../../shared/domain';
import { availableModelChoices } from '../../shared/model-selection';
import { Button, Field, Modal, unwrap, type ViewProps } from '../../renderer/ui';
const SOURCES = [
  ['generationMode', '本次生成方式'],
  ['prompt', '最终提示词（本次提交语言）'],
  ['aspectRatio', '视频比例'],
  ['width', '画面宽度（像素）'],
  ['height', '画面高度（像素）'],
  ['durationSeconds', '生成时长（秒）'],
  ['fps', '帧率'],
  ['seed', '随机种子'],
  ['negativePrompt', '负面提示词'],
  ['firstFrame', '首帧图片'],
  ['lastFrame', '尾帧图片'],
  ['referenceImages', '参考图片列表'],
] as const;
const BASIC_SOURCES = [
  'prompt',
  'aspectRatio',
  'width',
  'height',
  'durationSeconds',
  'fps',
  'seed',
];
const initialMappings = (): Mapping[] =>
  BASIC_SOURCES.map((source) => ({
    source,
    nodeId: '',
    input: '',
    required: false,
    transform: 'identity',
  }));
export function WorkflowEditor({
  workflow,
  settings,
  onClose,
  ...view
}: ViewProps & { workflow?: Workflow; settings: Settings; onClose: () => void }) {
  const [draft, setDraft] = useState<Partial<Workflow>>(
    workflow ?? {
      name: '',
      serviceId: undefined,
      outputType: 'video',
      modes: ['I2VA'],
      template: {},
      mappings: initialMappings(),
      outputNodes: [],
      maxSeconds: 10,
      minSeconds: 1,
      durationOptions: [],
      maxReferences: 4,
      continuation: false,
      widthMultiple: 8,
      heightMultiple: 8,
      enabled: true,
    },
  );
  const [json, setJson] = useState(workflow ? JSON.stringify(workflow.template, null, 2) : '');
  const [options, setOptions] = useState(workflow?.durationOptions.join(', ') ?? '');
  const [error, setError] = useState('');
  const [analysisModel, setAnalysisModel] = useState(
    settings.defaultModelRef &&
      availableModelChoices(settings.providers).some(
        ({ provider, model }) =>
          provider.id === settings.defaultModelRef?.providerId &&
          model.id === settings.defaultModelRef?.modelId,
      )
      ? `${settings.defaultModelRef.providerId}/${settings.defaultModelRef.modelId}`
      : '',
  );
  const [analysis, setAnalysis] = useState<{
    modelName: string;
    warnings: string[];
    notes: string[];
  } | null>(null);
  const fingerprint = useRef('');
  fingerprint.current = JSON.stringify({
    json,
    outputType: draft.outputType,
    mappings: draft.mappings,
  });
  const models = availableModelChoices(settings.providers).map(({ provider, model }) => ({
    value: provider.id + '/' + model.id,
    label: provider.name + ' / ' + (model.name || model.model),
  }));
  const autoBind = () =>
    view.run(async () => {
      setError('');
      setAnalysis(null);
      let parsed: ApiWorkflow;
      try {
        parsed = JSON.parse(json);
      } catch {
        setError('请先导入有效的 API 格式工作流。');
        return;
      }
      const before = fingerprint.current;
      const [providerId, modelId] = analysisModel.split('/');
      const result = await unwrap(
        window.studio.workflows.autoBind({
          template: parsed,
          outputType: draft.outputType ?? 'video',
          modelRef: providerId ? { providerId, modelId } : undefined,
        }),
      );
      if (before !== fingerprint.current) {
        setError('分析期间工作流内容已改变，未应用旧建议，请重新分析。');
        return;
      }
      setDraft((current) => ({
        ...current,
        mappings: mergeSuggestedBindings(current.mappings ?? [], result.mappings).mappings,
      }));
      setAnalysis(result);
    });
  const patch = (p: Partial<Workflow>) => setDraft({ ...draft, ...p });
  function importJson() {
    return view.run(async () => {
      const selected = await unwrap(
        window.studio.desktop.chooseFiles({
          title: '选择工作流 JSON',
          kind: 'open',
          extensions: ['json'],
        }),
      );
      if (selected)
        setJson(await unwrap(window.studio.desktop.readJson({ path: selected.paths[0] })));
    });
  }
  let template: ApiWorkflow = {};
  try {
    const parsed = JSON.parse(json);
    if (parsed && !parsed.nodes && !Array.isArray(parsed)) template = parsed;
  } catch {}
  const nodes = Object.entries(template);
  const mapPatch = (i: number, p: Partial<Mapping>) =>
    patch({ mappings: draft.mappings!.map((m, j) => (i === j ? { ...m, ...p } : m)) });
  return (
    <Modal title={workflow ? '编辑工作流' : '新增 ComfyUI 工作流'} wide onClose={onClose}>
      <div className="form-grid">
        <Field label="工作流名称">
          <Input value={draft.name} onChange={(e) => patch({ name: e.target.value })} />
        </Field>
        <Field label="ComfyUI 服务">
          <NativeSelect
            value={draft.serviceId ?? ''}
            onChange={(event) => patch({ serviceId: event.target.value || undefined })}
          >
            <option value="">使用系统默认服务</option>
            {draft.serviceId &&
              !settings.services.some(
                (service) => service.id === draft.serviceId && service.enabled,
              ) && <option value={draft.serviceId}>指定服务不可用，请重新选择</option>}
            {settings.services
              .filter((s) => s.enabled)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </NativeSelect>
        </Field>
        <Field label="输出类型">
          <NativeSelect
            value={draft.outputType}
            onChange={(e) => patch({ outputType: e.target.value as Workflow['outputType'] })}
          >
            <option value="video">视频</option>
            <option value="image">图片</option>
          </NativeSelect>
        </Field>
      </div>
      <div className="section-heading">
        <h3>API 格式工作流</h3>
        <Button small onClick={importJson}>
          <Upload size={14} />
          选择 JSON 文件
        </Button>
      </div>
      <Textarea
        className="code-input"
        aria-label="工作流 API JSON"
        rows={7}
        value={json}
        onChange={(e) => setJson(e.target.value)}
        placeholder="粘贴 ComfyUI 导出的 API 格式工作流 JSON"
      />
      {draft.outputType === 'video' && (
        <div className="mode-checkboxes">
          {['T2VA', 'I2VA', 'FL2VA', 'L2VA', 'Reference'].map((mode) => (
            <label className="check-row" key={mode}>
              <input
                type="checkbox"
                checked={draft.modes?.includes(mode as Mode)}
                onChange={(e) =>
                  patch({
                    modes: e.target.checked
                      ? [...(draft.modes ?? []), mode as Mode]
                      : draft.modes!.filter((m) => m !== mode),
                  })
                }
              />
              {mode}
            </label>
          ))}
        </div>
      )}
      <div className="section-heading">
        <h3>参数绑定</h3>
        <div className="row">
          <NativeSelect
            aria-label="AI 绑定分析模型"
            value={analysisModel}
            onChange={(e) => setAnalysisModel(e.target.value)}
            disabled={view.busy}
          >
            <option value="">工作站默认模型</option>
            {models.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </NativeSelect>
          <Button small disabled={view.busy || !nodes.length || !models.length} onClick={autoBind}>
            <Sparkles size={15} />
            AI 自动绑定
          </Button>
          <Button
            small
            disabled={!nodes.length}
            onClick={() => {
              const first = nodes.find(([, n]) => Object.keys(n.inputs ?? {}).length);
              if (first)
                patch({
                  mappings: [
                    ...(draft.mappings ?? []),
                    {
                      source: 'prompt',
                      nodeId: first[0],
                      input: Object.keys(first[1].inputs)[0],
                      required: false,
                      transform: 'identity',
                    },
                  ],
                });
            }}
          >
            <Plus size={15} />
            添加绑定
          </Button>
        </div>
      </div>
      {!models.length && <p className="muted">使用 AI 自动绑定前，请先在 LLM 提供商中添加模型。</p>}
      {analysis && (
        <div className="binding-analysis">
          <p className="success-text">
            已用 {analysis.modelName}{' '}
            分析工作流并补充可识别的绑定，已绑定的目标保持不变。请检查后再保存。
          </p>
          {!analysis.warnings.length && !analysis.notes.length ? null : (
            <details>
              <summary>查看分析依据与需核对项</summary>
              {analysis.warnings.map((message, i) => (
                <p key={'w' + i}>{message}</p>
              ))}
              {analysis.notes.map((message, i) => (
                <p className="muted" key={'n' + i}>
                  {message}
                </p>
              ))}
            </details>
          )}
        </div>
      )}
      <p className="muted">
        先导入 API
        格式工作流，再为参数选择对应的节点和输入。提示词使用视频中选定语言的最终提示词；比例默认传入如
        16:9
        的文本；节点要求其他值时，在转换中选择“比例值映射”。使用宽高控制比例的工作流只需绑定宽度和高度。未绑定的行不会写入工作流，同一参数可绑定多个输入。图片参数未勾选“必填”且本次没有图片时，会自动移除对应的
        LoadImage 加载节点及其下游连接；直接绑定到生成节点的可选图片输入会留空。
      </p>
      <div className="mapping-table">
        {draft.mappings?.map((m, i) => (
          <div className="mapping-row" key={i}>
            <NativeSelect
              aria-label={`映射 ${i + 1} 统一参数`}
              value={m.source}
              onChange={(e) =>
                mapPatch(i, {
                  source: e.target.value,
                  referenceIndex: e.target.value === 'referenceImages' ? 0 : undefined,
                  transform: 'identity',
                })
              }
            >
              {SOURCES.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect
              aria-label={`映射 ${i + 1} 节点`}
              disabled={!nodes.length}
              value={m.nodeId}
              onChange={(e) =>
                mapPatch(i, {
                  nodeId: e.target.value,
                  input: Object.keys(template[e.target.value]?.inputs ?? {})[0] ?? '',
                })
              }
            >
              <option value="">{nodes.length ? '选择目标节点' : '请先导入工作流'}</option>
              {nodes
                .filter(([, n]) => n.inputs && Object.keys(n.inputs).length)
                .map(([id, n]) => (
                  <option key={id} value={id}>
                    {id} · {n._meta?.title ?? n.class_type}
                  </option>
                ))}
            </NativeSelect>
            <NativeSelect
              aria-label={`映射 ${i + 1} 输入`}
              disabled={!m.nodeId}
              value={m.input}
              onChange={(e) => mapPatch(i, { input: e.target.value })}
            >
              <option value="">选择节点输入</option>
              {Object.keys(template[m.nodeId]?.inputs ?? {}).map((key) => (
                <option key={key}>{key}</option>
              ))}
            </NativeSelect>
            <NativeSelect
              value={m.transform ?? 'identity'}
              aria-label={`映射 ${i + 1} 转换`}
              onChange={(e) => mapPatch(i, { transform: e.target.value as Mapping['transform'] })}
            >
              <option value="identity">直接写入</option>
              {m.source === 'aspectRatio' && <option value="aspectRatioMap">比例值映射</option>}
              <option value="secondsToFrames">秒 → 帧数</option>
            </NativeSelect>
            {m.source === 'referenceImages' && (
              <Input
                title="参考图索引，从 0 开始"
                type="number"
                min={0}
                value={m.referenceIndex ?? 0}
                onChange={(e) => mapPatch(i, { referenceIndex: Number(e.target.value) })}
              />
            )}
            <label>
              <input
                type="checkbox"
                checked={m.required ?? false}
                onChange={(e) => mapPatch(i, { required: e.target.checked })}
              />
              必填
            </label>
            <button
              className="icon-button"
              aria-label={`移除映射 ${i + 1}`}
              onClick={() => patch({ mappings: draft.mappings!.filter((_, j) => i !== j) })}
            >
              <Trash2 size={15} />
            </button>
            {m.transform === 'aspectRatioMap' && (
              <div className="transform-options" style={{ flexWrap: 'wrap' }}>
                <p className="muted">
                  填写此工作流实际接受的比例值，文本原样传入；数字类型会作为数值传入。未配置的比例将阻止提交。
                </p>
                {(m.aspectRatioValues ?? []).map((row, j) => (
                  <div className="row" key={j}>
                    <Input
                      aria-label={`映射 ${i + 1} 比例 ${j + 1}`}
                      placeholder="16:9"
                      value={row.ratio}
                      onChange={(e) =>
                        mapPatch(i, {
                          aspectRatioValues: m.aspectRatioValues!.map((r, k) =>
                            k === j ? { ...r, ratio: e.target.value.trim() } : r,
                          ),
                        })
                      }
                    />
                    <NativeSelect
                      aria-label={`映射 ${i + 1} 值类型 ${j + 1}`}
                      value={typeof row.value}
                      onChange={(e) =>
                        mapPatch(i, {
                          aspectRatioValues: m.aspectRatioValues!.map((r, k) =>
                            k === j
                              ? { ...r, value: e.target.value === 'number' ? 0 : String(r.value) }
                              : r,
                          ),
                        })
                      }
                    >
                      <option value="string">文本</option>
                      <option value="number">数字</option>
                    </NativeSelect>
                    <Input
                      aria-label={`映射 ${i + 1} 工作流值 ${j + 1}`}
                      placeholder="工作流实际接收值"
                      type={typeof row.value === 'number' ? 'number' : 'text'}
                      value={row.value}
                      onChange={(e) =>
                        mapPatch(i, {
                          aspectRatioValues: m.aspectRatioValues!.map((r, k) =>
                            k === j
                              ? {
                                  ...r,
                                  value:
                                    typeof r.value === 'number'
                                      ? e.target.value === ''
                                        ? NaN
                                        : Number(e.target.value)
                                      : e.target.value,
                                }
                              : r,
                          ),
                        })
                      }
                    />
                    <Button
                      small
                      onClick={() =>
                        mapPatch(i, {
                          aspectRatioValues: m.aspectRatioValues!.filter((_, k) => k !== j),
                        })
                      }
                    >
                      移除比例
                    </Button>
                  </div>
                ))}
                <Button
                  small
                  onClick={() =>
                    mapPatch(i, {
                      aspectRatioValues: [...(m.aspectRatioValues ?? []), { ratio: '', value: '' }],
                    })
                  }
                >
                  添加比例映射
                </Button>
              </div>
            )}
            {m.transform === 'secondsToFrames' && (
              <div className="transform-options">
                <label>
                  帧数倍数{' '}
                  <Input
                    type="number"
                    min={1}
                    value={m.multiplier ?? 1}
                    onChange={(e) => mapPatch(i, { multiplier: Number(e.target.value) })}
                  />
                </label>
                <label>
                  偏移{' '}
                  <Input
                    type="number"
                    value={m.offset ?? 0}
                    onChange={(e) => mapPatch(i, { offset: Number(e.target.value) })}
                  />
                </label>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="form-grid three">
        <Field label="最长生成时长（秒）">
          <Input
            type="number"
            min={1}
            value={draft.maxSeconds}
            onChange={(e) => patch({ maxSeconds: Number(e.target.value) })}
          />
        </Field>
        <Field label="支持的固定时长（可选）" hint="例如 5, 10；留空表示使用时长范围。">
          <Input value={options} onChange={(e) => setOptions(e.target.value)} />
        </Field>
        <Field label="最多参考图">
          <Input
            type="number"
            min={0}
            value={draft.maxReferences}
            onChange={(e) => patch({ maxReferences: Number(e.target.value) })}
          />
        </Field>
        <Field label="宽度倍数">
          <Input
            type="number"
            min={1}
            value={draft.widthMultiple ?? 1}
            onChange={(e) => patch({ widthMultiple: Number(e.target.value) })}
          />
        </Field>
        <Field label="高度倍数">
          <Input
            type="number"
            min={1}
            value={draft.heightMultiple ?? 1}
            onChange={(e) => patch({ heightMultiple: Number(e.target.value) })}
          />
        </Field>
      </div>
      <h3>成品输出节点</h3>
      <div className="output-nodes">
        {nodes.map(([id, n]) => (
          <label className="check-row" key={id}>
            <input
              type="checkbox"
              checked={draft.outputNodes?.includes(id) ?? false}
              onChange={(e) =>
                patch({
                  outputNodes: e.target.checked
                    ? [...(draft.outputNodes ?? []), id]
                    : draft.outputNodes?.filter((x) => x !== id),
                })
              }
            />
            {id} · {n._meta?.title ?? n.class_type}
          </label>
        ))}
      </div>
      {error && <p className="inline-error">{error}</p>}
      <div className="modal-actions">
        <Button onClick={onClose}>取消</Button>
        <Button
          primary
          disabled={view.busy}
          onClick={() =>
            void view.run(async () => {
              let parsed: ApiWorkflow;
              try {
                parsed = JSON.parse(json);
              } catch {
                setError('JSON 格式不正确，请检查导出内容。');
                return;
              }
              if (draft.mappings?.some((m) => !!m.nodeId !== !!m.input)) {
                setError('请为已选择的节点填写对应输入，或清空该绑定。');
                return;
              }
              const mappings = (draft.mappings ?? []).filter((m) => m.nodeId && m.input);
              const durationOptions = options
                .split(/[,，\s]+/)
                .filter(Boolean)
                .map(Number);
              await unwrap(
                window.studio.workflows.save({
                  ...draft,
                  template: parsed,
                  mappings,
                  durationOptions,
                } as Workflow),
              );
              await view.refresh();
              onClose();
            })
          }
        >
          {workflow ? '保存修改' : '保存工作流'}
        </Button>
      </div>
    </Modal>
  );
}
