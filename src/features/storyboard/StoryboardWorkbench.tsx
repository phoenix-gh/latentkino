import { confirmAction } from '../../renderer/dialogs';
import {
  canRetryImageDownload,
  ImageGenerationHint,
  useImageGenerationTarget,
} from '../settings/ImageGenerationHint';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Grid2X2,
  ImagePlus,
  LayoutPanelLeft,
  Plus,
  Save,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  ZoomIn,
} from 'lucide-react';
import type { Asset, Settings, Stage, Workspace } from '../../shared/domain';
import type { BoardShot } from './types';
import { Button, Empty, Field, MediaImage, Modal, unwrap } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Badge } from '../../components/ui/badge';
import { VideoSettingsDialog } from '../settings/VideoSettingsDialog';
import { VideoTemplateDialog } from '../prompts/VideoTemplateDialog';
import { SavePresetDialog } from '../prompts/SavePresetDialog';
import { EpisodeAssetsWorkbench } from './EpisodeAssetsWorkbench';
import './storyboard.css';

type Props = {
  workspace: Workspace;
  settings?: Settings;
  refresh: () => Promise<void>;
  onStage: (stage: Stage) => void;
  onDirtyChange: (dirty: boolean) => void;
  setGuard: (fn: ((next: () => void) => void) | null) => void;
};
const content = (shots: BoardShot[]) =>
  JSON.stringify(
    shots.map(({ revision, updatedAt, createdAt, imageNeedsReview, missingAssetNames, ...s }) => s),
  );
export function StoryboardWorkbench(props: Props) {
  return <BoardSession key={props.workspace.video.id} {...props} />;
}
function BoardSession({
  workspace: w,
  settings,
  refresh,
  onStage,
  onDirtyChange,
  setGuard,
}: Props) {
  const [shots, setShots] = useState<BoardShot[]>([]),
    [base, setBase] = useState('[]'),
    [ready, setReady] = useState(false),
    [selected, setSelected] = useState(''),
    [overview, setOverview] = useState(false),
    [rail, setRail] = useState(true),
    [tab, setTab] = useState<'image' | 'edit'>('image');
  const [pending, setPending] = useState(''),
    [error, setError] = useState(''),
    [previewVersion, setPreviewVersion] = useState(''),
    [large, setLarge] = useState<string>(),
    [refsOpen, setRefsOpen] = useState(false),
    [assetSearch, setAssetSearch] = useState(''),
    [supplement, setSupplement] = useState(false),
    [childDirty, setChildDirty] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false),
    [settingsDirty, setSettingsDirty] = useState(false),
    [template, setTemplate] = useState<'storyboard' | 'storyboardImage'>(),
    [templateDirty, setTemplateDirty] = useState(false),
    [preset, setPreset] = useState(false);
  const imageGeneration = useImageGenerationTarget(w.project, settings);
  const live = useRef(true),
    locked = useRef(false),
    revision = useRef(w.video.revision),
    dragging = useRef(''),
    draftRef = useRef(shots),
    nestedGuard = useRef<((next: () => void) => void) | null>(null);
  draftRef.current = shots;
  const dirty = content(shots) !== base,
    anyDirty = dirty || childDirty || settingsDirty || templateDirty,
    busy = !!pending,
    current = shots.find((s) => s.id === selected) ?? shots[0];
  const versions = w.assetVersions.filter((v) => v.assetId === current?.imageAssetId),
    version =
      versions.find((v) => v.id === previewVersion) ??
      versions.find((v) => v.id === current?.adoptedVersionId) ??
      versions.at(-1);
  const active =
    current &&
    w.jobs.find((job) => job.assetId === current.imageAssetId && isJobFollowUpActive(job));
  const latestJob = current && w.jobs.filter((job) => job.assetId === current.imageAssetId).at(-1);
  const recoverableJob = canRetryImageDownload(active ?? latestJob)
    ? (active ?? latestJob)
    : undefined;
  const assets = w.assets.filter(
    (a) => a.type !== 'frame' && (!a.videoId || a.videoId === w.video.id),
  );
  async function fetchState() {
    const state = await unwrap(window.studio.storyboard.get({ videoId: w.video.id })),
      fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id }));
    return { state, video: fresh.video };
  }
  function apply(value: Awaited<ReturnType<typeof fetchState>>) {
    if (!live.current) return;
    revision.current = value.video.revision;
    setShots(value.state.shots);
    setBase(content(value.state.shots));
    setSelected((id) =>
      value.state.shots.some((s) => s.id === id) ? id : (value.state.shots[0]?.id ?? ''),
    );
    setReady(true);
  }
  async function reload() {
    const next = await fetchState();
    apply(next);
    await refresh();
    return next;
  }
  useEffect(() => {
    live.current = true;
    void reload().catch((e) => setError(e.message));
    return () => {
      live.current = false;
    };
  }, [w.video.id]);
  useEffect(() => {
    onDirtyChange(anyDirty);
    setGuard(async (next) => {
      if (locked.current) {
        setError('操作进行中，请稍候。');
        return;
      }
      if (!anyDirty || (await confirmAction('分镜有未保存修改，放弃修改并离开？'))) next();
    });
    return () => {
      onDirtyChange(false);
      setGuard(null);
    };
  }, [anyDirty, busy]);
  async function action(key: string, fn: () => Promise<unknown>) {
    if (locked.current) return;
    locked.current = true;
    setPending(key);
    setError('');
    try {
      await fn();
    } catch (e) {
      if (live.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      locked.current = false;
      if (live.current) setPending('');
    }
  }
  async function save() {
    if (content(draftRef.current) !== base) {
      await unwrap(
        window.studio.storyboard.save({
          videoId: w.video.id,
          shots: draftRef.current,
          expectedRevision: revision.current,
        }),
      );
      return reload();
    }
    const next = await fetchState();
    apply(next);
    await refresh();
    return next;
  }
  function change(patch: Partial<BoardShot>) {
    if (!current || busy) return;
    setShots((rows) => rows.map((s) => (s.id === current.id ? { ...s, ...patch } : s)));
  }
  function choose(id: string) {
    setSelected(id);
    setPreviewVersion('');
    setOverview(false);
  }
  function move(id: string, to: number) {
    if (busy) return;
    setShots((rows) => {
      const next = [...rows],
        index = next.findIndex((s) => s.id === id);
      if (index < 0 || to < 0 || to >= next.length) return rows;
      next.splice(to, 0, next.splice(index, 1)[0]);
      return next.map((s, order) => ({ ...s, order }));
    });
  }
  function add() {
    const now = new Date().toISOString(),
      shot: BoardShot = {
        id: crypto.randomUUID(),
        videoId: w.video.id,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        order: shots.length,
        title: `镜头 ${shots.length + 1}`,
        description: '',
        motionIntent: '',
        seconds: 5,
        referenceVersionIds: [],
        imagePrompt: { zh: '', en: '' },
        active: true,
      };
    setShots((rows) => [...rows, shot]);
    choose(shot.id);
    setTab('edit');
  }
  async function operation(
    name: 'generatePrompt' | 'generateImage' | 'adopt' | 'clearAdoption',
    versionId?: string,
  ) {
    if (!current) return;
    const id = current.id,
      next = await save();
    await unwrap<unknown>(
      window.studio.storyboard[name]({
        videoId: w.video.id,
        shotId: id,
        expectedRevision: next.video.revision,
        versionId: versionId!,
      }),
    );
    await reload();
  }
  function generateOrRecoverImage() {
    if (recoverableJob) {
      return action('retry-image', async () => {
        await unwrap(window.studio.jobs.retryImageDownload({ jobId: recoverableJob.id }));
        await refresh();
      });
    }
    return action('image', () => operation('generateImage'));
  }
  function assetFor(id: string): Asset | undefined {
    return (
      assets.find(
        (a) =>
          a.videoId === w.video.id && (a.adoptedVersionId === id || a.sourceAssetVersionId === id),
      ) ?? assets.find((a) => a.id === w.assetVersions.find((v) => v.id === id)?.assetId)
    );
  }
  function toggleRef(id: string) {
    if (!current) return;
    const ids = current.referenceVersionIds.includes(id)
      ? current.referenceVersionIds.filter((x) => x !== id)
      : [...current.referenceVersionIds, id];
    change({
      referenceVersionIds: ids,
      assetNames: [
        ...new Set([
          ...missing,
          ...ids.map((id) => assetFor(id)?.name).filter((n): n is string => !!n),
        ]),
      ],
    });
  }
  const missing =
    current?.missingAssetNames?.filter(
      (name) => !current.referenceVersionIds.some((id) => assetFor(id)?.name === name),
    ) ?? [];
  function shotStatus(s: BoardShot) {
    if (s.imageNeedsReview) return '待核对';
    if (w.jobs.some((job) => job.assetId === s.imageAssetId && isJobFollowUpActive(job)))
      return '生成中';
    return s.adoptedVersionId
      ? '已采用'
      : w.assetVersions.some((v) => v.assetId === s.imageAssetId)
        ? '待采用'
        : '待生成';
  }
  function tile(s: BoardShot, index: number) {
    const v =
      w.assetVersions.find((v) => v.id === s.adoptedVersionId) ??
      w.assetVersions.filter((v) => v.assetId === s.imageAssetId).at(-1);
    return (
      <button
        key={s.id}
        className={`board-tile${current?.id === s.id ? ' is-selected' : ''}`}
        disabled={busy}
        draggable={!busy}
        onDragStart={() => {
          dragging.current = s.id;
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          move(dragging.current, index);
        }}
        onClick={() => choose(s.id)}
        aria-label={`编辑分镜 ${index + 1}：${s.title}`}
        aria-pressed={current?.id === s.id}
      >
        <MediaImage fileId={v?.fileId} alt={s.title} />
        <span className="board-tile-duration">{s.seconds} 秒</span>
        <span className="board-tile-status">{shotStatus(s)}</span>
        <span className="board-tile-title">
          <small>{String(index + 1).padStart(2, '0')}</small>
          {s.title || '未命名镜头'}
        </span>
      </button>
    );
  }
  return (
    <div className="workbench storyboard-workbench">
      <div className="workbench-heading">
        <div>
          <h1>分镜设计</h1>
          <p>
            {shots.length} 个镜头 · {shots.reduce((n, s) => n + s.seconds, 0)} 秒 ·{' '}
            {dirty ? '有未保存修改' : '已保存'}
          </p>
        </div>
        <div className="top-actions">
          <Button disabled={busy || !ready} onClick={() => setOverview(!overview)}>
            {overview ? <LayoutPanelLeft size={16} /> : <Grid2X2 size={16} />}{' '}
            {overview ? '编辑模式' : '总览'}
          </Button>
          <Button
            disabled={busy}
            onClick={() =>
              action('settings', async () => {
                await save();
                setSettingsOpen(true);
              })
            }
          >
            <Settings2 size={16} />
            视频设置
          </Button>
          <Button
            disabled={busy || !ready}
            loading={pending === 'plan'}
            onClick={() =>
              action('plan', async () => {
                if (
                  shots.length &&
                  !(await confirmAction(
                    '重新规划将更新分镜，未匹配的镜头会归档，已有图片和视频保留。继续？',
                  ))
                )
                  return;
                await save();
                await unwrap(
                  window.studio.authoring.generate({ videoId: w.video.id, stage: 'storyboard' }),
                );
                await reload();
              })
            }
          >
            <Sparkles size={16} />
            {shots.length ? '重新规划' : '规划分镜'}
          </Button>
          <Button
            disabled={busy || !dirty}
            loading={pending === 'save'}
            onClick={() => action('save', save)}
          >
            <Save size={16} />
            保存修改
          </Button>
          <Button
            primary
            disabled={busy || !shots.length}
            onClick={() =>
              action('confirm', async () => {
                await save();
                await unwrap(
                  window.studio.authoring.confirm({ videoId: w.video.id, stage: 'storyboard' }),
                );
                await refresh();
                onStage('plan');
              })
            }
          >
            确认并继续
            <ChevronRight size={16} />
          </Button>
        </div>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {!ready ? (
        <p>正在载入分镜…</p>
      ) : !shots.length ? (
        <Empty
          title="把故事变成镜头"
          description="根据脚本规划分镜，引用本集角色、场景和道具生成画面。"
        >
          <Button primary disabled={busy} onClick={add}>
            <Plus size={16} />
            手动添加镜头
          </Button>
        </Empty>
      ) : overview ? (
        <div className="board-overview">
          {shots.map(tile)}
          <button className="board-add-tile" disabled={busy} onClick={add}>
            <Plus />
            添加镜头
          </button>
        </div>
      ) : (
        current && (
          <>
            <div className="board-mobile-tabs">
              <Button onClick={() => setTab('image')} primary={tab === 'image'}>
                画面
              </Button>
              <Button onClick={() => setTab('edit')} primary={tab === 'edit'}>
                编辑
              </Button>
            </div>
            <div className={`board-layout${rail ? '' : ' rail-collapsed'}`} data-tab={tab}>
              {rail && (
                <aside className="board-rail">
                  <div className="board-section-title">
                    <strong>镜头列表</strong>
                    <Button small aria-label="收起镜头列表" onClick={() => setRail(false)}>
                      <ChevronLeft size={16} />
                    </Button>
                  </div>
                  <div className="board-rail-list">{shots.map(tile)}</div>
                  <Button disabled={busy} onClick={add}>
                    <Plus size={16} />
                    添加镜头
                  </Button>
                </aside>
              )}
              <section className="board-picture" aria-label="分镜画面">
                <div className="board-section-title">
                  <strong>{current.title}</strong>
                  <div className="board-tools">
                    {!rail && (
                      <Button small onClick={() => setRail(true)}>
                        镜头列表
                      </Button>
                    )}
                    <Badge
                      variant={
                        current.adoptedVersionId && !current.imageNeedsReview
                          ? 'success'
                          : 'secondary'
                      }
                    >
                      {shotStatus(current)}
                    </Badge>
                  </div>
                </div>
                <button
                  className="board-large-image"
                  style={{ aspectRatio: w.video.spec.aspectRatio.replace(':', '/') }}
                  disabled={!version}
                  aria-label="放大分镜图片"
                  onClick={() => version && setLarge(version.fileId)}
                >
                  {version ? (
                    <>
                      <MediaImage fileId={version.fileId} alt={current.title} />
                      <span>
                        <ZoomIn size={16} />
                        放大查看
                      </span>
                    </>
                  ) : (
                    <div>
                      <ImagePlus size={36} />
                      <strong>本镜头的起始画面</strong>
                      <p>引用角色、场景和道具后，生成或导入分镜图</p>
                    </div>
                  )}
                </button>
                {current.imageNeedsReview && (
                  <p className="context-hint">
                    镜头内容或引用已变化，已采用图片需要重新核对。可重新生成，或取消采用后使用文字生成视频。
                  </p>
                )}
                <div className="board-versions" aria-label="分镜图片版本">
                  {versions.map((v, i) => (
                    <button
                      key={v.id}
                      className={version?.id === v.id ? 'selected' : ''}
                      onClick={() => setPreviewVersion(v.id)}
                      aria-label={`预览分镜版本 ${i + 1}`}
                    >
                      <MediaImage fileId={v.fileId} alt={`版本 ${i + 1}`} />
                      <span>
                        v{i + 1}
                        {v.id === current.adoptedVersionId ? ' · 已采用' : ''}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="board-tools">
                  <Button
                    disabled={
                      busy ||
                      !version ||
                      (current.adoptedVersionId === version?.id && !current.imageNeedsReview)
                    }
                    loading={pending === 'adopt'}
                    onClick={() => action('adopt', () => operation('adopt', version?.id))}
                  >
                    <Check size={16} />
                    采用此版本
                  </Button>
                  <Button
                    disabled={busy}
                    loading={pending === 'import'}
                    onClick={() =>
                      action('import', async () => {
                        const id = current.id;
                        await save();
                        const a = await unwrap(
                          window.studio.storyboard.imageAsset({ videoId: w.video.id, shotId: id }),
                        );
                        await unwrap(window.studio.assets.import({ assetId: a.id }));
                        await reload();
                      })
                    }
                  >
                    <Upload size={16} />
                    导入图片
                  </Button>
                  {current.adoptedVersionId && (
                    <Button
                      small
                      disabled={busy}
                      onClick={() => action('clear', () => operation('clearAdoption'))}
                    >
                      取消采用
                    </Button>
                  )}
                </div>
                {latestJob?.error && <p className="inline-error">{latestJob.error}</p>}
              </section>
              <section className="board-edit" aria-label="分镜编辑">
                <div className="board-section-title">
                  <strong>镜头内容</strong>
                  <div className="board-tools">
                    <Button
                      small
                      disabled={busy || current.order === 0}
                      aria-label="镜头前移"
                      onClick={() => move(current.id, current.order - 1)}
                    >
                      <ArrowUp size={15} />
                    </Button>
                    <Button
                      small
                      disabled={busy || current.order === shots.length - 1}
                      aria-label="镜头后移"
                      onClick={() => move(current.id, current.order + 1)}
                    >
                      <ArrowDown size={15} />
                    </Button>
                    <Button
                      small
                      disabled={busy}
                      aria-label="移除当前镜头"
                      onClick={async () => {
                        if (await confirmAction('将当前镜头移出分镜？已有图片和视频会保留。'))
                          setShots((rows) =>
                            rows
                              .filter((s) => s.id !== current.id)
                              .map((s, order) => ({ ...s, order })),
                          );
                      }}
                    >
                      <Trash2 size={15} />
                    </Button>
                  </div>
                </div>
                <fieldset disabled={busy}>
                  <div className="board-name-row">
                    <Field label="镜头名称">
                      <Input
                        value={current.title}
                        onChange={(e) => change({ title: e.target.value })}
                      />
                    </Field>
                    <Field label="时长（秒）">
                      <Input
                        type="number"
                        min={1}
                        max={600}
                        value={current.seconds}
                        onChange={(e) => change({ seconds: Number(e.target.value) })}
                      />
                    </Field>
                  </div>
                  <Field label="画面描述">
                    <Textarea
                      className="board-description min-h-[180px]"
                      value={current.description}
                      onChange={(e) => change({ description: e.target.value })}
                    />
                  </Field>
                  <Field label="动作、运镜与声音">
                    <Textarea
                      className="min-h-[100px]"
                      value={current.motionIntent}
                      onChange={(e) => change({ motionIntent: e.target.value })}
                    />
                  </Field>
                </fieldset>
                <div className="board-section-title">
                  <strong>引用素材</strong>
                  <Button small disabled={busy} onClick={() => setRefsOpen(true)}>
                    选择素材
                  </Button>
                </div>
                <div className="board-references">
                  {current.referenceVersionIds.map((id) => {
                    const v = w.assetVersions.find((v) => v.id === id),
                      a = assetFor(id);
                    return (
                      <button key={id} onClick={() => setRefsOpen(true)}>
                        <MediaImage fileId={v?.fileId} alt={a?.name ?? '缺失素材'} />
                        <span>{a?.name ?? '素材已不可用'}</span>
                      </button>
                    );
                  })}
                </div>
                {!!missing.length && (
                  <div className="context-hint">
                    待补充：
                    {missing.map((name) => (
                      <span key={name}>
                        {name}
                        <Button
                          small
                          disabled={busy}
                          aria-label={`移除缺失引用 ${name}`}
                          onClick={() =>
                            change({
                              assetNames: current.assetNames?.filter((n) => n !== name),
                              missingAssetNames: current.missingAssetNames?.filter(
                                (n) => n !== name,
                              ),
                            })
                          }
                        >
                          移除引用
                        </Button>
                      </span>
                    ))}
                    <Button
                      small
                      disabled={busy}
                      onClick={() =>
                        action('supplement', async () => {
                          await save();
                          setSupplement(true);
                        })
                      }
                    >
                      补充素材
                    </Button>
                  </div>
                )}
                {!current.referenceVersionIds.length && (
                  <p className="muted">可选择本集或共享素材的具体图片版本，也可仅依据文字生成。</p>
                )}
                <div className="board-section-title">
                  <strong>图片提示词</strong>
                  <Button
                    small
                    disabled={busy || !current.description.trim()}
                    loading={pending === 'prompt'}
                    onClick={() => action('prompt', () => operation('generatePrompt'))}
                  >
                    <Sparkles size={15} />
                    编写图片提示词
                  </Button>
                </div>
                <Field label="中文图片提示词">
                  <Textarea
                    disabled={busy}
                    className="min-h-[140px]"
                    value={current.imagePrompt.zh}
                    onChange={(e) =>
                      change({ imagePrompt: { ...current.imagePrompt, zh: e.target.value } })
                    }
                  />
                </Field>
                <Field label="English 图片提示词">
                  <Textarea
                    disabled={busy}
                    className="min-h-[140px]"
                    value={current.imagePrompt.en}
                    onChange={(e) =>
                      change({ imagePrompt: { ...current.imagePrompt, en: e.target.value } })
                    }
                  />
                </Field>
                <ImageGenerationHint
                  project={w.project}
                  settings={imageGeneration.settings}
                  spec={w.video.spec}
                />
                <Button
                  primary
                  disabled={
                    busy ||
                    (!recoverableJob &&
                      (!imageGeneration.available ||
                        !!active ||
                        !current.description.trim() ||
                        (!current.imagePrompt.en.trim() && !current.imagePrompt.zh.trim())))
                  }
                  loading={
                    pending === 'image' ||
                    pending === 'retry-image' ||
                    (!!active && !recoverableJob)
                  }
                  onClick={generateOrRecoverImage}
                >
                  <Sparkles size={16} />
                  {recoverableJob ? '重新下载图片' : '生成分镜图'}
                </Button>
              </section>
            </div>
          </>
        )
      )}
      {refsOpen && current && (
        <Modal title="选择分镜引用素材" wide onClose={() => setRefsOpen(false)}>
          <Input
            placeholder="搜索角色、场景或道具"
            aria-label="搜索分镜素材"
            value={assetSearch}
            onChange={(e) => setAssetSearch(e.target.value)}
          />
          <div className="board-reference-picker">
            {assets
              .filter(
                (a) =>
                  (!a.deletedAt ||
                    current.referenceVersionIds.some(
                      (id) =>
                        w.assetVersions.some((v) => v.id === id && v.assetId === a.id) ||
                        id === a.sourceAssetVersionId,
                    )) &&
                  a.name.includes(assetSearch),
              )
              .map((a) => (
                <article key={a.id}>
                  <h3>
                    {a.name}{' '}
                    <small>
                      {a.deletedAt ? '已删除 · 保留当前引用' : a.videoId ? '本集' : '共享'}
                    </small>
                  </h3>
                  <div>
                    {w.assetVersions
                      .filter(
                        (v) =>
                          (v.assetId === a.id || v.id === a.sourceAssetVersionId) &&
                          (!a.deletedAt || current.referenceVersionIds.includes(v.id)),
                      )
                      .map((v, i) => (
                        <button
                          key={v.id}
                          className={current.referenceVersionIds.includes(v.id) ? 'selected' : ''}
                          onClick={() => toggleRef(v.id)}
                          aria-pressed={current.referenceVersionIds.includes(v.id)}
                        >
                          <MediaImage fileId={v.fileId} alt={a.name} />
                          <span>
                            v{i + 1}
                            {current.referenceVersionIds.includes(v.id) ? ' · 已选择' : ''}
                          </span>
                        </button>
                      ))}
                  </div>
                </article>
              ))}
          </div>
          <div className="modal-actions">
            <Button
              onClick={() =>
                action('supplement', async () => {
                  await save();
                  setRefsOpen(false);
                  setSupplement(true);
                })
              }
            >
              补充素材
            </Button>
            <Button primary onClick={() => setRefsOpen(false)}>
              完成选择
            </Button>
          </div>
        </Modal>
      )}
      {large && (
        <Modal title="分镜图片预览" wide onClose={() => setLarge(undefined)}>
          <MediaImage fileId={large} className="full-preview" />
        </Modal>
      )}
      {supplement && (
        <Modal
          title="补充本集素材"
          wide
          onClose={() => {
            const close = () => {
              setSupplement(false);
              setChildDirty(false);
              void action('refresh', reload);
            };
            nestedGuard.current ? nestedGuard.current(close) : close();
          }}
        >
          <EpisodeAssetsWorkbench
            workspace={w}
            settings={settings}
            refresh={refresh}
            onStage={() => {
              setSupplement(false);
              setChildDirty(false);
              void action('refresh', reload);
            }}
            onDirtyChange={setChildDirty}
            setGuard={(fn) => {
              nestedGuard.current = fn;
            }}
          />
        </Modal>
      )}
      {settingsOpen && settings && (
        <VideoSettingsDialog
          video={w.video}
          project={w.project}
          settings={settings}
          onDirtyChange={setSettingsDirty}
          onSaved={async () => {
            await refresh();
            if (!dirty) await reload();
          }}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsDirty(false);
          }}
          onSaveAs={() => {
            setSettingsOpen(false);
            setPreset(true);
          }}
          templateActions={(['storyboard', 'storyboardImage'] as const).map((op) => ({
            label: op === 'storyboard' ? '编辑分镜规划模板' : '编辑分镜图片模板',
            onClick: () => {
              setSettingsOpen(false);
              setTemplate(op);
            },
          }))}
        />
      )}
      {template && (
        <VideoTemplateDialog
          videoId={w.video.id}
          operation={template}
          shotId={current?.id}
          onDirtyChange={setTemplateDirty}
          onClose={() => {
            setTemplate(undefined);
            setTemplateDirty(false);
            void action('refresh', reload);
          }}
        />
      )}
      {preset && <SavePresetDialog videoId={w.video.id} onClose={() => setPreset(false)} />}
    </div>
  );
}
