/**
 * 设置 → 外部 Agent：查看 MCP 服务状态，复制或重置访问令牌，并给出各 agent 的接入步骤。
 * 配置片段直接填入本机的地址和令牌；令牌隐藏时片段中也显示为掩码，复制时始终是完整内容。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { Copy, Eye, EyeOff, RotateCcw } from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { Input } from '../../components/ui/input';
import { confirmAction } from '../../renderer/dialogs';
import { Button, copyText, unwrap, type ViewProps } from '../../renderer/ui';
import type { AgentConnectionStatus } from '../../shared/agent-connection';
import { SettingsSectionHeading } from './SettingsSectionHeading';

type AgentGuide = {
  key: string;
  label: string;
  steps: string[];
  snippetLabel: string;
  snippet: (url: string, token: string) => string;
};

const SERVER_NAME = 'mk-video-studio';
const TOKEN_MASK = '•'.repeat(24);

const STATE_LABELS: Record<AgentConnectionStatus['state'], string> = {
  running: '运行中',
  starting: '启动中',
  failed: '启动失败',
  disabled: '未启用',
};

const STATE_VARIANTS: Record<
  AgentConnectionStatus['state'],
  'success' | 'secondary' | 'destructive' | 'warning'
> = {
  running: 'success',
  starting: 'secondary',
  failed: 'destructive',
  disabled: 'warning',
};

/**
 * 配置片段的 JSON 写法：只含简单值的数组和对象写在同一行（如 args、env），
 * 嵌套结构仍逐层缩进，片段短而且可以直接粘贴。
 */
function compactJson(value: unknown, indent = ''): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const isArray = Array.isArray(value);
  const entries: [string | null, unknown][] = isArray
    ? value.map((item) => [null, item])
    : Object.entries(value);
  const nextIndent = indent + '  ';
  const renderEntry = ([key, item]: [string | null, unknown]) => {
    const prefix = key === null ? '' : `${JSON.stringify(key)}: `;
    return prefix + compactJson(item, nextIndent);
  };
  const isLeaf = entries.every(([, item]) => item === null || typeof item !== 'object');
  if (isLeaf) {
    const inline = entries.map(renderEntry).join(', ');
    return isArray ? `[${inline}]` : `{ ${inline} }`;
  }
  const body = entries.map((entry) => nextIndent + renderEntry(entry)).join(',\n');
  return isArray ? `[\n${body}\n${indent}]` : `{\n${body}\n${indent}}`;
}

/** Antigravity 的远程 MCP 使用 serverUrl 与 headers，直接连接，不需要转接程序。 */
function antigravitySnippet(url: string, token: string) {
  const config = {
    mcpServers: {
      [SERVER_NAME]: { serverUrl: url, headers: { Authorization: `Bearer ${token}` } },
    },
  };
  return compactJson(config);
}

function claudeCodeSnippet(url: string, token: string) {
  return `claude mcp add --scope user --transport http ${SERVER_NAME} ${url} --header "Authorization: Bearer ${token}"`;
}

/** Codex 的 config.toml：有 url 即为 Streamable HTTP，请求头写在 http_headers 中。 */
function codexSnippet(url: string, token: string) {
  return [
    `[mcp_servers.${SERVER_NAME}]`,
    `url = "${url}"`,
    `http_headers = { Authorization = "Bearer ${token}" }`,
  ].join('\n');
}

function cursorSnippet(url: string, token: string) {
  const config = {
    mcpServers: {
      [SERVER_NAME]: { url, headers: { Authorization: `Bearer ${token}` } },
    },
  };
  return compactJson(config);
}

function genericSnippet(url: string, token: string) {
  return [
    uiText('传输方式：Streamable HTTP'),
    uiText('服务地址：{0}', url),
    uiText('请求头：Authorization: Bearer {0}', token),
  ].join('\n');
}

const AGENT_GUIDES: AgentGuide[] = [
  {
    key: 'antigravity',
    label: 'Antigravity',
    steps: [
      '把下面的内容合并到 ~/.gemini/config/mcp_config.json 的 mcpServers 中。',
      '保存后在“⋯ → MCP Servers”中确认出现 toolbox_ 开头的工具。',
    ],
    snippetLabel: '配置',
    snippet: antigravitySnippet,
  },
  {
    key: 'claude-code',
    label: 'Claude Code',
    steps: ['在终端运行下面的命令。', '运行 claude mcp list，确认 mk-video-studio 已连接。'],
    snippetLabel: '命令',
    snippet: claudeCodeSnippet,
  },
  {
    key: 'codex',
    label: 'Codex',
    steps: [
      '把下面的内容加到 ~/.codex/config.toml 末尾（没有就新建）。',
      '重新启动 Codex，输入 /mcp 确认 mk-video-studio 已连接并列出工具。',
    ],
    snippetLabel: '配置',
    snippet: codexSnippet,
  },
  {
    key: 'cursor',
    label: 'Cursor',
    steps: [
      '把下面的内容合并到 ~/.cursor/mcp.json 的 mcpServers 中。',
      '在 Cursor 设置 → MCP 中确认 mk-video-studio 已启用。',
    ],
    snippetLabel: '配置',
    snippet: cursorSnippet,
  },
  {
    key: 'generic',
    label: '其他',
    steps: [
      '选择 Streamable HTTP 传输，填写下面的地址和请求头。',
      '只支持 stdio 的 agent，可用 npx mcp-remote <地址> --header "Authorization: Bearer <令牌>" 转接。',
    ],
    snippetLabel: '连接信息',
    snippet: genericSnippet,
  },
];

export function AgentConnectionSettings({
  onNotice,
  ...view
}: ViewProps & { onNotice: (message: string) => void }) {
  const [connection, setConnection] = useState<AgentConnectionStatus | null>(null);
  const [tokenVisible, setTokenVisible] = useState(false);
  const [selectedGuide, setSelectedGuide] = useState(AGENT_GUIDES[0].key);

  const displayToken = connection ? (tokenVisible ? connection.token : TOKEN_MASK) : '';

  // 进入页面时读取一次；服务仍在启动时稍后再读，直到得到最终状态。
  useEffect(() => {
    if (connection && connection.state !== 'starting') return;
    let active = true;
    const timer = setTimeout(
      () => {
        void window.studio.agentConnection.get().then((result) => {
          if (!active) return;
          if (result.ok) setConnection(result.value);
          else onNotice(result.error.message);
        });
      },
      connection ? 1000 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [connection, onNotice]);

  async function copyValue(text: string, label: string) {
    try {
      await copyText(text);
      onNotice(uiText('已复制{0}。', uiText(label)));
    } catch {
      onNotice(uiText('未能复制{0}，请手动选择文字复制。', uiText(label)));
    }
  }

  function resetToken() {
    return view.run(async () => {
      const confirmed = await confirmAction(
        uiText('重置后旧令牌立即失效，已接入的 agent 需要换成新令牌才能继续连接。'),
        { title: uiText('重置访问令牌'), confirmLabel: uiText('重置') },
      );
      if (!confirmed) return;
      setConnection(await unwrap(window.studio.agentConnection.resetToken()));
      onNotice(uiText('访问令牌已重置，请更新 agent 中的配置。'));
    });
  }

  if (!connection) {
    return (
      <SettingsSectionHeading
        title={uiText('外部 Agent')}
        description={uiText('通过 MCP 让外部 agent 读取工具箱参数、提示词规则和生成历史。')}
      />
    );
  }

  const activeGuide = AGENT_GUIDES.find((guide) => guide.key === selectedGuide) ?? AGENT_GUIDES[0];
  const snippetName = uiText(
    '{0}的{1}',
    uiText(activeGuide.label),
    uiText(activeGuide.snippetLabel),
  );

  return (
    <>
      <SettingsSectionHeading
        title={uiText('外部 Agent')}
        description={uiText(
          '通过 MCP 让外部 agent 读取工具箱参数、提示词规则和生成历史，帮你优化提示词。',
        )}
      />
      <section className="panel settings-agent" aria-label={uiText('MCP 连接')}>
        <header className="settings-agent-header">
          <h3>{uiText('连接信息')}</h3>
          <Badge variant={STATE_VARIANTS[connection.state]} title={connection.reason}>
            {uiText(STATE_LABELS[connection.state])}
          </Badge>
        </header>
        <div className="settings-agent-rows">
          <span>{uiText('地址')}</span>
          <Input className="h-8" value={connection.url} readOnly aria-label={uiText('服务地址')} />
          <div className="settings-agent-actions">
            <Button
              small
              aria-label={uiText('复制服务地址')}
              title={uiText('复制')}
              onClick={() => copyValue(connection.url, uiText('服务地址'))}
            >
              <Copy size={14} />
            </Button>
          </div>
          <span>{uiText('令牌')}</span>
          <Input className="h-8" value={displayToken} readOnly aria-label={uiText('访问令牌')} />
          <div className="settings-agent-actions">
            <Button
              small
              aria-label={tokenVisible ? uiText('隐藏令牌') : uiText('显示令牌')}
              title={tokenVisible ? uiText('隐藏') : uiText('显示')}
              onClick={() => setTokenVisible((visible) => !visible)}
            >
              {tokenVisible ? <EyeOff size={14} /> : <Eye size={14} />}
            </Button>
            <Button
              small
              aria-label={uiText('复制访问令牌')}
              title={uiText('复制')}
              onClick={() => copyValue(connection.token, uiText('访问令牌'))}
            >
              <Copy size={14} />
            </Button>
            <Button
              small
              aria-label={uiText('重置令牌')}
              title={uiText('生成新令牌，旧令牌立即失效')}
              disabled={view.busy}
              onClick={resetToken}
            >
              <RotateCcw size={14} />
              {uiText('重置')}
            </Button>
          </div>
        </div>
        <p className="settings-agent-note">{uiText('令牌只保存在本机，泄露后请立即重置。')}</p>
      </section>

      <section className="panel settings-agent" aria-label={uiText('接入说明')}>
        <header className="settings-agent-header">
          <h3>{uiText('接入方式')}</h3>
          <div className="settings-agent-switch" role="tablist" aria-label={uiText('选择 agent')}>
            {AGENT_GUIDES.map((guide) => (
              <button
                key={guide.key}
                type="button"
                role="tab"
                aria-selected={guide.key === activeGuide.key}
                onClick={() => setSelectedGuide(guide.key)}
              >
                {uiText(guide.label)}
              </button>
            ))}
          </div>
        </header>
        <ol className="settings-agent-steps">
          {activeGuide.steps.map((step) => (
            <li key={step}>{uiText(step)}</li>
          ))}
        </ol>
        <div className="settings-agent-code">
          <pre aria-label={snippetName}>{activeGuide.snippet(connection.url, displayToken)}</pre>
          <Button
            small
            aria-label={uiText('复制{0}', uiText(activeGuide.snippetLabel))}
            title={uiText('复制{0}', uiText(activeGuide.snippetLabel))}
            onClick={() =>
              copyValue(activeGuide.snippet(connection.url, connection.token), snippetName)
            }
          >
            <Copy size={14} />
            {uiText('复制')}
          </Button>
        </div>
      </section>
    </>
  );
}
