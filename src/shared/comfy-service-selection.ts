/** 工作流归属 ComfyUI，但连接可继承；单次覆盖仅用于本次任务，不能修改系统默认。 */
export function resolveComfyServiceId(
  defaultServiceId?: string,
  workflowServiceId?: string,
  taskServiceId?: string,
): string | undefined {
  return taskServiceId || workflowServiceId || defaultServiceId || undefined;
}
