/** 工作流模板的只读辅助：解析 API JSON、节点显示名和成品输出节点识别。 */
import type { ApiWorkflow } from '../../shared/domain';

/** 解析编辑器中的 JSON 文本；不是 API 格式（含 nodes 或为数组）时返回 undefined。 */
export function parseApiWorkflow(text: string): ApiWorkflow | undefined {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !parsed.nodes)
      return parsed as ApiWorkflow;
  } catch {
    return undefined;
  }
  return undefined;
}

export function nodeDisplayName(template: ApiWorkflow, nodeId: string) {
  const node = template[nodeId];
  if (!node) return `${nodeId} · 已不在工作流中`;
  return `${nodeId} · ${node._meta?.title ?? node.class_type}`;
}

export function detectOutputNodes(template: ApiWorkflow) {
  return Object.entries(template)
    .filter(([, node]) => /saveimage|savevideo|videocombine|saveaudio/i.test(node?.class_type))
    .map(([nodeId]) => nodeId);
}
