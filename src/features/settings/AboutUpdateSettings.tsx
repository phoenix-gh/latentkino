/**
 * 设置 → 关于与更新：展示 LatentKino 版本与运行平台、自动检查开关、
 * 更新状态与固定占位进度卡片，并复用 UpdateDialog 展示完整日志。
 */
import { useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { Button } from '../../renderer/ui';
import {
  formatByteSize,
  type UpdateMode,
  type UpdateSnapshot,
  type UpdateStatus,
} from '../../shared/updater';
import { SettingsSectionHeading } from './SettingsSectionHeading';
import {
  formatPlatformHint,
  formatReleaseDate,
  ReleaseNotesView,
  UpdateDialog,
} from './UpdateDialog';
import { useUpdaterState } from './useUpdaterState';

interface AboutUpdateSettingsProps {
  onNotice: (message: string) => void;
}

const MODE_LABELS: Record<UpdateMode, string> = {
  'nsis-auto': '自动增量更新',
  'mac-auto': '自动更新',
  'mac-dmg': '安装包引导更新',
  manual: '手动安装包更新',
  disabled: '开发模式（未启用在线更新）',
};

const STATUS_BADGE_LABELS: Record<UpdateStatus, string> = {
  unsupported: '未启用',
  idle: '未检查',
  checking: '检查中',
  'up-to-date': '已是最新',
  available: '有新版本',
  downloading: '下载中',
  downloaded: '已就绪',
  installing: '正在安装',
  error: '检查异常',
};

const STATUS_BADGE_VARIANTS: Record<
  UpdateStatus,
  'success' | 'secondary' | 'destructive' | 'warning'
> = {
  unsupported: 'secondary',
  idle: 'secondary',
  checking: 'secondary',
  'up-to-date': 'success',
  available: 'warning',
  downloading: 'secondary',
  downloaded: 'success',
  installing: 'secondary',
  error: 'destructive',
};

function formatPlatformLabel(platform: string, arch: string): string {
  if (platform === 'win32') return `Windows (${arch})`;
  if (platform === 'darwin') return `macOS (${arch})`;
  return `${platform} (${arch})`;
}

function formatCheckedTime(isoString: string | null): string {
  if (!isoString) return uiText('尚未检查');
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return uiText('尚未检查');
  return date.toLocaleString(getInterfaceLanguage(), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AboutUpdateSettings({ onNotice }: AboutUpdateSettingsProps) {
  const snapshot = useUpdaterState();
  const [busyAction, setBusyAction] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  const isDisabled = !snapshot || snapshot.mode === 'disabled';
  const isChecking = snapshot?.status === 'checking';
  const isDownloading = snapshot?.status === 'downloading';
  const isDownloaded = snapshot?.status === 'downloaded';
  const isInstalling = snapshot?.status === 'installing';
  const isAutoInstallMode = snapshot?.mode === 'nsis-auto' || snapshot?.mode === 'mac-auto';
  const isMacDmgMode = snapshot?.mode === 'mac-dmg';
  const hasNewVersion = Boolean(snapshot?.availableVersion);
  const platformHint = snapshot ? formatPlatformHint(snapshot.mode, snapshot.platform) : '';

  async function handleCheckForUpdates() {
    if (!window.studio?.updater || busyAction) return;
    setBusyAction(true);
    try {
      const next = await window.studio.updater.check();
      if (next.status === 'up-to-date') {
        onNotice(uiText('当前已是最新版本。'));
      } else if (next.status === 'available' && next.availableVersion) {
        onNotice(uiText('发现新版本 v{0}。', next.availableVersion));
      } else if (next.status === 'downloaded' && next.availableVersion) {
        onNotice(uiText('新版本 v{0} 已下载完成。', next.availableVersion));
      }
    } finally {
      setBusyAction(false);
    }
  }

  async function handleToggleAutoCheck(enabled: boolean) {
    if (!window.studio?.updater) return;
    await window.studio.updater.setAutoCheck(enabled);
    onNotice(enabled ? uiText('已开启启动时自动检查更新。') : uiText('已关闭启动时自动检查更新。'));
  }

  async function handleDownload() {
    if (!window.studio?.updater || busyAction) return;
    setBusyAction(true);
    try {
      await window.studio.updater.download();
    } finally {
      setBusyAction(false);
    }
  }

  async function handleCancelDownload() {
    if (!window.studio?.updater) return;
    await window.studio.updater.cancelDownload();
    onNotice(uiText('已取消下载更新。'));
  }

  async function handleSkipVersion(current: UpdateSnapshot) {
    if (!window.studio?.updater || !current.availableVersion) return;
    await window.studio.updater.skipVersion(current.availableVersion);
    onNotice(uiText('已跳过版本 v{0}。', current.availableVersion));
  }

  async function handleInstallNow() {
    if (!window.studio?.updater || busyAction) return;
    setBusyAction(true);
    try {
      await window.studio.updater.installNow();
    } finally {
      setBusyAction(false);
    }
  }

  async function handleToggleInstallOnQuit(enabled: boolean) {
    if (!window.studio?.updater) return;
    await window.studio.updater.setInstallOnQuit(enabled);
  }

  async function handleRevealDownloaded() {
    if (!window.studio?.updater) return;
    await window.studio.updater.revealDownloaded();
  }

  return (
    <div className="settings-about">
      <SettingsSectionHeading
        title={uiText('关于与更新')}
        description={uiText('查看 LatentKino 当前版本、检查新版本并按需下载安装。')}
      />

      <section className="panel settings-agent" aria-label={uiText('版本信息')}>
        <div className="settings-agent-header">
          <div className="settings-about-identity">
            <h3>LatentKino</h3>
            <Badge variant="secondary">{snapshot ? `v${snapshot.currentVersion}` : '—'}</Badge>
            {snapshot && (
              <Badge variant={STATUS_BADGE_VARIANTS[snapshot.status]}>
                {uiText(STATUS_BADGE_LABELS[snapshot.status])}
              </Badge>
            )}
          </div>
          <Button
            disabled={isDisabled || isChecking || isDownloading || isInstalling || busyAction}
            onClick={() => void handleCheckForUpdates()}
          >
            <RefreshCw size={14} aria-hidden="true" />
            {isChecking ? uiText('正在检查…') : uiText('检查更新')}
          </Button>
        </div>

        <dl className="settings-about-meta">
          <div>
            <dt>{uiText('运行环境')}</dt>
            <dd>{snapshot ? formatPlatformLabel(snapshot.platform, snapshot.arch) : '—'}</dd>
          </div>
          <div>
            <dt>{uiText('更新方式')}</dt>
            <dd>{snapshot ? uiText(MODE_LABELS[snapshot.mode]) : '—'}</dd>
          </div>
          <div>
            <dt>{uiText('上次检查')}</dt>
            <dd>{snapshot ? formatCheckedTime(snapshot.lastCheckedAt) : '—'}</dd>
          </div>
        </dl>

        <label className="check-row settings-about-toggle">
          <input
            type="checkbox"
            checked={snapshot?.autoCheck ?? true}
            disabled={isDisabled}
            onChange={(event) => void handleToggleAutoCheck(event.target.checked)}
          />
          <span>{uiText('启动时自动检查更新（仅提示，不自动下载）')}</span>
        </label>
      </section>

      <section
        className="panel settings-agent settings-update-status-card"
        aria-label={uiText('更新状态')}
      >
        <div className="settings-agent-header">
          <h3>{uiText('更新状态')}</h3>
          {snapshot && hasNewVersion && (
            <Button onClick={() => setDialogOpen(true)}>{uiText('查看更新详情')}</Button>
          )}
        </div>

        {!snapshot || snapshot.status === 'unsupported' ? (
          <p className="settings-agent-note">
            {uiText('当前为开发或未打包模式，在线更新已停用；正式安装版支持自主检查与更新。')}
          </p>
        ) : snapshot.status === 'idle' ? (
          <p className="settings-agent-note">
            {uiText('点击右上角「检查更新」获取最新版本信息。')}
          </p>
        ) : snapshot.status === 'checking' ? (
          <p className="settings-agent-note">{uiText('正在安全核对最新版本清单…')}</p>
        ) : snapshot.status === 'up-to-date' ? (
          <p className="settings-agent-note">
            {uiText('当前版本 v{0} 已是最新版本。', snapshot.currentVersion)}
          </p>
        ) : snapshot.status === 'error' && snapshot.error ? (
          <div className="update-error-box" role="alert">
            <p>{uiText(snapshot.error.message)}</p>
            {snapshot.error.details && (
              <details>
                <summary>{uiText('查看错误详情')}</summary>
                <pre>{snapshot.error.details}</pre>
              </details>
            )}
            <div className="settings-update-actions">
              <Button
                primary
                disabled={busyAction}
                onClick={() => void (hasNewVersion ? handleDownload() : handleCheckForUpdates())}
              >
                {hasNewVersion ? uiText('重新下载') : uiText('重新检查')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="settings-update-details">
            <div className="settings-update-version-row">
              <strong>
                {snapshot.availableVersion
                  ? uiText('最新版本 v{0}', snapshot.availableVersion)
                  : uiText('可用更新')}
              </strong>
              {snapshot.releaseDate && (
                <span>{uiText('发布于 {0}', formatReleaseDate(snapshot.releaseDate))}</span>
              )}
              {snapshot.availableVersion &&
                snapshot.skippedVersion === snapshot.availableVersion && (
                  <Badge variant="secondary">{uiText('已跳过提醒')}</Badge>
                )}
            </div>

            <div className="settings-update-notes-preview">
              <ReleaseNotesView notes={snapshot.releaseNotes} />
            </div>

            {isDownloading && snapshot.progress && (
              <div className="update-progress-box" role="status" aria-live="polite">
                <div className="update-progress-bar">
                  <div
                    className="update-progress-fill"
                    style={{
                      width: `${Math.max(2, Math.min(100, snapshot.progress.percent))}%`,
                    }}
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

            {isDownloaded && isAutoInstallMode && (
              <label className="check-row update-install-on-quit">
                <input
                  type="checkbox"
                  checked={snapshot.installOnQuit}
                  disabled={busyAction || isInstalling}
                  onChange={(event) => void handleToggleInstallOnQuit(event.target.checked)}
                />
                <span>{uiText('退出应用时自动安装更新')}</span>
              </label>
            )}

            {platformHint && <p className="update-platform-hint">{platformHint}</p>}

            <div className="settings-update-actions">
              {snapshot.status === 'available' && (
                <>
                  <Button primary disabled={busyAction} onClick={() => void handleDownload()}>
                    <Download size={14} aria-hidden="true" />
                    {uiText('立即下载')}
                  </Button>
                  <Button disabled={busyAction} onClick={() => void handleSkipVersion(snapshot)}>
                    {uiText('跳过此版本')}
                  </Button>
                </>
              )}

              {isDownloading && (
                <Button onClick={() => void handleCancelDownload()}>{uiText('取消下载')}</Button>
              )}

              {isDownloaded && (
                <>
                  <Button primary disabled={busyAction} onClick={() => void handleInstallNow()}>
                    {isAutoInstallMode
                      ? uiText('立即重启并安装')
                      : isMacDmgMode
                        ? uiText('打开安装包并退出')
                        : uiText('打开安装包目录并退出')}
                  </Button>
                  {!isAutoInstallMode && (
                    <Button disabled={busyAction} onClick={() => void handleRevealDownloaded()}>
                      {isMacDmgMode ? uiText('在访达中显示') : uiText('打开所在目录')}
                    </Button>
                  )}
                </>
              )}

              {isInstalling && (
                <Button primary disabled>
                  {uiText('正在准备安装…')}
                </Button>
              )}
            </div>
          </div>
        )}
      </section>

      {dialogOpen && snapshot && (
        <UpdateDialog
          snapshot={snapshot}
          onClose={() => setDialogOpen(false)}
          onNotice={onNotice}
        />
      )}
    </div>
  );
}
