import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { confirmAction } from '../../renderer/dialogs';
import { NativeSelect } from '../../components/ui/native-select';
import { canRetryImageDownload } from '../settings/ImageGenerationHint';
import { canRetryVideoDownload } from '../../shared/job-result-recovery';
import React, { useEffect, useState } from 'react';
import { Clock3, Play, Download, Check, RotateCcw, RefreshCw, Trash2 } from 'lucide-react';
import { NoticeToast } from '../../renderer/NoticeToast';
import type { Workspace, Segment, Job, GenerationResult, Composition } from '../../shared/domain';
import { Button, Modal, Status, Empty, unwrap, mediaUrl, type ViewProps } from '../../renderer/ui';
import { ImageViewer } from '../../renderer/ImageViewer';
export function PreviewModal({
  fileId,
  resultId,
  onClose,
  run,
}: {
  fileId?: string;
  resultId?: string;
  onClose: () => void;
  run: ViewProps['run'];
}) {
  const [source, setSource] = useState<{ url: string; image: boolean }>(),
    [error, setError] = useState(''),
    [proxyTried, setProxyTried] = useState(false);
  useEffect(() => {
    void unwrap(window.studio.media.preview({ fileId, resultId }))
      .then(setSource)
      .catch((e) => setError(e.message));
  }, [fileId, resultId]);
  return (
    <Modal title={uiText('结果预览')} wide onClose={onClose}>
      {error ? (
        <p className="inline-error">{error}</p>
      ) : source ? (
        source.image ? (
          <ImageViewer src={source.url} />
        ) : (
          <video
            className="full-preview"
            src={source.url}
            controls
            autoPlay
            onError={() => {
              if (proxyTried) {
                setError(uiText('当前结果无法预览，请下载文件检查。'));
                return;
              }
              setProxyTried(true);
              void run(async () =>
                setSource(
                  await unwrap(window.studio.media.preview({ fileId, resultId, forceProxy: true })),
                ),
              );
            }}
          />
        )
      ) : (
        <p className="muted">{uiText('正在准备预览…')}</p>
      )}
    </Modal>
  );
}
export function HistoryDrawer({
  workspace,
  segment,
  onClose,
  onAdopt,
  onRestore,
  ...view
}: ViewProps & {
  workspace: Workspace;
  segment?: Segment;
  onClose: () => void;
  onAdopt: (s: Segment) => void;
  onRestore: (s: Segment) => void;
}) {
  const [scope, setScope] = useState<'segment' | 'video' | 'composition'>('segment'),
    [items, setItems] = useState<(Job & { results: GenerationResult[] })[]>([]),
    [compositions, setCompositions] = useState<Composition[]>([]),
    [offset, setOffset] = useState(0),
    [total, setTotal] = useState(0),
    [preview, setPreview] = useState<{ fileId?: string; resultId?: string }>();
  // 删除版本后的浮动提示。
  const [notice, setNotice] = useState('');
  const load = async () => {
    const data = await unwrap(
      window.studio.history.list({
        videoId: workspace.video.id,
        scope,
        segmentId: scope === 'segment' ? segment?.id : undefined,
        offset,
      }),
    );
    setItems(data.items);
    setTotal(data.total);
    setCompositions(data.compositions as Composition[]);
  };
  useEffect(() => {
    void load();
    return window.studio.subscribe(() => void load());
  }, [scope, segment?.id, offset]);
  // 段落当前采用的版本（含采用选段）不能删除。
  function isAdopted(result: GenerationResult) {
    return workspace.segments.some(
      (item) => item.adoptedResultId === result.id || item.adoptedSelection?.resultId === result.id,
    );
  }
  // 彻底删除一个版本：确认后删除结果和视频文件，刷新历史和工作区。
  async function deleteResult(result: GenerationResult) {
    if (
      !(await confirmAction(
        uiText(
          '彻底删除这个版本？视频文件会从磁盘删除，无法恢复。成片剪辑素材栏里的这个版本也会一起移除。',
        ),
        { title: uiText('删除版本'), confirmLabel: uiText('删除') },
      ))
    )
      return;
    await view.run(async () => {
      const removed = await unwrap(
        window.studio.history.deleteResult({ videoId: workspace.video.id, resultId: result.id }),
      );
      setNotice(
        removed.failedFiles.length
          ? uiText(
              '已删除版本，但有 {0} 个文件正被占用没能删除，关闭预览后可在磁盘上手动删除。',
              removed.failedFiles.length,
            )
          : uiText('已删除版本。'),
      );
      await load();
      await view.refresh();
    });
  }
  return (
    <>
      <NoticeToast message={notice} />
      <Modal title={uiText('生成历史')} drawer onClose={onClose}>
        <div className="drawer-tools">
          <NativeSelect
            aria-label={uiText('历史范围')}
            value={scope}
            onChange={(e) => {
              setScope(e.target.value as typeof scope);
              setOffset(0);
            }}
          >
            {workspace.segments.length > 1 && <option value="segment">{uiText('当前段落')}</option>}
            <option value="video">{uiText('全部段落')}</option>
            <option value="composition">{uiText('成片')}</option>
            {workspace.segments.length === 1 && (
              <option value="segment">{uiText('当前视频')}</option>
            )}
          </NativeSelect>
          <button
            className="text-button"
            onClick={() =>
              void view.run(async () => {
                await unwrap(window.studio.jobs.refresh());
                await load();
              })
            }
          >
            <RefreshCw size={15} />
            {uiText('刷新状态')}
          </button>
        </div>
        {scope !== 'composition' ? (
          items.length ? (
            items.map((job, i) => (
              <article className="history-item" key={job.id}>
                <div className="section-heading">
                  <strong>{uiText('版本 {0}', Math.max(1, total - offset - i))}</strong>
                  <Status value={job.followUpStoppedAt ? uiText('已停止跟进') : job.status} />
                </div>
                <div className="history-date">
                  <Clock3 size={13} />
                  {new Date(job.createdAt).toLocaleString(getInterfaceLanguage())}
                </div>
                {job.results.map((r) => (
                  <div className="history-output" key={r.id}>
                    <button
                      className="history-thumb"
                      onClick={() => setPreview({ resultId: r.id })}
                    >
                      {r.info?.durationSeconds ? (
                        <>
                          <video src={mediaUrl(r.fileId)} preload="metadata" />
                          <Play size={22} />
                        </>
                      ) : (
                        <img src={mediaUrl(r.fileId)} />
                      )}
                    </button>
                    <div className="history-actions">
                      <Button small onClick={() => setPreview({ resultId: r.id })}>
                        <Play size={14} />
                        {uiText('预览')}
                      </Button>
                      <Button
                        small
                        onClick={() =>
                          void view.run(() =>
                            unwrap(window.studio.media.saveAs({ fileId: r.fileId })),
                          )
                        }
                      >
                        <Download size={14} />
                        {uiText('下载')}
                      </Button>
                      {r.segmentId && (
                        <Button
                          small
                          primary={
                            workspace.segments.find((s) => s.id === r.segmentId)
                              ?.adoptedResultId !== r.id
                          }
                          onClick={() =>
                            void view.run(async () => {
                              const adopted = await unwrap(
                                window.studio.history.adopt({
                                  videoId: workspace.video.id,
                                  segmentId: r.segmentId!,
                                  resultId: r.id,
                                }),
                              );
                              onAdopt(adopted);
                              await view.refresh();
                            })
                          }
                        >
                          <Check size={14} />
                          {workspace.segments.find((s) => s.id === r.segmentId)?.adoptedResultId ===
                          r.id
                            ? uiText('当前采用')
                            : uiText('采用此版本')}
                        </Button>
                      )}
                      {r.segmentId && (
                        <Button
                          small
                          onClick={() =>
                            void view.run(async () => {
                              if (
                                !(await confirmAction(
                                  uiText(
                                    '恢复这次生成时的描述、提示词和素材引用？当前未保存内容将被替换，不会自动开始生成。',
                                  ),
                                ))
                              )
                                return;
                              onRestore(
                                await unwrap(
                                  window.studio.history.restore({
                                    videoId: workspace.video.id,
                                    resultId: r.id,
                                  }),
                                ),
                              );
                              await view.refresh();
                            })
                          }
                        >
                          <RotateCcw size={14} />
                          {uiText('恢复参数')}
                        </Button>
                      )}
                      {r.segmentId && (
                        <DeleteResultButton
                          adopted={isAdopted(r)}
                          disabled={view.busy}
                          onDelete={() => void deleteResult(r)}
                        />
                      )}
                    </div>
                  </div>
                ))}
                {job.error && <p className="inline-error">{job.error}</p>}
                {(canRetryImageDownload(job) || canRetryVideoDownload(job)) && (
                  <Button
                    small
                    disabled={view.busy}
                    onClick={() =>
                      view.run(async () => {
                        await unwrap(window.studio.jobs.retryImageDownload({ jobId: job.id }));
                        await view.refresh();
                      })
                    }
                  >
                    {job.snapshot.videoApi ? uiText('重新下载视频') : uiText('重新下载图片')}
                  </Button>
                )}
                <details className="history-details">
                  <summary>{uiText('查看生成参数')}</summary>
                  <p>
                    {job.snapshot.imageApi
                      ? uiText('API 图片')
                      : (job.snapshot.mode ?? uiText('旧记录未记录方式'))}{' '}
                    ·{' '}
                    {job.snapshot.workflow?.name ??
                      job.snapshot.videoApi?.modelName ??
                      job.snapshot.imageApi?.modelName ??
                      uiText('生成任务')}{' '}
                    ·{' '}
                    {job.snapshot.videoApi?.size ??
                      `${job.snapshot.videoSpec.width} × ${job.snapshot.videoSpec.height}`}
                  </p>
                  <p>
                    {uiText(
                      '{0} 秒 · 种子 {1} · {2}',
                      job.snapshot.plannedSeconds,
                      job.snapshot.seed,
                      job.snapshot.prompts.submitLanguage === 'zh'
                        ? uiText('中文')
                        : uiText('英文'),
                    )}
                  </p>
                  <pre>{job.snapshot.prompt}</pre>
                  {job.remotePromptId && <small>{uiText('任务 {0}', job.remotePromptId)}</small>}
                </details>
              </article>
            ))
          ) : (
            <Empty
              title={uiText('暂无生成记录')}
              description={uiText('确认生成方案后，每次任务都会保留在这里。')}
            />
          )
        ) : compositions.length ? (
          compositions.map((c) => (
            <article className="history-item" key={c.id}>
              <div className="section-heading">
                <strong>
                  {uiText(
                    '成片 · {0}',
                    new Date(c.createdAt).toLocaleTimeString(getInterfaceLanguage()),
                  )}
                </strong>
                <Status value={c.status} />
              </div>
              <p className="muted">
                {uiText(
                  '采用 {0} 个段落结果{1}',
                  c.resultIds.length,
                  c.info ? uiText(' · {0} 秒', c.info.durationSeconds.toFixed(1)) : '',
                )}
              </p>
              {c.fileId && (
                <div className="row">
                  <Button small onClick={() => setPreview({ fileId: c.fileId })}>
                    {uiText('预览')}
                  </Button>
                  <Button
                    small
                    onClick={() =>
                      void view.run(() => unwrap(window.studio.media.saveAs({ fileId: c.fileId! })))
                    }
                  >
                    {uiText('下载')}
                  </Button>
                </div>
              )}
              {c.error && <p className="inline-error">{c.error}</p>}
            </article>
          ))
        ) : (
          <Empty title={uiText('还没有成片')} />
        )}
        {scope !== 'composition' && total > 30 && (
          <div className="pagination">
            <Button small disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 30))}>
              {uiText('上一页')}
            </Button>
            <span>
              {offset + 1}–{Math.min(total, offset + 30)} / {total}
            </span>
            <Button small disabled={offset + 30 >= total} onClick={() => setOffset(offset + 30)}>
              {uiText('下一页')}
            </Button>
          </div>
        )}
      </Modal>
      {preview && (
        <PreviewModal {...preview} run={view.run} onClose={() => setPreview(undefined)} />
      )}
    </>
  );
}

/** 删除版本按钮：已采用的版本禁用，悬停说明原因。 */
function DeleteResultButton({
  adopted,
  disabled,
  onDelete,
}: {
  adopted: boolean;
  disabled: boolean;
  onDelete: () => void;
}) {
  // 禁用的按钮不响应悬停，说明放在外层，已采用时也能看到为什么不能删。
  return (
    <span
      className="history-delete"
      title={
        adopted
          ? uiText('已采用的版本不能删除，先采用其他版本')
          : uiText('彻底删除这个版本和它的视频文件')
      }
    >
      <Button small disabled={disabled || adopted} onClick={onDelete}>
        <Trash2 size={14} />
        {uiText('删除')}
      </Button>
    </span>
  );
}
