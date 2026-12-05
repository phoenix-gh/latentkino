/**
 * 设置 → 账号与订阅：展示官网账号登录态、当前会员方案与官方 API 额度，
 * 支持通过系统浏览器前往官网（Google 或邮箱验证）登录/查看交易记录，并支持手动粘贴一次性授权码。
 */
import { useEffect, useState } from 'react';
import { ExternalLink, LogIn, LogOut, Receipt, RefreshCw, ShieldCheck } from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { Input } from '../../components/ui/input';
import { confirmAction } from '../../renderer/dialogs';
import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { Button, unwrap } from '../../renderer/ui';
import type { AccountWebPage, StudioAccountStatus } from '../account/service';
import { SettingsSectionHeading } from './SettingsSectionHeading';

interface AccountSettingsProps {
  onNotice: (message: string) => void;
}

function formatExpiry(expiresAt: string): string {
  if (!expiresAt || expiresAt === 'lifetime') return uiText('永久有效');
  return expiresAt;
}

function formatSyncedTime(isoString: string): string {
  if (!isoString) return uiText('尚未同步');
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return uiText('尚未同步');
  return parsed.toLocaleString(getInterfaceLanguage(), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function resolveWebLocale(): 'zh' | 'en' {
  return getInterfaceLanguage() === 'en' ? 'en' : 'zh';
}

export function AccountSettings({ onNotice }: AccountSettingsProps) {
  const [accountStatus, setAccountStatus] = useState<StudioAccountStatus | null>(null);
  const [manualCredential, setManualCredential] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  const user = accountStatus?.user ?? null;
  const currentPlan = accountStatus?.currentPlan ?? null;
  const isSignedIn = Boolean(accountStatus?.authenticated && user);
  const planDisplayName = currentPlan?.name || user?.planSlug || uiText('开源社区版');

  useEffect(() => {
    let active = true;
    async function loadStatus() {
      try {
        const nextStatus = await unwrap(window.studio.account.status());
        if (active) setAccountStatus(nextStatus);
      } catch (error) {
        if (active) {
          onNotice(error instanceof Error ? error.message : uiText('读取账号状态失败。'));
        }
      }
    }
    void loadStatus();
    const unsubscribe = window.studio.subscribe((event) => {
      if (event?.type === 'account.changed') {
        void loadStatus();
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [onNotice]);

  async function handleOpenWeb(page: AccountWebPage) {
    setBusyAction(true);
    try {
      await unwrap(window.studio.account.openWeb({ page, locale: resolveWebLocale() }));
    } catch (error) {
      onNotice(error instanceof Error ? error.message : uiText('无法打开官网页面。'));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleRefreshAccount() {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const nextStatus = await unwrap(window.studio.account.refresh());
      setAccountStatus(nextStatus);
      onNotice(uiText('账号方案与额度已刷新。'));
    } catch (error) {
      onNotice(error instanceof Error ? error.message : uiText('刷新账号状态失败。'));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleManualAuthorize(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const credential = manualCredential.trim();
    if (!credential || busyAction) return;
    setBusyAction(true);
    try {
      const payload = credential.startsWith('lkd_') ? { code: credential } : { token: credential };
      const nextStatus = await unwrap(window.studio.account.authorize(payload));
      setAccountStatus(nextStatus);
      setManualCredential('');
      onNotice(uiText('官网账号授权成功。'));
    } catch (error) {
      onNotice(error instanceof Error ? error.message : uiText('授权码校验失败，请重试。'));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleLogout() {
    if (busyAction) return;
    const confirmed = await confirmAction(
      uiText('确认退出当前官网账号吗？本地项目、工作流与自有模型配置不会受到影响。'),
    );
    if (!confirmed) return;
    setBusyAction(true);
    try {
      const nextStatus = await unwrap(window.studio.account.logout());
      setAccountStatus(nextStatus);
      onNotice(uiText('已退出官网账号。'));
    } catch (error) {
      onNotice(error instanceof Error ? error.message : uiText('退出登录失败。'));
    } finally {
      setBusyAction(false);
    }
  }

  return (
    <div className="settings-about">
      <SettingsSectionHeading
        title={uiText('账号与订阅')}
        description={uiText(
          '登录 LatentKino 官网账号，同步会员方案、查看交易记录与官方聚合 API 额度。',
        )}
      />

      {isSignedIn && user ? (
        <>
          <section className="panel settings-agent" aria-label={uiText('账号信息')}>
            <div className="settings-agent-header">
              <div className="settings-about-identity">
                <h3>{user.nickname || user.email}</h3>
                <Badge variant="success">
                  <ShieldCheck size={12} aria-hidden="true" />
                  {uiText('已登录')}
                </Badge>
                <Badge variant="secondary">{planDisplayName}</Badge>
              </div>
              <div className="settings-update-actions">
                <Button disabled={busyAction} onClick={() => void handleRefreshAccount()}>
                  <RefreshCw size={14} aria-hidden="true" />
                  {uiText('刷新状态')}
                </Button>
                <Button disabled={busyAction} onClick={() => void handleLogout()}>
                  <LogOut size={14} aria-hidden="true" />
                  {uiText('退出登录')}
                </Button>
              </div>
            </div>

            <dl className="settings-about-meta">
              <div>
                <dt>{uiText('绑定邮箱')}</dt>
                <dd>{user.email}</dd>
              </div>
              <div>
                <dt>{uiText('方案有效期')}</dt>
                <dd>{formatExpiry(user.expiresAt)}</dd>
              </div>
              <div>
                <dt>{uiText('官方 API 积分')}</dt>
                <dd>{user.apiCreditsBalance.toLocaleString()}</dd>
              </div>
              <div>
                <dt>{uiText('登录方式')}</dt>
                <dd>
                  {user.authProviders.length > 0
                    ? user.authProviders
                        .map((provider) => (provider === 'google' ? 'Google' : uiText('邮箱密码')))
                        .join(' / ')
                    : uiText('邮箱密码')}
                </dd>
              </div>
              <div>
                <dt>{uiText('官方网关')}</dt>
                <dd>{accountStatus?.officialApi.gatewayUrl || uiText('未启用（BYOK 模式）')}</dd>
              </div>
              <div>
                <dt>{uiText('上次同步')}</dt>
                <dd>{formatSyncedTime(accountStatus?.syncedAt ?? '')}</dd>
              </div>
            </dl>

            <div className="settings-update-actions">
              <Button primary disabled={busyAction} onClick={() => void handleOpenWeb('billing')}>
                <Receipt size={14} aria-hidden="true" />
                {uiText('查看交易记录与账单')}
              </Button>
              <Button disabled={busyAction} onClick={() => void handleOpenWeb('account')}>
                <ExternalLink size={14} aria-hidden="true" />
                {uiText('打开官网个人中心')}
              </Button>
              <Button disabled={busyAction} onClick={() => void handleOpenWeb('pricing')}>
                <ExternalLink size={14} aria-hidden="true" />
                {uiText('管理或升级方案')}
              </Button>
            </div>
          </section>

          {currentPlan && currentPlan.entitlements.length > 0 && (
            <section className="panel settings-agent" aria-label={uiText('当前方案权益')}>
              <div className="settings-agent-header">
                <h3>{uiText('当前方案权益')}</h3>
                {currentPlan.badge && <Badge variant="secondary">{currentPlan.badge}</Badge>}
              </div>
              <ul className="settings-account-entitlements">
                {currentPlan.entitlements.map((item) => (
                  <li key={item.key} className={item.included ? 'is-included' : 'is-excluded'}>
                    <span>{item.label}</span>
                    {item.value && <small>{item.value}</small>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      ) : (
        <section className="panel settings-agent" aria-label={uiText('官网登录授权')}>
          <div className="settings-agent-header">
            <div className="settings-about-identity">
              <h3>{uiText('尚未登录官网账号')}</h3>
              <Badge variant="secondary">{uiText('本地免费版')}</Badge>
            </div>
            <Button primary disabled={busyAction} onClick={() => void handleOpenWeb('auth')}>
              <LogIn size={14} aria-hidden="true" />
              {uiText('前往官网登录 / 注册')}
            </Button>
          </div>

          <p className="settings-agent-note">
            {uiText(
              '支持在官网使用 Google 一键登录或邮箱验证注册。完成登录后点击「一键授权登录桌面端」即可自动回到应用并同步方案。',
            )}
          </p>

          <form
            className="settings-account-manual"
            onSubmit={(event) => void handleManualAuthorize(event)}
          >
            <Input
              value={manualCredential}
              onChange={(event) => setManualCredential(event.target.value)}
              placeholder={uiText('若未自动回调，可粘贴官网生成的一次性授权码（lkd_...）')}
              aria-label={uiText('桌面端授权码')}
            />
            <Button type="submit" disabled={busyAction || !manualCredential.trim()}>
              {uiText('验证授权码')}
            </Button>
          </form>
        </section>
      )}
    </div>
  );
}
