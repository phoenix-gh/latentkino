import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { NativeSelect } from '../../components/ui/native-select';
import { Badge } from '../../components/ui/badge';
import { Button, Empty, Field, Modal, Status, unwrap } from '../../renderer/ui';
import { NoticeToast } from '../../renderer/NoticeToast';
import type { GenerationService } from './service';
import './tasks.css';

type TaskList = ReturnType<GenerationService['list']>;
type TaskItem = TaskList['items'][number];

/** 全局任务仅查看状态和显式停止待核实任务的本地跟进，不导航或保存当前页面草稿。 */
export function TaskDrawer({ onClose }: { onClose: () => void }) {
  const [scope, setScope] = useState<'active' | 'all'>('active');
  const [offset, setOffset] = useState(0);
  const [tasks, setTasks] = useState<TaskList>();
  const [loading, setLoading] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [confirmation, setConfirmation] = useState<TaskItem>();
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const pageSize = 50;

  useEffect(() => {
    let live = true;
    let latestRequest = 0;

    async function loadTasks() {
      const requestNumber = ++latestRequest;
      setLoading(true);
      try {
        const result = await unwrap(window.studio.jobs.list({ scope, offset, limit: pageSize }));
        if (live && requestNumber === latestRequest && result.total > 0 && offset >= result.total) {
          setOffset(Math.floor((result.total - 1) / pageSize) * pageSize);
          return;
        }
        if (live && requestNumber === latestRequest) setTasks(result);
      } catch (error) {
        if (live && requestNumber === latestRequest) {
          setNotice((current) => ({
            message: error instanceof Error ? error.message : String(error),
            sequence: current.sequence + 1,
          }));
        }
      } finally {
        if (live && requestNumber === latestRequest) setLoading(false);
      }
    }

    const unsubscribe = window.studio.subscribe((event) => {
      if (event.type === 'job.updated' || event.type === 'image.updated') void loadTasks();
    });
    void loadTasks();
    return () => {
      live = false;
      unsubscribe();
    };
  }, [scope, offset, refreshVersion]);

  function changeScope(nextScope: 'active' | 'all') {
    setScope(nextScope);
    setOffset(0);
    setTasks(undefined);
  }

  async function stopFollowUp() {
    if (!confirmation || stopping) return;
    setStopping(true);
    try {
      await unwrap(
        window.studio.jobs.stopFollowUp({ jobId: confirmation.id, source: confirmation.source }),
      );
      setConfirmation(undefined);
      setRefreshVersion((current) => current + 1);
      setNotice((current) => ({
        message: '已停止本地跟进，记录和已有结果已保留。可在全部任务中查看。',
        sequence: current.sequence + 1,
      }));
    } catch (error) {
      setNotice((current) => ({
        message: error instanceof Error ? error.message : String(error),
        sequence: current.sequence + 1,
      }));
    } finally {
      setStopping(false);
    }
  }

  return (
    <>
      <Modal title="任务" drawer onClose={onClose}>
        <div className="task-drawer-tools">
          <Field label="任务范围">
            <NativeSelect
              value={scope}
              onChange={(event) => changeScope(event.target.value as 'active' | 'all')}
            >
              <option value="active">进行中</option>
              <option value="all">全部任务</option>
            </NativeSelect>
          </Field>
          <Button
            small
            disabled={loading}
            onClick={() => setRefreshVersion((current) => current + 1)}
          >
            <RefreshCw size={15} />
            刷新
          </Button>
        </div>
        {!tasks ? (
          <Empty
            title={loading ? '正在读取任务' : '暂时无法读取任务'}
            description="任务状态会在这里更新。"
          />
        ) : !tasks.items.length ? (
          <Empty
            title={scope === 'active' ? '暂无进行中的任务' : '暂无任务记录'}
            description={
              scope === 'active'
                ? '已完成或停止跟进的任务可在全部任务中查看。'
                : '图片和视频生成任务会统一保留在这里。'
            }
          />
        ) : (
          <div className="task-drawer-list">
            {tasks.items.map((task) => (
              <TaskCard key={task.id} task={task} onStop={() => setConfirmation(task)} />
            ))}
          </div>
        )}
        {tasks && tasks.total > pageSize && (
          <div className="task-drawer-pagination">
            <Button
              small
              disabled={loading || offset === 0}
              onClick={() => setOffset(Math.max(0, offset - pageSize))}
            >
              上一页
            </Button>
            <span>
              {Math.floor(offset / pageSize) + 1} / {Math.ceil(tasks.total / pageSize)}
            </span>
            <Button
              small
              disabled={loading || offset + pageSize >= tasks.total}
              onClick={() => setOffset(offset + pageSize)}
            >
              下一页
            </Button>
          </div>
        )}
      </Modal>
      {confirmation && (
        <Modal
          title="停止任务跟进"
          onClose={() => {
            if (!stopping) setConfirmation(undefined);
          }}
        >
          <p>停止跟进“{confirmation.targetName}”？</p>
          <p className="muted">
            应用将不再自动查询此任务，保留记录和已有结果，并解除本地再次生成的限制。此操作不会取消远端任务，服务端可能仍在执行或已经完成。
          </p>
          <div className="modal-actions">
            <Button disabled={stopping} onClick={() => setConfirmation(undefined)}>
              取消
            </Button>
            <Button primary loading={stopping} disabled={stopping} onClick={stopFollowUp}>
              停止跟进
            </Button>
          </div>
        </Modal>
      )}
      <NoticeToast key={notice.sequence} message={notice.message} />
    </>
  );
}

function TaskCard({ task, onStop }: { task: TaskItem; onStop: () => void }) {
  const stopped = !!task.followUpStoppedAt;
  const modelName = task.modelName;
  const serviceName = task.serviceName;

  return (
    <section className="panel task-drawer-card" aria-label={`任务：${task.targetName}`}>
      <div className="section-heading">
        <h3>{task.targetName}</h3>
        {stopped ? <Badge variant="secondary">已停止跟进</Badge> : <Status value={task.status} />}
      </div>
      <p className="muted">
        {task.projectName}
        {task.videoName ? ` / ${task.videoName}` : ''}
      </p>
      <p>{modelName}</p>
      <p className="muted">
        {serviceName} · {new Date(task.createdAt).toLocaleString()}
      </p>
      <div className="task-drawer-card-actions">
        <details>
          <summary>任务详情</summary>
          <dl>
            <dt>本地任务</dt>
            <dd>{task.id}</dd>
            {task.remotePromptId && (
              <>
                <dt>远端任务</dt>
                <dd>{task.remotePromptId}</dd>
              </>
            )}
          </dl>
          {task.error && <p>{task.error}</p>}
          {stopped && <p>已停止本地跟进；远端结果仍未确认。</p>}
        </details>
        {task.status === 'unknown' && !stopped && (
          <Button small onClick={onStop}>
            停止跟进
          </Button>
        )}
      </div>
    </section>
  );
}
