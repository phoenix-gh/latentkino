import dagre from '@dagrejs/dagre';
import type { ApiWorkflow } from '../../../shared/domain';
import { canvasLinks, type CanvasLevel } from '../canvas-workflow';
import { isNodeLink } from '../list-bindings';

export interface DiagramNode {
  id: string;
  title: string;
  type: string;
  point?: { x: number; y: number };
}
export interface DiagramEdge {
  source: string;
  target: string;
  slot: number;
  input: string;
}
export const CARD_WIDTH = 192;
export const CARD_HEIGHT = 58;

// 优先展示作者命名。没有自定义标题时，常见节点用操作名称帮助读图，详情仍保留原始类型。
const nodeLabels: Record<string, string> = {
  LoadImage: '读取图片',
  ImageScale: '调整图像尺寸',
  SaveImage: '保存图片',
  LoadVideo: '读取视频',
  CreateVideo: '合成视频',
  SaveVideo: '保存视频',
  CheckpointLoaderSimple: '加载基础模型',
  UNETLoader: '加载扩散模型',
  LoraLoaderModelOnly: '加载 LoRA',
  CLIPLoader: '加载文本编码器',
  CLIPTextEncode: '编码提示词',
  VAELoader: '加载 VAE',
  VAEDecode: '解码图像',
  VAEDecodeAudio: '解码音频',
  VAEEncode: '编码图像',
  KSampler: '采样生成',
  SamplerCustomAdvanced: '执行自定义采样',
  KSamplerSelect: '选择采样器',
  BasicScheduler: '设置采样调度',
  RandomNoise: '生成随机噪声',
  ResolutionSelector: '选择分辨率',
  MiniMaxH3ImageToVideo: '准备 H3 图生视频条件',
  MiniMaxH3ReferenceToVideo: '准备 H3 参考素材条件',
  ComfyMathExpression: '计算表达式',
  PrimitiveStringMultiline: '文本输入',
};

function diagramTitle(type: string, title?: string) {
  if (title && title !== type) return title;
  return Object.hasOwn(nodeLabels, type) ? nodeLabels[type] : type;
}

export function describeDiagram(
  template: ApiWorkflow,
  canvas?: CanvasLevel,
  definitions?: { id: string; name?: string }[],
) {
  const nodes: DiagramNode[] = [];
  const edges: DiagramEdge[] = [];
  if (canvas) {
    for (const node of canvas.nodes)
      nodes.push({
        id: String(node.id),
        type: node.type,
        title: diagramTitle(
          node.type,
          node.title || definitions?.find((def) => def.id === node.type)?.name,
        ),
        point: node.pos && { x: node.pos[0], y: node.pos[1] },
      });
    for (const [boundary, title] of [
      [canvas.inputNode, '子图输入'],
      [canvas.outputNode, '子图输出'],
    ] as const) {
      if (boundary)
        nodes.push({
          id: String(boundary.id),
          title,
          type: title,
          point: boundary.bounding && { x: boundary.bounding[0], y: boundary.bounding[1] },
        });
    }
    const byId = new Map(canvas.nodes.map((n) => [String(n.id), n]));
    const ids = new Set(nodes.map((n) => n.id));
    for (const link of canvasLinks(canvas)) {
      const target = byId.get(link.target);
      const name = target?.inputs?.[link.input]?.name ?? canvas.outputs?.[link.input]?.name;
      if (ids.has(link.target) && ids.has(link.source))
        edges.push({ ...link, input: name ?? String(link.input) });
    }
  } else {
    for (const [id, node] of Object.entries(template)) {
      nodes.push({
        id,
        type: node.class_type,
        title: diagramTitle(node.class_type, node._meta?.title),
      });
      for (const [input, value] of Object.entries(node.inputs)) {
        if (isNodeLink(template, value))
          edges.push({ source: value[0], slot: value[1], target: id, input });
      }
    }
  }
  return { nodes, edges };
}

export function positionDiagram(nodes: DiagramNode[], edges: DiagramEdge[], original: boolean) {
  if (original && nodes.every((node) => node.point))
    return new Map(nodes.map((node) => [node.id, node.point!]));
  const graph = new dagre.graphlib.Graph().setGraph({ rankdir: 'LR', ranksep: 76, nodesep: 36 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const node of nodes) graph.setNode(node.id, { width: CARD_WIDTH, height: CARD_HEIGHT });
  for (const edge of edges) graph.setEdge(edge.source, edge.target);
  dagre.layout(graph);
  return new Map(
    nodes.map((node) => {
      const point = graph.node(node.id);
      return [node.id, { x: point.x - CARD_WIDTH / 2, y: point.y - CARD_HEIGHT / 2 }];
    }),
  );
}
