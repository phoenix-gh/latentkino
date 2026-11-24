import { uiText } from '../../../renderer/i18n/text';
import { useMemo, useRef, useState } from 'react';
import {
  Background,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type ReactFlowInstance,
} from '@xyflow/react';
import {
  ArrowLeft,
  Box,
  FileOutput,
  Frame,
  Minus,
  Plus,
  Workflow as WorkflowIcon,
} from 'lucide-react';
import { NativeSelect } from '../../../components/ui/native-select';
import { Button } from '../../../renderer/ui';
import type { ApiWorkflow, ListBinding, Mapping } from '../../../shared/domain';
import type { CanvasWorkflow } from '../canvas-workflow';
import { listBindingTargets } from '../list-bindings';
import { GraphInspector } from './GraphInspector';
import { CARD_HEIGHT, CARD_WIDTH, describeDiagram, positionDiagram } from './graph-layout';
import '@xyflow/react/dist/style.css';
import './workflow-graph.css';

type Props = {
  template: ApiWorkflow;
  canvas?: CanvasWorkflow;
  outputNodes: string[];
  mappings: Mapping[];
  lists: ListBinding[];
  onConstant: (id: string, input: string, value: string | number | boolean) => void;
  onBinding: (id: string, input: string, source: string) => void;
  onParameters: (source: string) => void;
};
const diagramNodeTypes = {
  frame: ({ data }: { data: Record<string, unknown> }) => <span>{String(data.label)}</span>,
};
export function WorkflowGraph({
  template,
  canvas,
  outputNodes,
  mappings,
  lists,
  onConstant,
  onBinding,
  onParameters,
}: Props) {
  const [original, setOriginal] = useState(true);
  const [trail, setTrail] = useState<{ id: string; type: string }[]>([]);
  const [selection, setSelection] = useState('');
  const instance = useRef<ReactFlowInstance<Node> | null>(null);
  const hasApi = Object.keys(template).length > 0;
  const useCanvas = !!canvas && (original || !hasApi);
  const definitions = canvas?.definitions?.subgraphs;
  const scope = trail.at(-1);
  const level = useCanvas
    ? scope
      ? definitions?.find((def) => def.id === scope.type)
      : canvas
    : undefined;
  const path = level ? trail.map((step) => step.id) : [];
  const graph = useMemo(
    () => describeDiagram(template, level, definitions),
    [template, level, definitions],
  );
  // 常量或绑定改变不会改变拓扑，用几何签名避免重新计算大型工作流的布局。
  const geometry = JSON.stringify([
    graph.nodes.map((n) => [n.id, n.point]),
    graph.edges.map((e) => [e.source, e.target]),
    useCanvas,
  ]);
  const positions = useMemo(() => positionDiagram(graph.nodes, graph.edges, useCanvas), [geometry]);
  const selected = graph.nodes.find((node) => node.id === selection);
  const selectedId = selected ? [...path, selected.id].join(':') : '';
  const subgraph = selected && definitions?.find((def) => def.id === selected.type);
  const targets = useMemo(() => listBindingTargets(template, lists), [template, lists]);
  const selectedOutput = outputNodes.includes(selectedId);
  const upstream = new Set<string>();
  if (selected && selectedOutput) {
    const incoming = new Map<string, string[]>();
    for (const edge of graph.edges) {
      const parents = incoming.get(edge.target) ?? [];
      parents.push(edge.source);
      incoming.set(edge.target, parents);
    }
    const pending = [selected.id];
    while (pending.length) {
      const id = pending.pop()!;
      if (upstream.has(id)) continue;
      upstream.add(id);
      pending.push(...(incoming.get(id) ?? []));
    }
  }

  function locate(id: string) {
    setSelection(id);
    const point = positions.get(id);
    if (point)
      void instance.current?.setCenter(point.x + CARD_WIDTH / 2, point.y + CARD_HEIGHT / 2, {
        zoom: 0.95,
      });
  }
  const nodes: Node[] = graph.nodes.map((node) => {
    const id = [...path, node.id].join(':');
    const output = outputNodes.includes(id);
    const Icon = output ? FileOutput : /loader/i.test(node.type) ? Box : WorkflowIcon;
    return {
      id: node.id,
      position: positions.get(node.id)!,
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
      className:
        'workflow-graph-node' +
        (node.id === selection ? ' is-selected' : '') +
        (output ? ' is-output' : ''),
      style: { width: CARD_WIDTH, height: CARD_HEIGHT },
      data: {
        label: (
          <button
            type="button"
            className="nodrag nopan"
            title={node.title}
            aria-label={uiText('查看节点 #') + node.id + ' ' + node.title}
            onClick={() => setSelection(node.id)}
          >
            <Icon size={17} />
            <span>
              <small>
                {output ? uiText('成品输出 · ') : ''}#{node.id}
              </small>
              <strong>{node.title}</strong>
            </span>
          </button>
        ),
      },
    };
  });
  if (useCanvas)
    for (const [index, group] of (level?.groups ?? []).entries()) {
      const [x, y, width, height] = group.bounding;
      nodes.push({
        id: '__group__' + index,
        position: { x, y },
        type: 'frame',
        data: { label: group.title },
        className: 'workflow-graph-group',
        style: { width, height },
        zIndex: -1,
        selectable: false,
        focusable: false,
      });
    }
  const edges: Edge[] = graph.edges.map((edge) => {
    const active = selectedOutput
      ? upstream.has(edge.target)
      : edge.source === selection || edge.target === selection;
    return {
      id: JSON.stringify([edge.target, edge.input, edge.source, edge.slot]),
      source: edge.source,
      target: edge.target,
      type: 'smoothstep',
      className: active ? 'is-traced' : '',
      markerEnd: { type: MarkerType.ArrowClosed },
      label: active && !selectedOutput ? edge.input : undefined,
    };
  });
  return (
    <section className="workflow-graph" aria-label={uiText('工作流节点图')}>
      <div className="graph-toolbar">
        {scope && (
          <Button
            small
            onClick={() => {
              setTrail(trail.slice(0, -1));
              setSelection(scope.id);
            }}
          >
            <ArrowLeft size={14} />
            {uiText('上一级')}
          </Button>
        )}
        <NativeSelect
          aria-label={uiText('定位节点')}
          value={selected?.id ?? ''}
          onChange={(event) => locate(event.target.value)}
        >
          <option value="">{uiText('定位节点…')}</option>
          {graph.nodes.map((node) => (
            <option value={node.id} key={node.id}>
              #{node.id} · {node.title}
            </option>
          ))}
        </NativeSelect>
        {canvas && hasApi && (
          <NativeSelect
            aria-label={uiText('节点图布局')}
            value={original ? 'original' : 'api'}
            onChange={(event) => {
              setOriginal(event.target.value === 'original');
              setSelection('');
              setTrail([]);
            }}
          >
            <option value="original">{uiText('原始画布')}</option>
            <option value="api">{uiText('执行流程')}</option>
          </NativeSelect>
        )}
        <div className="graph-zoom">
          <Button
            small
            aria-label={uiText('缩小节点图')}
            onClick={() => void instance.current?.zoomOut()}
          >
            <Minus size={14} />
          </Button>
          <Button
            small
            aria-label={uiText('放大节点图')}
            onClick={() => void instance.current?.zoomIn()}
          >
            <Plus size={14} />
          </Button>
          <Button
            small
            title={uiText('适应画布')}
            aria-label={uiText('适应画布')}
            onClick={() => void instance.current?.fitView({ padding: 0.1 })}
          >
            <Frame size={14} />
          </Button>
        </div>
      </div>
      <div className="graph-workspace">
        <div className="graph-surface">
          <ReactFlow
            key={JSON.stringify([useCanvas, path])}
            nodes={nodes}
            edges={edges}
            nodeTypes={diagramNodeTypes}
            onInit={(flow) => {
              instance.current = flow;
            }}
            fitView
            fitViewOptions={{ padding: 0.1, maxZoom: 1 }}
            minZoom={0.015}
            maxZoom={2}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            edgesFocusable={false}
            elementsSelectable={false}
            deleteKeyCode={null}
            colorMode="system"
          >
            <Background gap={20} size={1} />
          </ReactFlow>
        </div>
        {selected ? (
          <div className="graph-properties">
            {subgraph && (
              <Button
                small
                onClick={() => {
                  setTrail([...trail, { id: selected.id, type: subgraph.id }]);
                  setSelection('');
                }}
              >
                {uiText('展开子图 · {0}', subgraph.name ?? selected.title)}
              </Button>
            )}
            <GraphInspector
              key={selectedId}
              node={selected}
              executionId={selectedId}
              apiNode={Object.hasOwn(template, selectedId) ? template[selectedId] : undefined}
              canvasNode={level?.nodes.find((node) => String(node.id) === selected.id)}
              inputs={graph.edges.filter((edge) => edge.target === selected.id)}
              outputs={graph.edges.filter((edge) => edge.source === selected.id)}
              mappings={mappings}
              managed={(input) => targets.covers({ nodeId: selectedId, input })}
              locate={locate}
              titleFor={(id) => graph.nodes.find((node) => node.id === id)?.title ?? id}
              setConstant={(input, value) => onConstant(selectedId, input, value)}
              bind={(input, source) => onBinding(selectedId, input, source)}
              openParameters={onParameters}
            />
          </div>
        ) : (
          <div className="graph-properties graph-placeholder">
            <WorkflowIcon size={24} />
            <strong>{uiText('节点详情')}</strong>
            <p>{uiText('点击节点查看连接、绑定参数或修改常量。')}</p>
          </div>
        )}
      </div>
    </section>
  );
}
