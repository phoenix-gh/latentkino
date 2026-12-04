/**
 * 客户端更新详情弹窗：安全渲染更新说明，提供下载、取消、跳过和重启安装操作。
 * 与「设置 → 关于与更新」共享同一主进程状态机，不独立维护业务规则。
 */
import { useState } from 'react';
import { Badge } from '../../components/ui/badge';
import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { Button, Modal } from '../../renderer/ui';
import { formatByteSize, type UpdateMode, type UpdateSnapshot } from '../../shared/updater';

interface UpdateDialogProps {
  snapshot: UpdateSnapshot;
  onClose: () => void;
  onNotice?: (message: string) => void;
}

type NoteBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; text: string };

/** 将常见 Markdown 更新日志解析为受控结构，避免注入原始 HTML。 */
function parseReleaseNotesBlocks(markdown: string): NoteBlock[] {
  const lines = markdown.trim().split(/\r?\n/);
  const blocks: NoteBlock[] = [];
  let listItems: string[] = [];

  function flushList() {
    if (listItems.length > 0) {
      blocks.push({ kind: 'list', items: listItems });
      listItems = [];
    }
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }
    if (/^#{1,3}\s+/.test(line)) {
      flushList();
      blocks.push({ kind: 'heading', text: line.replace(/^#{1,3}\s+/, '') });
      continue;
    }
    if (/^[-*•]\s+/.test(line)) {
      listItems.push(line.replace(/^[-*•]\s+/, ''));
      continue;
    }
    flushList();
    blocks.push({ kind: 'paragraph', text: line });
  }
  flushList();
  return blocks;
}

export function formatPlatformHint(mode: UpdateMode, platform: string): string {
  if (platform === 'darwin' && mode === 'mac-dmg') {
    return uiText(
      '打开安装包后将 LatentKino 拖入「应用程序」覆盖；首次打开新版若系统提示访问钥匙串，请输入登录密码并点「始终允许」以保留已保存的 API 密钥。',
    );
  }
  if (platform === 'win32') {
    return uiText('升级安装时如遇 Windows 安全提示，点击「更多信息 → 仍要运行」即可继续。');
  }
  return '';
}

export function formatReleaseDate(isoString: string | null): string {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(getInterfaceLanguage(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function ReleaseNotesView({ notes }: { notes: string }) {
  const blocks = parseReleaseNotesBlocks(notes);
  if (blocks.length === 0) {
    return <p className="update-notes-empty">{uiText('此版本暂无详细更新说明。')}</p>;
  }
  return (
    <div className="update-notes-body">
      {blocks.map((block, index) => {
        if (block.kind === 'heading') {
          return <h4 key={index}>{block.text}</h4>;
        }
        if (block.kind === 'list') {
          return (
            <ul key={index}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>{item}</li>
              ))}
            </ul>
          );
        }
        return <p key={index}>{block.text}</p>;
      })}
    </div>
  );
}

export function UpdateDialog({ snapshot, onClose, onNotice }: UpdateDialogProps) {
  const [submitting, setSubmitting] = useState(false);

  const isAutoInstallMode = snapshot.mode === 'nsis-auto' || snapshot.mode === 'mac-auto';
  const isMacDmgMode = snapshot.mode === 'mac-dmg';
  const isDownloading = snapshot.status === 'downloading';
  const isDownloaded = snapshot.status === 'downloaded';
  const isInstalling = snapshot.status === 'installing';
  const canDownload =
    Boolean(snapshot.availableVersion) &&
    (snapshot.status === 'available' || snapshot.status === 'error');
  const platformHint = formatPlatformHint(snapshot.mode, snapshot.platform);
  const formattedDate = formatReleaseDate(snapshot.releaseDate);
  const versionTitle = snapshot.availableVersion
    ? uiText('发现新版本 v{0}', snapshot.availableVersion)
    : uiText('软件更新');

  async function handleDownload() {
    setSubmitting(true);
    try {
      await window.studio.updater.download();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelDownload() {
    setSubmitting(true);
    try {
      await window.studio.updater.cancelDownload();
      onNotice?.(uiText('已取消下载更新。'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSkipVersion() {
    if (!snapshot.availableVersion) return;
    setSubmitting(true);
    try {
      await window.studio.updater.skipVersion(snapshot.availableVersion);
      onNotice?.(uiText('已跳过版本 v{0}。', snapshot.availableVersion));
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleInstallNow() {
    setSubmitting(true);
    try {
      await window.studio.updater.installNow();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleInstallOnQuit(checked: boolean) {
    await window.studio.updater.setInstallOnQuit(checked);
  }

  async function handleRevealDownloaded() {
    await window.studio.updater.revealDownloaded();
  }

  return (
    <Modal title={versionTitle} onClose={onClose}>
      <div className="update-dialog-body">
        <div className="update-dialog-meta">
          <Badge variant="secondary">
            v{snapshot.currentVersion}
            {snapshot.availableVersion ? ` → v${snapshot.availableVersion}` : ''}
          </Badge>
          {formattedDate && (
            <span className="update-dialog-date">{uiText('发布于 {0}', formattedDate)}</span>
          )}
        </div>

        <div className="update-dialog-notes" aria-label={uiText('更新日志')}>
          <ReleaseNotesView notes={snapshot.releaseNotes} />
        </div>

        {isDownloading && snapshot.progress && (
          <div className="update-progress-box" role="status" aria-live="polite">
            <div className="update-progress-bar">
              <div
                className="update-progress-fill"
                style={{ width: `${Math.max(2, Math.min(100, snapshot.progress.percent))}%` }}
              />
            </div>
            <div className="update-progress-text">
              <span>
                {formatByteSize(snapshot.progress.transferredBytes)}
                {snapshot.progress.totalBytes > 0
                  ? ` / ${formatByteSize(snapshot.progress.totalBytes)}`
                  : ''}
              </span>
              <span>
                {snapshot.progress.percent}%
                {snapshot.progress.bytesPerSecond > 0
                  ? ` · ${formatByteSize(snapshot.progress.bytesPerSecond)}/s`
                  : ''}
              </span>
            </div>
          </div>
        )}

        {snapshot.status === 'error' && snapshot.error && (
          <div className="update-error-box" role="alert">
            <p>{uiText(snapshot.error.message)}</p>
            {snapshot.error.details && (
              <details>
                <summary>{uiText('查看错误详情')}</summary>
                <pre>{snapshot.error.details}</pre>
              </details>
            )}
          </div>
        )}

        {isDownloaded && isAutoInstallMode && (
          <label className="check-row update-install-on-quit">
            <input
              type="checkbox"
              checked={snapshot.installOnQuit}
              disabled={submitting || isInstalling}
              onChange={(event) => void handleToggleInstallOnQuit(event.target.checked)}
            />
            <span>{uiText('退出应用时自动安装更新')}</span>
          </label>
        )}

        {platformHint && <p className="update-platform-hint">{platformHint}</p>}

        <div className="actions update-dialog-actions">
          {canDownload && (
            <>
              {snapshot.availableVersion && (
                <Button disabled={submitting} onClick={() => void handleSkipVersion()}>
                  {uiText('跳过此版本')}
                </Button>
              )}
              <Button disabled={submitting} onClick={onClose}>
                {uiText('稍后再说')}
              </Button>
              <Button primary disabled={submitting} onClick={() => void handleDownload()}>
                {snapshot.status === 'error' ? uiText('重新下载') : uiText('立即下载')}
              </Button>
            </>
          )}

          {isDownloading && (
            <>
              <Button disabled={submitting} onClick={() => void handleCancelDownload()}>
                {uiText('取消下载')}
              </Button>
              <Button primary onClick={onClose}>
                {uiText('后台下载')}
              </Button>
            </>
          )}

          {isDownloaded && (
            <>
              {!isAutoInstallMode && (
                <Button disabled={submitting} onClick={() => void handleRevealDownloaded()}>
                  {isMacDmgMode ? uiText('在访达中显示') : uiText('打开所在目录')}
                </Button>
              )}
              <Button disabled={submitting} onClick={onClose}>
                {uiText('稍后再说')}
              </Button>
              <Button primary disabled={submitting} onClick={() => void handleInstallNow()}>
                {isAutoInstallMode
                  ? uiText('立即重启并安装')
                  : isMacDmgMode
                    ? uiText('打开安装包并退出')
                    : uiText('打开安装包目录并退出')}
              </Button>
            </>
          )}

          {isInstalling && (
            <Button primary disabled>
              {uiText('正在准备安装…')}
            </Button>
          )}

          {!canDownload && !isDownloading && !isDownloaded && !isInstalling && (
            <Button onClick={onClose}>{uiText('关闭')}</Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
