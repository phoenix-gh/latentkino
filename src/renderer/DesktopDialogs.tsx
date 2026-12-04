import { uiText } from './i18n/text';
import React, { useEffect, useRef, useState } from 'react';
import type { DesktopDialogRequest } from '../shared/desktop-dialogs';
import { confirmAction, hasUnsavedChanges } from './dialogs';
import { Button, Modal } from './ui';
import './desktop-dialogs.css';
import { protectUnsavedReload } from './workspace-unload';

export function DesktopFailure({ title, message }: { title: string; message: string }) {
  return (
    <main className="empty">
      <Modal title={title} onClose={() => window.close()}>
        <p>{uiText('项目和设置仍保留，可重新加载界面。')}</p>
        <pre className="desktop-failure-details">{message}</pre>
        <div className="actions">
          <Button onClick={() => window.close()}>{uiText('关闭应用')}</Button>
          <Button primary onClick={() => window.studio.desktop.recover()}>
            {uiText('重新加载')}
          </Button>
        </div>
      </Modal>
    </main>
  );
}

/** 主进程请求的退出和刷新确认保留在工作台内，取消后继续保留原编辑状态。 */
export function DesktopDialogs() {
  const [requests, setRequests] = useState<DesktopDialogRequest[]>([]);
  const activeLeave = useRef('');
  const allowUnload = useRef(false);
  const current = requests[0];

  useEffect(() => protectUnsavedReload(window, hasUnsavedChanges, () => allowUnload.current), []);

  useEffect(() => {
    const unsubscribe = window.studio.desktop.subscribe((request) => {
      setRequests((previous) =>
        previous.some((item) => item.id === request.id) ? previous : [...previous, request],
      );
    });
    void window.studio.desktop.ready();
    return unsubscribe;
  }, []);

  async function finish(request: DesktopDialogRequest, value: boolean | null) {
    await window.studio.desktop.respond(request.id, value);
    setRequests((previous) => previous.filter((item) => item.id !== request.id));
  }

  useEffect(() => {
    if (!current || activeLeave.current === current.id) return;
    activeLeave.current = current.id;
    async function checkLeave() {
      if (!current || current.type !== 'leave') return;
      if (
        hasUnsavedChanges() &&
        !(await confirmAction(uiText('当前内容尚未保存。放弃修改并离开？'), {
          title: uiText('尚有未保存修改'),
          confirmLabel: uiText('放弃修改并离开'),
          cancelLabel: uiText('继续编辑'),
        }))
      ) {
        await finish(current, false);
        return;
      }
      if (
        (current.cloudPending || current.cloudUnknown) &&
        !(await confirmAction(
          current.cloudUnknown
            ? uiText(
                '暂时无法确认云实例状态。退出后会停止跟进及重试，已经运行的 GPU 可能继续计费。',
              )
            : uiText(
                '还有高级开机重试、待完成的云实例关机或待确认命令。退出应用后将停止跟进及重试，已经运行的 GPU 可能继续计费。',
              ),
          {
            title: uiText('云实例仍需处理'),
            confirmLabel: uiText('仍然退出'),
            cancelLabel: uiText('保持应用运行'),
          },
        ))
      ) {
        await finish(current, false);
        return;
      }
      if (
        current.reason === 'update' &&
        ((current.activeMediaToolsCount ?? 0) > 0 || (current.activeJobsCount ?? 0) > 0) &&
        !(await confirmAction(
          (current.activeMediaToolsCount ?? 0) > 0
            ? uiText(
                '当前有正在进行的本地视频导出或媒体处理任务。立即退出更新会中断本地处理；已有远端生成任务将在重新打开后继续核对。确认退出并更新吗？',
              )
            : uiText(
                '当前有 {0} 个进行中的生成任务。退出应用后本地轮询与下载会暂停，重新打开新版后会继续核对已有远端任务。确认退出并更新吗？',
                current.activeJobsCount ?? 0,
              ),
          {
            title: uiText('仍有任务正在运行'),
            confirmLabel: uiText('退出并更新'),
            cancelLabel: uiText('稍后再说'),
          },
        ))
      ) {
        await finish(current, false);
        return;
      }
      // 主进程只有收到确认结果后才会真正关闭或刷新；Vite 自发刷新同样复用此许可。
      allowUnload.current = true;
      await finish(current, true);
    }
    void checkLeave().catch((error) => {
      allowUnload.current = false;
      console.error(uiText('未能完成退出确认'), error);
      void finish(current, false).catch(console.error);
    });
  }, [current]);

  return null;
}
