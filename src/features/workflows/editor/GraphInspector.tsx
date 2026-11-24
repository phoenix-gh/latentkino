import { uiText } from '../../../renderer/i18n/text';
import { useState } from 'react';
import { ArrowLeft, ArrowRight, Pencil } from 'lucide-react';
import { Button, Field, Modal } from '../../../renderer/ui';
import { Input } from '../../../components/ui/input';
import { Textarea } from '../../../components/ui/textarea';
import { NativeSelect } from '../../../components/ui/native-select';
import type { ApiNode, Mapping } from '../../../shared/domain';
import { BINDING_SOURCE_INFO, bindingSourceLabel } from '../binding-rules';
import type { CanvasNode } from '../canvas-workflow';
import type { DiagramEdge, DiagramNode } from './graph-layout';

type Scalar = string | number | boolean;
type Constant = { input: string; value: Scalar };
type Props = {
  node: DiagramNode;
  executionId: string;
  apiNode?: ApiNode;
  canvasNode?: CanvasNode;
  inputs: DiagramEdge[];
  outputs: DiagramEdge[];
  mappings: Mapping[];
  managed: (input: string) => boolean;
  locate: (id: string) => void;
  titleFor: (id: string) => string;
  setConstant: (input: string, value: Scalar) => void;
  bind: (input: string, source: string) => void;
  openParameters: (source: string) => void;
};
function scalar(value: unknown): value is Scalar {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

export function GraphInspector({
  node,
  executionId,
  apiNode,
  canvasNode,
  inputs,
  outputs,
  mappings,
  managed,
  locate,
  titleFor,
  setConstant,
  bind,
  openParameters,
}: Props) {
  const [editing, setEditing] = useState<Constant>();
  const fields = Object.entries(apiNode?.inputs ?? {}).filter(
    ([, value]) =>
      !(
        Array.isArray(value) &&
        value.length === 2 &&
        typeof value[0] === 'string' &&
        Number.isInteger(value[1])
      ),
  );
  return (
    <aside className="graph-inspector" aria-label={uiText('节点详情')}>
      <header>
        <small>{uiText('节点 #{0}', executionId)}</small>
        <h4>{node.title}</h4>
        {node.title !== node.type && <code>{node.type}</code>}
      </header>
      {inputs.length > 0 && (
        <section>
          <h5>{uiText('上游输入')}</h5>
          {inputs.map((edge) => (
            <button
              type="button"
              className="graph-trace"
              key={edge.input}
              onClick={() => locate(edge.source)}
            >
              <ArrowLeft size={13} />
              <span>
                {titleFor(edge.source)}
                <small>{uiText('{0} · #{1} · 输出 {2}', edge.input, edge.source, edge.slot)}</small>
              </span>
            </button>
          ))}
        </section>
      )}
      {fields.length > 0 && (
        <section>
          <h5>{uiText('参数与绑定')}</h5>
          {fields.map(([input, value]) => {
            const bound = mappings.filter(
              (mapping) => mapping.nodeId === executionId && mapping.input === input,
            );
            const listManaged = managed(input);
            const autoSeed =
              /^(noise_)?seed$/i.test(input) &&
              typeof value === 'number' &&
              !bound.length &&
              !mappings.some((mapping) => mapping.source === 'seed');
            return (
              <div className="graph-field" key={input}>
                <strong>{input}</strong>
                {listManaged ? (
                  <small>{uiText('由参考素材列表管理')}</small>
                ) : bound.length > 1 ? (
                  <div>
                    {bound.map((mapping, index) => (
                      <Button small key={index} onClick={() => openParameters(mapping.source)}>
                        {uiText(bindingSourceLabel(mapping.source))}
                      </Button>
                    ))}
                  </div>
                ) : scalar(value) ? (
                  <NativeSelect
                    aria-label={uiText('绑定 ') + input}
                    value={bound[0]?.source ?? ''}
                    onChange={(event) => bind(input, event.target.value)}
                  >
                    <option value="">
                      {autoSeed ? uiText('随任务生成种子') : uiText('使用常量')}
                    </option>
                    {BINDING_SOURCE_INFO.map((info) => (
                      <option key={info.source} value={info.source}>
                        {uiText(info.label)}
                      </option>
                    ))}
                  </NativeSelect>
                ) : (
                  <small>{uiText('结构化输入')}</small>
                )}
                {scalar(value) && !bound.length && !listManaged && !autoSeed ? (
                  <button
                    type="button"
                    aria-label={uiText('编辑常量 ') + input}
                    className="graph-value"
                    onClick={() => setEditing({ input, value })}
                  >
                    <span>{String(value) || uiText('空文本')}</span>
                    <Pencil size={13} />
                  </button>
                ) : (
                  bound.length === 1 && (
                    <button
                      type="button"
                      className="graph-detail-link"
                      onClick={() => openParameters(bound[0].source)}
                    >
                      {uiText('参数设置')}
                    </button>
                  )
                )}
              </div>
            );
          })}
        </section>
      )}
      {!apiNode &&
        canvasNode &&
        (canvasNode.widgets_values_named ||
          (Array.isArray(canvasNode.widgets_values) && canvasNode.widgets_values.length > 0)) && (
          <section>
            <h5>{uiText('原始控件值')}</h5>
            <pre>
              {JSON.stringify(
                canvasNode.widgets_values_named ?? canvasNode.widgets_values,
                null,
                2,
              )}
            </pre>
          </section>
        )}
      {outputs.length > 0 && (
        <section>
          <h5>{uiText('下游节点')}</h5>
          {outputs.map((edge) => (
            <button
              type="button"
              className="graph-trace"
              key={edge.target + '/' + edge.input}
              onClick={() => locate(edge.target)}
            >
              <ArrowRight size={13} />
              <span>
                {titleFor(edge.target)}
                <small>
                  {edge.input} · #{edge.target}
                </small>
              </span>
            </button>
          ))}
        </section>
      )}
      {editing && (
        <ConstantEditor
          field={editing}
          onClose={() => setEditing(undefined)}
          onApply={(value) => {
            setConstant(editing.input, value);
            setEditing(undefined);
          }}
        />
      )}
    </aside>
  );
}

function ConstantEditor({
  field,
  onClose,
  onApply,
}: {
  field: Constant;
  onClose: () => void;
  onApply: (value: Scalar) => void;
}) {
  const [text, setText] = useState(String(field.value));
  const numeric = typeof field.value === 'number';
  const valid = !numeric || (text.trim() !== '' && Number.isFinite(Number(text)));
  function apply() {
    if (valid)
      onApply(numeric ? Number(text) : typeof field.value === 'boolean' ? text === 'true' : text);
  }
  return (
    <Modal title={uiText('编辑常量')} onClose={onClose}>
      <Field label={field.input}>
        {typeof field.value === 'boolean' ? (
          <NativeSelect value={text} onChange={(event) => setText(event.target.value)}>
            <option value="true">true</option>
            <option value="false">false</option>
          </NativeSelect>
        ) : numeric ? (
          <Input
            type="number"
            step="any"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') apply();
            }}
          />
        ) : (
          <Textarea rows={5} value={text} onChange={(event) => setText(event.target.value)} />
        )}
      </Field>
      <div className="modal-actions">
        <Button onClick={onClose}>{uiText('取消')}</Button>
        <Button primary disabled={!valid} onClick={apply}>
          {uiText('应用常量')}
        </Button>
      </div>
    </Modal>
  );
}
