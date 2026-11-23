export const colabScriptActions = ['build', 'capture', 'upgrade', 'start'] as const;
export type ColabScriptAction = (typeof colabScriptActions)[number];
export const colabScriptLabels: Record<ColabScriptAction, string> = {
  build: '构建快照',
  capture: '更新快照',
  upgrade: '升级快照',
  start: '启动 ComfyUI',
};
