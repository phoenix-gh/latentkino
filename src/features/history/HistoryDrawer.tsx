import { confirmAction } from '../../renderer/dialogs';
import { NativeSelect } from '../../components/ui/native-select';
import { canRetryImageDownload } from '../settings/ImageGenerationHint';
import { canRetryVideoDownload } from '../../shared/job-result-recovery';
import React, { useEffect, useState } from 'react';
import { Clock3, Play, Download, Check, RotateCcw, RefreshCw } from 'lucide-react';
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
    <Modal title="结果预览" wide onClose={onClose}>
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
                setError('当前结果无法预览，请下载文件检查。');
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
        <p className="muted">正在准备预览…</p>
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
  return (
    <>
      <Modal title="生成历史" drawer onClose={onClose}>
        <div className="drawer-tools">
          <NativeSelect
            aria-label="历史范围"
            value={scope}
            onChange={(e) => {
              setScope(e.target.value as typeof scope);
              setOffset(0);
            }}
          >
            {workspace.segments.length > 1 && <option value="segment">当前段落</option>}
            <option value="video">全部段落</option>
            <option value="composition">成片</option>
            {workspace.segments.length === 1 && <option value="segment">当前视频</option>}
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
            刷新状态
          </button>
        </div>
        {scope !== 'composition' ? (
          items.length ? (
            items.map((job, i) => (
              <article className="history-item" key={job.id}>
                <div className="section-heading">
                  <strong>版本 {Math.max(1, total - offset - i)}</strong>
                  <Status value={job.followUpStoppedAt ? '已停止跟进' : job.status} />
                </div>
                <div className="history-date">
                  <Clock3 size={13} />
                  {new Date(job.createdAt).toLocaleString()}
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
                        预览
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
                        下载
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
                            ? '当前采用'
                            : '采用此版本'}
                        </Button>
                      )}
                      {r.segmentId && (
                        <Button
                          small
                          onClick={() =>
                            void view.run(async () => {
                              if (
                                !(await confirmAction(
                                  '恢复这次生成时的描述、提示词和素材引用？当前未保存内容将被替换，不会自动开始生成。',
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
                          恢复参数
                        </Button>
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
                    {job.snapshot.videoApi ? '重新下载视频' : '重新下载图片'}
                  </Button>
                )}
                <details className="history-details">
                  <summary>查看生成参数</summary>
                  <p>
                    {job.snapshot.imageApi ? 'API 图片' : (job.snapshot.mode ?? '旧记录未记录方式')}{' '}
                    ·{' '}
                    {job.snapshot.workflow?.name ??
                      job.snapshot.videoApi?.modelName ??
                      job.snapshot.imageApi?.modelName ??
                      '生成任务'}{' '}
                    ·{' '}
                    {job.snapshot.videoApi?.size ??
                      `${job.snapshot.videoSpec.width} × ${job.snapshot.videoSpec.height}`}
                  </p>
                  <p>
                    {job.snapshot.plannedSeconds} 秒 · 种子 {job.snapshot.seed} ·{' '}
                    {job.snapshot.prompts.submitLanguage === 'zh' ? '中文' : '英文'}
                  </p>
                  <pre>{job.snapshot.prompt}</pre>
                  {job.remotePromptId && <small>任务 {job.remotePromptId}</small>}
                </details>
              </article>
            ))
          ) : (
            <Empty title="暂无生成记录" description="确认生成方案后，每次任务都会保留在这里。" />
          )
        ) : compositions.length ? (
          compositions.map((c) => (
            <article className="history-item" key={c.id}>
              <div className="section-heading">
                <strong>成片 · {new Date(c.createdAt).toLocaleTimeString()}</strong>
                <Status value={c.status} />
              </div>
              <p className="muted">
                采用 {c.resultIds.length} 个段落结果
                {c.info ? ` · ${c.info.durationSeconds.toFixed(1)} 秒` : ''}
              </p>
              {c.fileId && (
                <div className="row">
                  <Button small onClick={() => setPreview({ fileId: c.fileId })}>
                    预览
                  </Button>
                  <Button
                    small
                    onClick={() =>
                      void view.run(() => unwrap(window.studio.media.saveAs({ fileId: c.fileId! })))
                    }
                  >
                    下载
                  </Button>
                </div>
              )}
              {c.error && <p className="inline-error">{c.error}</p>}
            </article>
          ))
        ) : (
          <Empty title="还没有成片" />
        )}
        {scope !== 'composition' && total > 30 && (
          <div className="pagination">
            <Button small disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 30))}>
              上一页
            </Button>
            <span>
              {offset + 1}–{Math.min(total, offset + 30)} / {total}
            </span>
            <Button small disabled={offset + 30 >= total} onClick={() => setOffset(offset + 30)}>
              下一页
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
