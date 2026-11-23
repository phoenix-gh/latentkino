import type { Result } from './domain';

/** 设置页展示的 MCP 服务状态与连接信息；令牌只在主进程和用户数据目录的 mcp.json 中保存。 */
export interface AgentConnectionStatus {
  /** disabled 为被环境变量关闭或处于自动化测试；failed 时 reason 说明原因。 */
  state: 'disabled' | 'starting' | 'running' | 'failed';
  url: string;
  token: string;
  reason?: string;
}

export interface AgentConnectionApi {
  get(): Promise<Result<AgentConnectionStatus>>;
  resetToken(): Promise<Result<AgentConnectionStatus>>;
}
