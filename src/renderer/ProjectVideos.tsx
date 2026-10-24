import React, { useEffect, useState } from 'react';
import { ArrowUpRight, Clapperboard, Film, Plus, Search, Trash2 } from 'lucide-react';
import type { Project, Video, Stage } from '../shared/domain';
import type { ProjectService } from '../features/projects/service';
import { getProductionFlow } from '../shared/production-flows';
import { Card, CardHeader, CardTitle, CardDescription, CardFooter } from '../components/ui/card';
import { Input } from '../components/ui/input';
import { NativeSelect } from '../components/ui/native-select';
import { Button, Empty, Modal, mediaUrl, unwrap } from './ui';

type Summary = ReturnType<ProjectService['videoSummaries']>[number];
function Cover({ summary, title }: { summary?: Summary; title: string }) {
  const [image, setImage] = useState<{ source: string; id: string }>(),
    [failed, setFailed] = useState(false);
  const source = summary?.coverFileId;
  useEffect(() => {
    let live = true;
    setFailed(false);
    if (source && summary?.coverIsVideo)
      void unwrap(window.studio.media.thumbnail({ fileId: source }))
        .then((v) => {
          if (live) setImage({ source, id: v.fileId });
        })
        .catch(() => {
          if (live) setFailed(true);
        });
    return () => {
      live = false;
    };
  }, [source, summary?.coverIsVideo]);
  const id = summary?.coverIsVideo
    ? image && image.source === source
      ? image.id
      : undefined
    : source;
  return (
    <>
      {id && !failed ? (
        <img
          src={mediaUrl(id)}
          alt={`${title}封面`}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="library-cover-placeholder">
          <Clapperboard size={32} strokeWidth={1.3} />
          <span>{failed ? '封面暂不可用' : source ? '封面准备中' : '从一个创意开始'}</span>
        </span>
      )}
    </>
  );
}
export function ProjectVideos({
  project,
  videos,
  busy,
  onCreate,
  onCreateProject,
  onOpen,
  onDelete,
}: {
  project?: Project;
  videos: Video[];
  busy: boolean;
  onCreate: () => void;
  onCreateProject: () => void;
  onOpen: (id: string, stage: Stage) => Promise<void>;
  onDelete: (video: Video) => Promise<void>;
}) {
  const [deleting, setDeleting] = useState<Video>(),
    [deleteError, setDeleteError] = useState(''),
    [removing, setRemoving] = useState(false);
  const [query, setQuery] = useState(''),
    [mode, setMode] = useState('all'),
    [sort, setSort] = useState('updated'),
    [summaries, setSummaries] = useState<Summary[]>([]),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    if (!project) return;
    void unwrap(window.studio.videos.summaries({ projectId: project.id }))
      .then((value) => {
        if (live) {
          setSummaries(value);
          setError('');
        }
      })
      .catch(() => {
        if (live) setError('封面与段落进度暂时不可用，仍可打开视频继续制作。');
      });
    return () => {
      live = false;
    };
  }, [project?.id, videos]);
  const visible = videos
    .filter(
      (v) =>
        (mode === 'all' || (v.productionMode ?? 'storyboard') === mode) &&
        `${v.title} ${v.brief}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    )
    .sort((a, b) =>
      sort === 'title'
        ? a.title.localeCompare(b.title, 'zh-CN')
        : sort === 'created'
          ? b.createdAt.localeCompare(a.createdAt)
          : b.updatedAt.localeCompare(a.updatedAt),
    );
  return (
    <section className="project-video-library" aria-label="项目视频库">
      <div className="page-heading library-heading">
        <div>
          <div className="library-eyebrow">{project?.name ?? '视频工作空间'}</div>
          <h1>
            项目视频 <span>{videos.length}</span>
          </h1>
          <p>从创意到成片，在这里继续你的制作。</p>
        </div>
        <Button primary disabled={!project || busy} onClick={onCreate}>
          <Plus size={17} />
          新建视频
        </Button>
      </div>
      {!project ? (
        <Empty title="开始你的第一个项目" description="建立项目，集中管理视频与共享素材。">
          <Button primary onClick={onCreateProject}>
            新建项目
          </Button>
        </Empty>
      ) : !videos.length ? (
        <Empty title="从一小段创意开始" description="创建第一支视频，展开创意，再逐段完成画面。">
          <Button primary onClick={onCreate}>
            新建视频
          </Button>
        </Empty>
      ) : (
        <>
          <div className="library-toolbar">
            <label className="library-search">
              <Search size={17} />
              <Input
                className="pl-10"
                aria-label="搜索视频"
                placeholder="搜索视频名称或创意…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <NativeSelect
              aria-label="筛选制作方式"
              value={mode}
              onChange={(e) => setMode(e.target.value)}
            >
              <option value="all">全部制作方式</option>
              <option value="continuous">持续镜头</option>
              <option value="storyboard">分镜制作</option>
            </NativeSelect>
            <NativeSelect
              aria-label="视频排序"
              value={sort}
              onChange={(e) => setSort(e.target.value)}
            >
              <option value="updated">最近修改</option>
              <option value="created">最近创建</option>
              <option value="title">按名称排序</option>
            </NativeSelect>
            <span className="library-count" role="status">
              {visible.length} 个视频
            </span>
          </div>
          {error && (
            <p role="status" className="library-error">
              {error}
            </p>
          )}
          {visible.length ? (
            <div className="library-grid">
              {visible.map((video) => {
                const summary = summaries.find((s) => s.videoId === video.id),
                  flow = getProductionFlow(video),
                  stage =
                    summary?.progress.stage ??
                    flow.stages.find((s) => video.stageStates[s] !== 'confirmed') ??
                    'export',
                  index = flow.stages.indexOf(stage),
                  complete = summary?.progress.complete ?? false;
                return (
                  <Card className="library-card gap-0 py-0 shadow-none" key={video.id}>
                    <button
                      className="library-cover"
                      disabled={busy}
                      onClick={() => onOpen(video.id, stage)}
                      aria-label={`打开视频：${video.title}`}
                    >
                      <Cover summary={summary} title={video.title} />
                      <span className="library-mode">
                        <Film size={13} />
                        {flow.mode === 'continuous' ? '持续镜头' : '分镜制作'}
                      </span>
                      <span className="library-spec">
                        {video.spec.aspectRatio} · 目标{' '}
                        {video.continuous?.targetSeconds ?? video.spec.targetSeconds} 秒
                      </span>
                    </button>
                    <CardHeader className="library-card-header gap-2 px-4">
                      <CardTitle className="min-w-0">
                        <h2 title={video.title}>{video.title}</h2>
                      </CardTitle>
                      <CardDescription className="library-description text-xs leading-[1.7]">
                        {video.brief || '还没有填写创意，打开视频开始构思。'}
                      </CardDescription>
                    </CardHeader>
                    <div className="library-progress">
                      <div>
                        <span className={complete ? 'library-complete' : ''}>
                          {complete ? '制作已完成' : flow.labels[index]}
                        </span>
                        <span>
                          {summary?.segmentCount
                            ? `${summary.adoptedCount} / ${summary.segmentCount} 段已采用`
                            : '待规划段落'}
                        </span>
                      </div>
                      <div
                        className="library-steps"
                        aria-label={`制作步骤：${complete ? '全部完成' : flow.labels[index]}`}
                      >
                        {flow.stages.map((s) => (
                          <span
                            key={s}
                            data-complete={
                              summary?.progress.completedStages.includes(s) ??
                              video.stageStates[s] === 'confirmed'
                            }
                            data-current={!complete && s === stage}
                          />
                        ))}
                      </div>
                    </div>
                    <CardFooter className="library-card-footer px-4">
                      <Button
                        small
                        className="text-button danger"
                        disabled={busy || removing}
                        aria-label={`删除视频：${video.title}`}
                        title="删除视频"
                        onClick={() => {
                          setDeleting(video);
                          setDeleteError('');
                        }}
                      >
                        <Trash2 size={15} />
                      </Button>
                      <time dateTime={video.updatedAt}>
                        修改于{' '}
                        {new Date(video.updatedAt).toLocaleDateString('zh-CN', {
                          month: '2-digit',
                          day: '2-digit',
                        })}
                      </time>
                      <Button small disabled={busy} onClick={() => onOpen(video.id, stage)}>
                        {complete ? '查看成片' : '继续制作'}
                        <ArrowUpRight size={15} />
                      </Button>
                    </CardFooter>
                  </Card>
                );
              })}
            </div>
          ) : (
            <Empty title="没有找到匹配的视频" description="换个关键词，或清除筛选条件。">
              <Button
                onClick={() => {
                  setQuery('');
                  setMode('all');
                }}
              >
                清除筛选
              </Button>
            </Empty>
          )}
        </>
      )}
      {deleting && (
        <Modal
          title="删除视频"
          onClose={() => {
            if (!removing) setDeleting(undefined);
          }}
        >
          <p>确定删除“{deleting.title}”吗？删除后，该视频将从项目视频列表中移除。</p>
          <p className="muted">项目共享素材和已导出的文件不会被删除。</p>
          {deleteError && (
            <p role="alert" className="inline-error">
              {deleteError}
            </p>
          )}
          <div className="modal-actions">
            <Button disabled={removing} onClick={() => setDeleting(undefined)}>
              取消
            </Button>
            <Button
              className="danger"
              disabled={busy || removing}
              loading={removing}
              onClick={async () => {
                setRemoving(true);
                setDeleteError('');
                try {
                  await onDelete(deleting);
                  setDeleting(undefined);
                } catch (error) {
                  setDeleteError(error instanceof Error ? error.message : String(error));
                } finally {
                  setRemoving(false);
                }
              }}
            >
              <Trash2 size={15} />
              确认删除
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
