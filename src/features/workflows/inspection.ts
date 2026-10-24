import type { ApiWorkflow, Entity } from '../../shared/domain';
export interface InspectionIssue {
  kind: 'node' | 'model' | 'unverified' | 'connection';
  nodeId?: string;
  nodeType?: string;
  input?: string;
  value?: string;
  message: string;
}
export interface WorkflowInspection extends Entity {
  workflowId: string;
  serviceId: string;
  checkedAt: string;
  nodeCount: number;
  modelCount: number;
  issues: InspectionIssue[];
}
const modelInput =
  /(?:ckpt|checkpoint|unet|diffusion_model|lora|vae|clip|text_encoder|control_net|controlnet|model)(?:_name|_path|_file)?\d*$/i;
const modelFile = /\.(?:safetensors|ckpt|pt|pth|bin|gguf|onnx)$/i;
const path = (value: string) => value.replace(/\\/g, '/');
export function inspectWorkflow(
  template: ApiWorkflow,
  info: Record<string, any>,
): Pick<WorkflowInspection, 'nodeCount' | 'modelCount' | 'issues'> {
  const issues: InspectionIssue[] = [];
  let modelCount = 0;
  for (const [nodeId, node] of Object.entries(template)) {
    const definition = info[node.class_type];
    if (!definition) {
      issues.push({
        kind: 'node',
        nodeId,
        nodeType: node.class_type,
        message: `节点 #${nodeId}：${node.class_type} 未加载`,
      });
      continue;
    }
    const inputs = { ...definition.input?.required, ...definition.input?.optional };
    for (const [input, value] of Object.entries(node.inputs)) {
      const schema = inputs[input],
        options = Array.isArray(schema?.[0])
          ? schema[0]
          : schema?.[0] === 'COMBO'
            ? schema[1]?.options
            : undefined;
      if (
        Array.isArray(value) &&
        ['MODEL', 'CLIP', 'VAE', 'CONTROL_NET', 'CONDITIONING'].includes(schema?.[0])
      )
        continue;
      const isModel =
        modelInput.test(input) ||
        (typeof value === 'string' && modelFile.test(value)) ||
        (Array.isArray(options) && options.some((v) => typeof v === 'string' && modelFile.test(v)));
      if (!isModel) continue;
      modelCount++;
      if (Array.isArray(options) && typeof value === 'string') {
        if (!options.some((v) => typeof v === 'string' && path(v) === path(value)))
          issues.push({
            kind: 'model',
            nodeId,
            nodeType: node.class_type,
            input,
            value,
            message: `节点 #${nodeId} ${input}：未找到模型 ${value}`,
          });
      } else
        issues.push({
          kind: 'unverified',
          nodeId,
          nodeType: node.class_type,
          input,
          value: typeof value === 'string' ? value : undefined,
          message: `节点 #${nodeId} ${input}：${Array.isArray(value) ? '模型由其他节点动态提供' : '节点未提供模型列表'}，无法确认`,
        });
    }
  }
  return {
    nodeCount: new Set(Object.values(template).map((n) => n.class_type)).size,
    modelCount,
    issues,
  };
}
