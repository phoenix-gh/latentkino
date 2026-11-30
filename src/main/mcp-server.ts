/**
 * 供外部 agent 连接的本地 MCP 服务（Streamable HTTP）。
 *
 * - 只监听 127.0.0.1，并校验 Host 头，防止网页通过 DNS 重绑定访问；
 * - 每个请求必须携带 Bearer 令牌。令牌和地址写在用户数据目录的 mcp.json，由用户复制到 agent 配置；
 * - 采用无状态模式：每个 HTTP 请求新建一组 McpServer 与传输，开发时替换后台进程不影响连接。
 *
 * 服务本身不含业务规则，工具定义见 mcp-tools，执行转发给后台任务进程。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  READ_ONLY,
  registerToolboxTools,
  textResult,
  type StudioToolDependencies,
} from './mcp-tools';
import { registerTemplateTools } from './mcp-template-tools';
import { registerAssetTools } from './mcp-asset-tools';
import { registerProjectTools } from './mcp-project-tools';
import { registerVideoCreationTools } from './mcp-video-creation-tools';
import { registerEditingTools } from './mcp-editing-tools';
import { registerPublishTools } from './mcp-publish-tools';
import { registerStudioPrompts } from './mcp-prompts';
import usageGuide from '../features/agent/usage-guide.md?raw';

export const MCP_DEFAULT_PORT = 47821;
export const MCP_CONNECTION_FILE = 'mcp.json';
const MCP_PATH = '/mcp';
/** 请求体上限；当前工具的参数都很小，超过说明请求异常。 */
const MAX_BODY_BYTES = 1024 * 1024;

export type McpConnection = { url: string; token: string };

export type StudioMcpServer = {
  url: string;
  /** 重置令牌后立即换用新令牌，旧令牌的请求从此被拒绝。 */
  setToken(token: string): void;
  close(): Promise<void>;
};

export function mcpUrl(port: number) {
  return `http://127.0.0.1:${port}${MCP_PATH}`;
}

function writeMcpConnection(userDataPath: string, connection: McpConnection) {
  const path = join(userDataPath, MCP_CONNECTION_FILE);
  writeFileSync(path, JSON.stringify(connection, null, 2) + '\n', { mode: 0o600 });
}

function createToken() {
  return randomBytes(32).toString('hex');
}

/**
 * 读取或创建连接信息。令牌只在首次生成，之后保持不变，agent 配置不用每次启动都改；
 * 地址随本次端口更新。
 */
export function prepareMcpConnection(userDataPath: string, port: number): McpConnection {
  const path = join(userDataPath, MCP_CONNECTION_FILE);
  let token = '';
  if (existsSync(path)) {
    try {
      const saved = JSON.parse(readFileSync(path, 'utf8')) as Partial<McpConnection>;
      if (typeof saved.token === 'string' && /^[0-9a-f]{64}$/.test(saved.token)) {
        token = saved.token;
      }
    } catch {
      // 文件损坏时重新生成令牌，用户需要更新 agent 配置。
    }
  }
  const connection = { url: mcpUrl(port), token: token || createToken() };
  writeMcpConnection(userDataPath, connection);
  return connection;
}

/** 生成并保存新令牌；已配置的 agent 需要换成新令牌才能继续连接。 */
export function resetMcpToken(userDataPath: string, port: number): McpConnection {
  const connection = { url: mcpUrl(port), token: createToken() };
  writeMcpConnection(userDataPath, connection);
  return connection;
}

export function startMcpServer(options: {
  port: number;
  token: string;
  version: string;
  tools: StudioToolDependencies;
}): Promise<StudioMcpServer> {
  const allowedHosts = new Set([`127.0.0.1:${options.port}`, `localhost:${options.port}`]);
  let expectedToken = Buffer.from(options.token);

  function isAuthorized(header: string | undefined) {
    const match = /^Bearer\s+(.+)$/i.exec(header ?? '');
    if (!match) return false;
    const provided = Buffer.from(match[1].trim());
    return provided.length === expectedToken.length && timingSafeEqual(provided, expectedToken);
  }

  async function handleMcpRequest(request: IncomingMessage, response: ServerResponse) {
    const body = await readJsonBody(request);
    if (body === undefined) {
      sendJsonRpcError(response, 400, -32700, '请求体不是有效的 JSON。');
      return;
    }
    const server = new McpServer(
      { name: 'mk-video-studio', version: options.version },
      {
        instructions:
          '需要了解应用的制作流程、创作方案或提示词模板如何生效时，请阅读 get_usage_guide。',
      },
    );
    server.registerTool(
      'get_usage_guide',
      {
        title: '应用使用指南',
        description:
          '了解 MK Video Studio 如何组织项目、视频和素材，提示词模板如何选取、填入上下文并用于生成，以及编辑单集内容和修改共用模板各会影响哪些作品。',
        annotations: READ_ONLY,
      },
      () => textResult(usageGuide),
    );
    registerToolboxTools(server, options.tools);
    registerTemplateTools(server, options.tools);
    registerProjectTools(server, options.tools);
    registerAssetTools(server, options.tools);
    registerVideoCreationTools(server, options.tools);
    registerEditingTools(server, options.tools);
    registerPublishTools(server, options.tools);
    registerStudioPrompts(server);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    // 响应结束后释放本次请求的服务实例。
    response.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(request, response, body);
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (!allowedHosts.has(request.headers.host ?? '')) {
      sendText(response, 403, 'Forbidden');
      return;
    }
    if ((request.url ?? '').split('?')[0] !== MCP_PATH) {
      sendText(response, 404, 'Not found');
      return;
    }
    if (!isAuthorized(request.headers.authorization)) {
      response.setHeader('WWW-Authenticate', 'Bearer');
      sendJsonRpcError(response, 401, -32001, '缺少或错误的访问令牌，请查看 mcp.json。');
      return;
    }
    // 无状态模式不提供服务端推送流，也没有会话可以结束。
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      sendJsonRpcError(response, 405, -32000, '只支持 POST 请求。');
      return;
    }
    await handleMcpRequest(request, response);
  }

  const httpServer = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) sendJsonRpcError(response, 500, -32603, 'MCP 服务内部错误。');
      else response.end();
    });
  });

  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(options.port, '127.0.0.1', () => {
      httpServer.off('error', reject);
      resolve({
        url: mcpUrl(options.port),
        setToken(token) {
          expectedToken = Buffer.from(token);
        },
        close: () =>
          new Promise<void>((done) => {
            httpServer.closeAllConnections();
            httpServer.close(() => done());
          }),
      });
    });
  });
}

/** 读取并解析 JSON 请求体；超过上限或格式错误时返回 undefined。 */
async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

function sendText(response: ServerResponse, status: number, text: string) {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end(text);
}

function sendJsonRpcError(response: ServerResponse, status: number, code: number, message: string) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
}
