import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { AudioLines, Film, Image as ImageIcon, ListTodo, RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { Button, Empty, Modal, Status, unwrap } from '../../renderer/ui';
import { NoticeToast } from '../../renderer/NoticeToast';
import type { GenerationService } from './service';
import './tasks.css';
import { confirmAction } from '../../renderer/dialogs';
import { isJobFollowUpActive } from '../../shared/asset-job-state';

type TaskList = ReturnType<GenerationService['list']>;
type TaskItem = TaskList['items'][number];
type TaskScope = 'active' | 'all';
type TaskDay = { label: string; tasks: TaskItem[] };

const PAGE_SIZE = 50;

/** 开关留在按钮内部，打开任务抽屉不再让当前编辑器和整个 App 跟着重渲染。 */
export function TaskDrawerButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="text-button" aria-label={uiText('任务')} onClick={() => setOpen(true)}>
        <ListTodo size={15} />
        {uiText('任务')}
      </button>
      {open && <TaskDrawer onClose={() => setOpen(false)} />}
    </>
  );
}

/** 按创建日期分组：今天、昨天，其余写月日（跨年时带年份）。列表已按创建时间倒序。 */
function groupByDay(tasks: TaskItem[], now = new Date()): TaskDay[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayLength = 24 * 60 * 60 * 1000;
  const days: TaskDay[] = [];
  for (const task of tasks) {
    const created = new Date(task.createdAt);
    const day = new Date(created.getFullYear(), created.getMonth(), created.getDate()).getTime();
    const label =
      day === today
        ? uiText('今天')
        : day === today - dayLength
          ? uiText('昨天')
          : created.toLocaleDateString(getInterfaceLanguage(), {
              ...(created.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
              month: 'long',
              day: 'numeric',
            });
    const last = days[days.length - 1];
    if (last?.label === label) last.tasks.push(task);
    else days.push({ label, tasks: [task] });
  }
  return days;
}

/** 全局任务支持查看、取消和停止待核实任务的跟进，不导航或保存当前页面草稿。 */
export function TaskDrawer({ onClose }: { onClose: () => void }) {
  const [scope, setScope] = useState<TaskScope>('all');
  const [offset, setOffset] = useState(0);
  const [tasks, setTasks] = useState<TaskList>();
  const [loading, setLoading] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [confirmation, setConfirmation] = useState<TaskItem>();
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const days = tasks ? groupByDay(tasks.items) : [];

  useEffect(() => {
    let live = true;
    let latestRequest = 0;

    async function loadTasks() {
      const requestNumber = ++latestRequest;
      setLoading(true);
      try {
        const result = await unwrap(window.studio.jobs.list({ scope, offset, limit: PAGE_SIZE }));
        if (live && requestNumber === latestRequest && result.total > 0 && offset >= result.total) {
          setOffset(Math.floor((result.total - 1) / PAGE_SIZE) * PAGE_SIZE);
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

  function changeScope(nextScope: TaskScope) {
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
        message: uiText('已停止本地跟进，记录和已有结果已保留。可在全部任务中查看。'),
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
  async function cancelTask(task?: TaskItem) {
    if (stopping) return;
    if (
      !(await confirmAction(
        task
          ? uiText('取消“{0}”？', task.targetName)
          : uiText('取消当前所有未完成任务（包括其他项目和分页中的任务）？'),
      ))
    )
      return;
    setStopping(true);
    try {
      if (task) await unwrap(window.studio.jobs.cancel({ jobId: task.id, source: task.source }));
      else await unwrap(window.studio.jobs.cancelAll());
      setRefreshVersion((current) => current + 1);
      setNotice((current) => ({
        message: uiText('已取消本地任务，远端执行情况可查看任务详情。'),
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
      <Modal title={uiText('任务')} drawer onClose={onClose}>
        <div className="task-drawer-tools">
          <Tabs value={scope} onValueChange={(value) => changeScope(value as TaskScope)}>
            <TabsList aria-label={uiText('任务范围')}>
              <TabsTrigger value="all">{uiText('全部')}</TabsTrigger>
              <TabsTrigger value="active">{uiText('进行中')}</TabsTrigger>
            </TabsList>
          </Tabs>
          {tasks && <span className="task-drawer-count">{uiText('共 {0} 个', tasks.total)}</span>}
          <Button small disabled={stopping || !tasks?.total} onClick={() => void cancelTask()}>
            {uiText('取消全部当前任务')}
          </Button>
          <Button
            small
            disabled={loading}
            aria-label={uiText('刷新任务')}
            title={uiText('刷新任务')}
            onClick={() => setRefreshVersion((current) => current + 1)}
          >
            <RefreshCw size={15} />
          </Button>
        </div>
        {!tasks ? (
          <Empty
            title={loading ? uiText('正在读取任务') : uiText('暂时无法读取任务')}
            description={uiText('任务状态会在这里更新。')}
          />
        ) : !tasks.items.length ? (
          <Empty
            title={scope === 'active' ? uiText('暂无进行中的任务') : uiText('暂无任务记录')}
            description={
              scope === 'active'
                ? uiText('已完成或停止跟进的任务可在全部任务中查看。')
                : uiText('图片和视频生成任务会统一保留在这里。')
            }
          />
        ) : (
          <div className="task-drawer-list">
            {days.map((day) => (
              <section key={day.label} className="task-drawer-day" aria-label={uiText(day.label)}>
                <h3 className="task-drawer-day-label">{uiText(day.label)}</h3>
                {day.tasks.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    onStop={() => setConfirmation(task)}
                    onCancel={() => void cancelTask(task)}
                    cancelling={stopping}
                  />
                ))}
              </section>
            ))}
          </div>
        )}
        {tasks && tasks.total > PAGE_SIZE && (
          <div className="task-drawer-pagination">
            <Button
              small
              disabled={loading || offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              {uiText('上一页')}
            </Button>
            <span>
              {Math.floor(offset / PAGE_SIZE) + 1} / {Math.ceil(tasks.total / PAGE_SIZE)}
            </span>
            <Button
              small
              disabled={loading || offset + PAGE_SIZE >= tasks.total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              {uiText('下一页')}
            </Button>
          </div>
        )}
      </Modal>
      {confirmation && (
        <Modal
          title={uiText('停止任务跟进')}
          onClose={() => {
            if (!stopping) setConfirmation(undefined);
          }}
        >
          <p>{uiText('停止跟进“{0}”？', confirmation.targetName)}</p>
          <p className="muted">
            {uiText(
              '应用将不再自动查询此任务，保留记录和已有结果，并解除本地再次生成的限制。此操作不会取消远端任务，服务端可能仍在执行或已经完成。',
            )}
          </p>
          <div className="modal-actions">
            <Button disabled={stopping} onClick={() => setConfirmation(undefined)}>
              {uiText('取消')}
            </Button>
            <Button primary loading={stopping} disabled={stopping} onClick={stopFollowUp}>
              {uiText('停止跟进')}
            </Button>
          </div>
        </Modal>
      )}
      <NoticeToast key={notice.sequence} message={notice.message} />
    </>
  );
}

/**
 * 一个任务一行：图标区分图片和视频，标题行放名称和状态，下面一行写项目、模型和时间。
 * 失败或待核实的原因直接显示（最多两行，悬停看全文），任务编号收在“详情”里。
 */
function TaskCard({
  task,
  onStop,
  onCancel,
  cancelling,
}: {
  task: TaskItem;
  onStop: () => void;
  onCancel: () => void;
  cancelling: boolean;
}) {
  const cancelled = task.status === 'interrupted' && !!task.error?.includes('取消');
  const stopped = !!task.followUpStoppedAt && !cancelled;
  const created = new Date(task.createdAt);
  const time = created.toLocaleTimeString(getInterfaceLanguage(), {
    hour: '2-digit',
    minute: '2-digit',
  });
  const location = task.videoName ? `${task.projectName} / ${task.videoName}` : task.projectName;
  const MediaIcon =
    task.mediaType === 'audio' ? AudioLines : task.mediaType === 'video' ? Film : ImageIcon;
  const canStop = task.status === 'unknown' && !stopped;

  return (
    <section className="task-drawer-card" aria-label={uiText('任务：{0}', task.targetName)}>
      <span
        className="task-drawer-card-icon"
        title={
          task.mediaType === 'audio'
            ? uiText('语音任务')
            : task.mediaType === 'video'
              ? uiText('视频任务')
              : uiText('图片任务')
        }
      >
        <MediaIcon size={16} />
      </span>
      <div className="task-drawer-card-body">
        <div className="task-drawer-card-heading">
          <h4 title={task.targetName}>{task.targetName}</h4>
          {cancelled ? (
            <Badge variant="secondary">{uiText('已取消')}</Badge>
          ) : stopped ? (
            <Badge variant="secondary">{uiText('已停止跟进')}</Badge>
          ) : (
            <Status value={task.status} />
          )}
        </div>
        <p className="task-drawer-card-meta" title={task.preparationDetail || location}>
          {['waiting_service', 'waiting_instance'].includes(task.status) && task.preparationDetail
            ? task.preparationDetail
            : location}
        </p>
        <p className="task-drawer-card-meta" title={created.toLocaleString(getInterfaceLanguage())}>
          {task.modelName} · {task.serviceName} · {time}
        </p>
        {task.error && (
          <p className="task-drawer-card-error" title={task.error}>
            {task.error}
          </p>
        )}
        <div className="task-drawer-card-actions">
          <details>
            <summary>{uiText('详情')}</summary>
            <dl>
              <dt>{uiText('创建时间')}</dt>
              <dd>{created.toLocaleString(getInterfaceLanguage())}</dd>
              <dt>{uiText('本地任务')}</dt>
              <dd>{task.id}</dd>
              {task.remotePromptId && (
                <>
                  <dt>{uiText('远端任务')}</dt>
                  <dd>{task.remotePromptId}</dd>
                </>
              )}
            </dl>
            {stopped && <p>{uiText('已停止本地跟进；远端结果仍未确认。')}</p>}
          </details>
          {canStop && (
            <Button small onClick={onStop}>
              {uiText('停止跟进')}
            </Button>
          )}
          {isJobFollowUpActive(task) && (
            <Button small disabled={cancelling} onClick={onCancel}>
              {uiText('取消任务')}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
