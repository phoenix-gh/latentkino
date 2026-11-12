/** RunningHub 的类型与常量：界面和后台共用，不能引入 Node 模块。 */
export type RunningHubInstanceType = 'default' | 'plus' | 'ultra';
export const RUNNINGHUB_INSTANCE_TYPES: { value: RunningHubInstanceType; label: string }[] = [
  { value: 'default', label: '24G 显存（默认）' },
  { value: 'plus', label: '48G 显存' },
  { value: 'ultra', label: '84G 显存' },
];
