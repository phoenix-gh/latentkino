/**
 * 云 GPU 开机到关机运行时间、消耗估算与视频产出展示组件。
 * 供仙宫云卡片/详情与 Google Colab 卡片/设置共用。
 */
import React, { useEffect, useState } from 'react';
import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import {
  computeSessionCost,
  formatSessionCost,
  formatSessionDuration,
  formatVideoSeconds,
  type CloudSessionSummary,
} from '../../shared/cloud-sessions';

function useLiveNow(active: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return undefined;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [active]);

  return nowMs;
}

function resolveDurationMs(session: CloudSessionSummary, nowMs: number): number {
  if (!session.active) return session.durationMs;
  const startMs = Date.parse(session.startedAt);
  if (!Number.isFinite(startMs)) return session.durationMs;
  return Math.max(0, nowMs - startMs);
}

/** 渲染在云 GPU 卡片 cloud-facts 中的本次/上次开机摘要条目。 */
export function CloudSessionFacts({ session }: { session?: CloudSessionSummary }) {
  const nowMs = useLiveNow(!!session?.active);
  if (!session) return null;

  const durationMs = resolveDurationMs(session, nowMs);
  const estimatedCost = session.active
    ? computeSessionCost(durationMs, session.unitPricePerHour)
    : session.estimatedCost;
  const durationLabel = session.active ? uiText('本次已开机') : uiText('上次开机');
  const costLabel = session.active ? uiText('本次预计消耗') : uiText('上次消耗');
  const outputLabel = session.active ? uiText('本次完成视频') : uiText('上次完成视频');
  const outputValue = uiText(
    '{0} 个 · 合计 {1}',
    session.completedVideos,
    formatVideoSeconds(session.totalVideoSeconds),
  );

  return (
    <>
      <div>
        <dt>{durationLabel}</dt>
        <dd>{formatSessionDuration(durationMs)}</dd>
      </div>
      {estimatedCost !== undefined && (
        <div>
          <dt>{costLabel}</dt>
          <dd>{formatSessionCost(estimatedCost, session.priceUnit)}</dd>
        </div>
      )}
      <div>
        <dt>{outputLabel}</dt>
        <dd>{outputValue}</dd>
      </div>
    </>
  );
}

/** 渲染在实例详情或设置页中的历次开机到关机统计列表。 */
export function CloudSessionHistory({ sessions }: { sessions: CloudSessionSummary[] }) {
  const hasActive = sessions.some((item) => item.active);
  const nowMs = useLiveNow(hasActive);
  const locale = getInterfaceLanguage();

  if (!sessions.length) {
    return <p className="muted">{uiText('暂无开机统计记录。')}</p>;
  }

  return (
    <div className="cloud-session-history">
      {sessions.map((session) => {
        const durationMs = resolveDurationMs(session, nowMs);
        const estimatedCost = session.active
          ? computeSessionCost(durationMs, session.unitPricePerHour)
          : session.estimatedCost;
        const startText = new Date(session.startedAt).toLocaleString(locale);
        const endText = session.endedAt
          ? new Date(session.endedAt).toLocaleString(locale)
          : uiText('运行中');

        return (
          <div key={session.id} className="cloud-session-item">
            <div className="cloud-session-time">
              <span>
                {startText} → {endText}
              </span>
              <strong>{formatSessionDuration(durationMs)}</strong>
            </div>
            <div className="cloud-session-metrics muted">
              {estimatedCost !== undefined && (
                <span>
                  {uiText('消耗：{0}', formatSessionCost(estimatedCost, session.priceUnit))}
                </span>
              )}
              <span>
                {uiText(
                  '完成 {0} 个视频 · 合计 {1}',
                  session.completedVideos,
                  formatVideoSeconds(session.totalVideoSeconds),
                )}
              </span>
              {session.label && <span>{session.label}</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
