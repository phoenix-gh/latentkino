/**
 * 主进程中 MCP 服务的生命周期，以及设置页查看、重置令牌的接口。
 *
 * 设置页通过 studio:agent-connection 通道访问，只接受主窗口主框架的请求；
 * 这个通道不经过后台任务进程，也不对 MCP 的外部 agent 开放。
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { Result } from '../shared/domain';
import type { AgentConnectionStatus } from '../shared/agent-connection';
import {
  MCP_DEFAULT_PORT,
  prepareMcpConnection,
  resetMcpToken,
  startMcpServer,
  type McpConnection,
  type StudioMcpServer,
} from './mcp-server';
import { createPreviewLoader } from './mcp-previews';
import { createGraphicCanvasRenderer } from './mcp-canvas-renderer';
import { createGraphicMotionRenderer } from './mcp-motion-renderer';
import {
  graphicMotionSchema,
  motionRenderHash,
  type GraphicMotion,
} from '../features/editing/graphic-motion';

type StudioRequest = (method: string, input?: unknown) => Promise<Result<any>>;

/** 端口来自环境变量 MK_STUDIO_MCP_PORT；取值无效时使用默认端口。 */
function configuredPort() {
  const port = Number(process.env.MK_STUDIO_MCP_PORT ?? MCP_DEFAULT_PORT);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : MCP_DEFAULT_PORT;
}

function disabledReason() {
  if (process.env.MK_STUDIO_MCP === '0') return '已通过环境变量 MK_STUDIO_MCP=0 关闭。';
  // 自动化测试会同时启动多个应用，未指定端口时不开启，避免端口冲突。
  if (process.env.MK_STUDIO_TEST === '1' && !process.env.MK_STUDIO_MCP_PORT)
    return '自动化测试中未开启。';
  return undefined;
}

function describeStartError(error: unknown, port: number) {
  if ((error as NodeJS.ErrnoException)?.code === 'EADDRINUSE')
    return `端口 ${port} 已被其他程序占用，可设置环境变量 MK_STUDIO_MCP_PORT 换一个端口。`;
  return error instanceof Error ? error.message : String(error);
}

export function createMcpHost(options: {
  userDataPath: string;
  version: string;
  request: StudioRequest;
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean;
  log: (event: string, details: unknown) => void;
}) {
  const port = configuredPort();
  // 关闭服务时也准备好令牌，用户可以先在设置页复制配置。
  let connection: McpConnection = prepareMcpConnection(options.userDataPath, port);
  let server: StudioMcpServer | undefined;
  let state: AgentConnectionStatus['state'] = 'starting';
  let reason: string | undefined;

  function status(): AgentConnectionStatus {
    return { state, reason, url: connection.url, token: connection.token };
  }

  const renderGraphicMotion = createGraphicMotionRenderer(options.request);

  async function start() {
    reason = disabledReason();
    if (reason) {
      state = 'disabled';
      return;
    }
    try {
      server = await startMcpServer({
        port,
        token: connection.token,
        version: options.version,
        tools: {
          callStudio: options.request,
          loadPreview: createPreviewLoader(options.request),
          renderGraphicCanvas: createGraphicCanvasRenderer(options.request),
          renderGraphicMotion,
        },
      });
      state = 'running';
      options.log('mcp-started', { url: server.url });
    } catch (error) {
      state = 'failed';
      reason = describeStartError(error, port);
      options.log('mcp-failed', { port, message: reason });
    }
  }

  function resetToken() {
    connection = resetMcpToken(options.userDataPath, port);
    server?.setToken(connection.token);
    options.log('mcp-token-reset', {});
    return status();
  }

  ipcMain.handle('studio:agent-connection', (event, action: unknown) => {
    if (!options.isTrustedSender(event))
      return { ok: false, error: { code: 'INVALID_COMMAND', message: '不支持的操作。' } };
    try {
      if (action === 'get') return { ok: true, value: status() };
      if (action === 'resetToken') return { ok: true, value: resetToken() };
      return { ok: false, error: { code: 'INVALID_COMMAND', message: '不支持的操作。' } };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'AGENT_CONNECTION_FAILED',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  });

  ipcMain.handle(
    'studio:render-graphic-motion',
    async (
      event,
      payload: {
        videoId: string;
        motion: GraphicMotion;
        durationSeconds: number;
        sessionId?: string;
      },
    ) => {
      if (!options.isTrustedSender(event)) {
        return { ok: false, error: { code: 'INVALID_COMMAND', message: '不支持的操作。' } };
      }
      try {
        const parsedMotion = graphicMotionSchema.parse(payload.motion);
        const durationSeconds = Number(payload.durationSeconds);
        const rendered = await renderGraphicMotion({ motion: parsedMotion, durationSeconds });
        try {
          const saved = await options.request('editing.saveGraphicMotion', {
            videoId: payload.videoId,
            motion: parsedMotion,
            videoPath: rendered.videoPath,
            posterDataUrl: rendered.posterDataUrl,
            sessionId: payload.sessionId,
          });
          if (!saved.ok) return saved;
          const renderHash = motionRenderHash(
            parsedMotion,
            Math.round(durationSeconds * 1_000_000),
          );
          return {
            ok: true,
            value: {
              image: saved.value.image,
              videoFileId: saved.value.videoFileId,
              renderHash,
            },
          };
        } finally {
          await rendered.cleanup();
        }
      } catch (error) {
        return {
          ok: false,
          error: {
            code: 'MOTION_RENDER_FAILED',
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    },
  );

  return {
    start,
    close: () => server?.close() ?? Promise.resolve(),
  };
}
