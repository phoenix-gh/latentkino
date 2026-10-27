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
        <p>项目和设置仍保留，可重新加载界面。</p>
        <pre className="desktop-failure-details">{message}</pre>
        <div className="actions">
          <Button onClick={() => window.close()}>关闭应用</Button>
          <Button primary onClick={() => window.studio.desktop.recover()}>
            重新加载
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
        !(await confirmAction('当前内容尚未保存。放弃修改并离开？', {
          title: '尚有未保存修改',
          confirmLabel: '放弃修改并离开',
          cancelLabel: '继续编辑',
        }))
      ) {
        await finish(current, false);
        return;
      }
      if (
        (current.cloudPending || current.cloudUnknown) &&
        !(await confirmAction(
          current.cloudUnknown
            ? '暂时无法确认云实例状态。退出后会停止跟进及重试，已经运行的 GPU 可能继续计费。'
            : '还有高级开机重试、待完成的云实例关机或待确认命令。退出应用后将停止跟进及重试，已经运行的 GPU 可能继续计费。',
          { title: '云实例仍需处理', confirmLabel: '仍然退出', cancelLabel: '保持应用运行' },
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
      console.error('未能完成退出确认', error);
      void finish(current, false).catch(console.error);
    });
  }, [current]);

  return null;
}
