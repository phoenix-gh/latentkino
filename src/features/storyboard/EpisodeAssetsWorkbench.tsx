import { isEpisodeAsset } from '../../shared/asset-scope';
import { assembleAssetImagePrompt } from '../../shared/asset-image-prompt';
import { ImagePromptPreview } from '../assets/ImagePromptPreview';
import { WorkflowWarning } from '../workflows/WorkflowWarning';
import { AssetConflictDialog } from './AssetConflictDialog';
import {
  extractedAssetKey,
  extractionCandidates,
  type AssetResolution,
} from '../../shared/asset-extraction';
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Plus,
  Save,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  X,
  MoreHorizontal,
  ZoomIn,
  UserRound,
  Mountain,
  Package,
} from 'lucide-react';
import type { Asset, AssetVersion, Job, Settings, Stage, Workspace } from '../../shared/domain';
import {
  Button,
  Empty,
  Field,
  MediaImage,
  Modal,
  STATUS,
  unwrap,
  type ViewProps,
} from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../../components/ui/tabs';
import { Badge } from '../../components/ui/badge';
import { Button as UiButton } from '../../components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from '../../components/ui/dropdown-menu';
import { NativeSelect } from '../../components/ui/native-select';
import { VideoSettingsDialog } from '../settings/VideoSettingsDialog';
import { VideoTemplateDialog } from '../prompts/VideoTemplateDialog';
import { SavePresetDialog } from '../prompts/SavePresetDialog';
import './episode-assets.css';

type ScopedAsset = Asset & {
  videoId?: string;
  sourceAssetVersionId?: string;
  adoptedVersionId?: string;
};
type AssetType = 'character' | 'scene' | 'prop';
type Suggestion = { name: string; type: AssetType; description: string; prompt: string };
type Props = Pick<ViewProps, 'refresh'> &
  Partial<Pick<ViewProps, 'busy' | 'run'>> & {
    workspace: Workspace;
    settings?: Settings;
    onStage: (stage: Stage) => void;
    onDirtyChange: (dirty: boolean) => void;
    setGuard: (fn: ((next: () => void) => void) | null) => void;
  };
const TYPES: Record<AssetType, string> = { character: '角色', scene: '场景', prop: '道具' };
const ACTIVE = [
  'created',
  'waiting_instance',
  'waiting_service',
  'uploading',
  'submitting',
  'queued',
  'running',
  'downloading',
  'unknown',
];
const contentOf = (a: Suggestion) => JSON.stringify([a.name, a.type, a.description, a.prompt]);
function suggestions(content: unknown): Suggestion[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter(
      (a): a is Suggestion =>
        !!a && typeof a === 'object' && typeof a.name === 'string' && a.type in TYPES,
    )
    .map((a) => ({
      name: a.name,
      type: a.type,
      description: typeof a.description === 'string' ? a.description : '',
      prompt: typeof a.prompt === 'string' ? a.prompt : '',
    }));
}

// The keyed session prevents drafts and late responses from crossing video boundaries.
export function EpisodeAssetsWorkbench(props: Props) {
  return <EpisodeAssetsSession key={props.workspace.video.id} {...props} />;
}
function EpisodeAssetsSession({
  workspace: w,
  settings,
  refresh,
  onStage,
  onDirtyChange,
  setGuard,
  busy: externalBusy = false,
}: Props) {
  const latest = w.stages.filter((s) => s.stage === 'assets').at(-1);
  const [rows, setRows] = useState(() => suggestions(latest?.content)),
    [baseRows, setBaseRows] = useState(() => JSON.stringify(suggestions(latest?.content)));
  const [drafts, setDrafts] = useState<Record<string, ScopedAsset>>({}),
    [selectedId, setSelectedId] = useState(''),
    [previewId, setPreviewId] = useState(''),
    [zoom, setZoom] = useState<AssetVersion>();
  const [filter, setFilter] = useState<'all' | 'missing' | 'ready'>('all'),
    [search, setSearch] = useState(''),
    [picker, setPicker] = useState(false),
    [pickerSearch, setPickerSearch] = useState('');
  const [pending, setPending] = useState(''),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [showList, setShowList] = useState(latest?.status !== 'confirmed');
  const [confirmation, setConfirmation] = useState<{
    stageId: string;
    rows: Suggestion[];
    assets: Asset[];
    versions: AssetVersion[];
  }>();
  const [settingsOpen, setSettingsOpen] = useState(false),
    [settingsDirty, setSettingsDirty] = useState(false),
    [template, setTemplate] = useState<'assets' | 'assetImage'>(),
    [templateDirty, setTemplateDirty] = useState(false),
    [preset, setPreset] = useState(false);
  const editorRef = useRef<HTMLElement>(null);
  const mounted = useRef(true),
    lock = useRef(false),
    seenStage = useRef(latest?.id);
  const assets = (w.assets as ScopedAsset[]).filter(
    (a) =>
      !a.deletedAt &&
      a.projectId === w.project.id &&
      a.type !== 'frame' &&
      (!a.videoId || a.videoId === w.video.id),
  );
  const shared = assets.filter((a) => !a.videoId),
    episode = assets.filter((a) => isEpisodeAsset(a, w.video.id));
  const rowsDirty = JSON.stringify(rows) !== baseRows;
  const assetDirty = Object.values(drafts).some((a) => {
    const original = assets.find((b) => b.id === a.id);
    return !original || contentOf(a as Suggestion) !== contentOf(original as Suggestion);
  });
  const dirty = rowsDirty || assetDirty || settingsDirty || templateDirty,
    busy = externalBusy || !!pending;
  const selected = assets.find((a) => a.id === selectedId),
    draft = selected && (drafts[selected.id] ?? selected);
  const versionsFor = (a: ScopedAsset) =>
    w.assetVersions.filter((v) => v.assetId === a.id || v.id === a.sourceAssetVersionId);
  const adopted = (a: ScopedAsset) =>
    w.assetVersions.find(
      (v) => v.id === a.adoptedVersionId && (v.assetId === a.id || v.id === a.sourceAssetVersionId),
    );
  const versions = draft ? versionsFor(draft) : [],
    preview =
      versions.find((v) => v.id === previewId) ?? (draft && adopted(draft)) ?? versions.at(-1);
  const [trackedJobs, setTrackedJobs] = useState<Record<string, Job>>({});
  const jobsById = new Map(w.jobs.map((j) => [j.id, j]));
  for (const job of Object.values(trackedJobs)) {
    const current = jobsById.get(job.id);
    if (!current || current.revision < job.revision) jobsById.set(job.id, job);
  }
  const assetJobs = [...jobsById.values()];
  const activeJob = (a: ScopedAsset) =>
    assetJobs.find((j) => j.assetId === a.id && ACTIVE.includes(j.status));
  const selectedJob = draft
    ? (activeJob(draft) ??
      assetJobs
        .filter((j) => j.assetId === draft.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .at(-1))
    : undefined;
  const activeIds = assetJobs
    .filter((j) => j.assetId && ACTIVE.includes(j.status))
    .map((j) => j.id)
    .sort()
    .join(',');
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!activeIds) return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const results = await Promise.allSettled(
        activeIds.split(',').map((jobId) => unwrap(window.studio.jobs.get({ jobId }))),
      );
      if (disposed) return;
      const jobs = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value.job] : [],
      );
      setTrackedJobs((current) => {
        const next = { ...current };
        for (const job of jobs)
          if (!next[job.id] || next[job.id].revision <= job.revision) next[job.id] = job;
        return next;
      });
      if (jobs.some((job) => !ACTIVE.includes(job.status)))
        void refreshRef.current().catch(() => {});
      timer = setTimeout(() => void poll(), 1500);
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [activeIds]);
  const relevant = new Set(rows.map((a) => `${a.type}:${a.name}`));
  const cards = [
    ...episode,
    ...shared.filter(
      (a) =>
        !isEpisodeAsset(a, w.video.id) &&
        relevant.has(`${a.type}:${a.name}`) &&
        !episode.some(
          (e) =>
            e.sourceAssetVersionId &&
            w.assetVersions.some((v) => v.id === e.sourceAssetVersionId && v.assetId === a.id),
        ),
    ),
  ];
  const visible = cards.filter(
    (a) =>
      (filter === 'all' || (filter === 'ready') === !!adopted(a)) &&
      `${a.name} ${a.description}`.toLowerCase().includes(search.toLowerCase()),
  );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (latest?.id !== seenStage.current && !rowsDirty && !lock.current) {
      seenStage.current = latest?.id;
      const next = suggestions(latest?.content);
      setRows(next);
      setBaseRows(JSON.stringify(next));
      setShowList(latest?.status !== 'confirmed');
    }
  }, [latest?.id, rowsDirty]);
  useEffect(() => {
    onDirtyChange(dirty);
    setGuard((next) => {
      if (lock.current) {
        setNotice('操作进行中，请稍候再离开。');
        return;
      }
      if (!dirty || window.confirm('素材有未保存修改，放弃修改并离开？')) next();
    });
    const before = (e: BeforeUnloadEvent) => {
      if (dirty || lock.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', before);
    return () => {
      onDirtyChange(false);
      setGuard(null);
      window.removeEventListener('beforeunload', before);
    };
  }, [dirty, onDirtyChange, setGuard]);
  async function action(key: string, fn: () => Promise<void>) {
    if (lock.current || externalBusy) return;
    lock.current = true;
    setPending(key);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      lock.current = false;
      if (mounted.current) setPending('');
    }
  }
  function removeAsset(a: ScopedAsset) {
    return action('delete', async () => {
      if (
        !window.confirm(
          `删除本集资产「${drafts[a.id]?.name ?? a.name}」？将移除资产并放弃其未保存修改，已有分镜、视频和历史图片引用会保留。`,
        )
      )
        return;
      await unwrap(window.studio.assets.remove({ assetId: a.id, revision: a.revision }));
      setDrafts((current) => {
        const next = { ...current };
        delete next[a.id];
        return next;
      });
      if (selectedId === a.id) {
        setSelectedId('');
        setPreviewId('');
      }
      await refresh();
      setNotice('资产已删除，已有作品引用保留。');
    });
  }
  function select(a: ScopedAsset) {
    if (busy) return;
    setSelectedId(a.id);
    setPreviewId('');
    setShowList(false);
  }
  useEffect(() => {
    if (!draft) return;
    const scroller = editorRef.current?.closest('.main-workspace');
    if (scroller) scroller.scrollTop = 0;
  }, [!!draft]);
  function edit(patch: Partial<ScopedAsset>) {
    if (draft && !busy)
      setDrafts((current) => ({ ...current, [draft.id]: { ...draft, ...patch } }));
  }
  async function saveAsset(a: ScopedAsset): Promise<ScopedAsset> {
    if (!a.name.trim()) throw Error('请填写素材名称。');
    if (!isEpisodeAsset(a, w.video.id)) {
      const source = preview?.assetId === a.id ? preview : (adopted(a) ?? versionsFor(a).at(-1));
      const input = {
        projectId: w.project.id,
        videoId: w.video.id,
        type: a.type,
        name: a.name.trim(),
        description: a.description,
        prompt: a.prompt,
        sourceAssetVersionId: source?.id,
        adoptedVersionId: source?.id,
      };
      const created = await unwrap(window.studio.assets.create(input));
      if (mounted.current) {
        setSelectedId(created.id);
        setDrafts((current) => {
          const next = { ...current };
          delete next[a.id];
          return next;
        });
      }
      return created;
    }
    const original = assets.find((b) => b.id === a.id);
    if (original && contentOf(a as Suggestion) === contentOf(original as Suggestion)) {
      if (mounted.current)
        setDrafts((current) => {
          const next = { ...current };
          delete next[a.id];
          return next;
        });
      return a;
    }
    const saved = await unwrap(window.studio.assets.save({ ...a, name: a.name.trim() }));
    if (mounted.current)
      setDrafts((current) => {
        const next = { ...current };
        delete next[a.id];
        return next;
      });
    return saved;
  }
  async function saveRows() {
    if (rows.some((a) => !a.name.trim())) throw Error('请补全清单中的素材名称。');
    const saved = await unwrap(
      window.studio.authoring.save({
        videoId: w.video.id,
        stage: 'assets',
        content: rows.map((a) => ({ ...a, name: a.name.trim() })),
      }),
    );
    if (mounted.current) {
      seenStage.current = saved.id;
      const next = suggestions(saved.content);
      setRows(next);
      setBaseRows(JSON.stringify(next));
    }
  }
  async function saveAll() {
    for (const a of Object.values(drafts)) {
      const original = assets.find((b) => b.id === a.id);
      if (!original || contentOf(a as Suggestion) !== contentOf(original as Suggestion))
        await saveAsset(a);
    }
    if (rowsDirty) await saveRows();
    await refresh();
  }
  async function finishConfirmation(stageId: string, assetResolutions: AssetResolution[] = []) {
    await unwrap(
      window.studio.authoring.confirm({
        videoId: w.video.id,
        stage: 'assets',
        assetsStageId: stageId,
        assetResolutions,
      }),
    );
    await refresh();
    if (mounted.current) {
      setDrafts({});
      setConfirmation(undefined);
      setShowList(false);
      setNotice(
        assetResolutions.some((c) => c.action === 'new_version')
          ? '清单已确认，新图片正在生成；旧图片和采用状态已保留。'
          : '素材清单已确认，已按选择处理同名资产。',
      );
    }
  }
  async function prepareConfirmation() {
    const keys = rows.map(extractedAssetKey);
    if (new Set(keys).size !== keys.length)
      throw Error('清单中存在同类型同名条目，请合并或移除重复条目后确认。');
    await saveAll();
    await saveRows();
    const fresh = await unwrap(window.studio.videos.get({ videoId: w.video.id })),
      stage = fresh.stages.filter((s) => s.stage === 'assets').at(-1)!;
    const proposed = suggestions(stage.content);
    if (proposed.some((row) => extractionCandidates(row, fresh.assets, w.video.id).length)) {
      setConfirmation({
        stageId: stage.id,
        rows: proposed,
        assets: fresh.assets,
        versions: fresh.assetVersions,
      });
      return;
    }
    await finishConfirmation(stage.id);
  }
  async function reuse(a: ScopedAsset, v?: AssetVersion) {
    const input = {
      projectId: w.project.id,
      videoId: w.video.id,
      type: a.type,
      name: a.name,
      description: a.description,
      prompt: a.prompt,
      sourceAssetVersionId: v?.id,
      adoptedVersionId: v?.id,
    };
    const saved = await unwrap(window.studio.assets.create(input));
    await refresh();
    if (mounted.current) {
      setDrafts((current) => {
        const next = { ...current };
        delete next[a.id];
        return next;
      });
      setPicker(false);
      select(saved);
      setNotice('已创建本集素材副本；共享素材保持原样。');
    }
  }
  const navigate = (stage: Stage) => {
    if (!busy && (!dirty || window.confirm('素材有未保存修改，放弃修改并离开？'))) onStage(stage);
  };
  const extractionFields = (
    <>
      <div className="ea-suggestions">
        {rows.map((row, index) => (
          <article className="ea-suggestion" key={index}>
            <div className="ea-suggestion-title">
              <NativeSelect
                aria-label={`条目 ${index + 1} 类型`}
                disabled={busy}
                value={row.type}
                onChange={(e) =>
                  setRows((current) =>
                    current.map((r, i) =>
                      i === index ? { ...r, type: e.target.value as AssetType } : r,
                    ),
                  )
                }
              >
                {Object.entries(TYPES).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
              <Input
                aria-label={`条目 ${index + 1} 名称`}
                placeholder="素材名称"
                disabled={busy}
                value={row.name}
                onChange={(e) =>
                  setRows((current) =>
                    current.map((r, i) => (i === index ? { ...r, name: e.target.value } : r)),
                  )
                }
              />
              <Button
                small
                disabled={busy}
                aria-label={`移除条目 ${index + 1}`}
                onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
              >
                <Trash2 size={15} />
              </Button>
            </div>
            <Field label="外观与用途">
              <Textarea
                rows={3}
                disabled={busy}
                value={row.description}
                onChange={(e) =>
                  setRows((current) =>
                    current.map((r, i) =>
                      i === index ? { ...r, description: e.target.value } : r,
                    ),
                  )
                }
              />
            </Field>
          </article>
        ))}
      </div>
      <div className="ea-confirm">
        <span className="muted">确认时核对同名资产；新资产创建为本集素材。</span>
        <Button
          primary
          disabled={busy || !rows.length}
          loading={pending === 'confirm'}
          onClick={() => action('confirm', prepareConfirmation)}
        >
          <Check size={16} />
          确认素材清单
        </Button>
      </div>
    </>
  );
  return (
    <div className={`episode-assets-workbench${draft ? ' ea-focused' : ''}`}>
      <header className="ea-heading">
        <div>
          <p className="ea-eyebrow">故事脚本 / 素材准备 / 分镜设计</p>
          <h1>素材准备</h1>
          <p className="muted">为本集准备角色、场景和道具。图片可随时补充，不影响开始分镜。</p>
        </div>
        <div className="ea-actions">
          <Button disabled={busy} onClick={() => navigate('script')}>
            <ArrowLeft size={16} />
            故事脚本
          </Button>
          <Button disabled={busy} onClick={() => setSettingsOpen(true)}>
            <Settings2 size={16} />
            视频设置
          </Button>
          <Button
            disabled={busy || (!assetDirty && !rowsDirty)}
            loading={pending === 'save'}
            onClick={() => action('save', saveAll)}
          >
            <Save size={16} />
            保存修改{dirty ? ' *' : ''}
          </Button>
          <Button primary disabled={busy} onClick={() => navigate('storyboard')}>
            前往分镜
            <ArrowRight size={16} />
          </Button>
        </div>
      </header>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="inline-notice" role="status">
          {notice}
        </p>
      )}
      <section className="ea-extraction">
        <div className="ea-section-title">
          <div>
            <h2>本集素材清单</h2>
            <p className="muted">从已保存的脚本提取，核对后再创建素材；已有图片与素材不会删除。</p>
          </div>
          <div className="ea-actions">
            <Button
              disabled={busy}
              loading={pending === 'extract'}
              onClick={() =>
                action('extract', async () => {
                  if (
                    (rowsDirty || rows.length) &&
                    !window.confirm('重新提取将替换当前建议清单，已有素材和图片会保留。继续？')
                  )
                    return;
                  const result = await unwrap(
                    window.studio.authoring.generate({ videoId: w.video.id, stage: 'assets' }),
                  );
                  if (mounted.current) {
                    const next = suggestions(result.content);
                    seenStage.current = result.id;
                    setRows(next);
                    setBaseRows(JSON.stringify(next));
                    setShowList(true);
                  }
                  await refresh();
                })
              }
            >
              <Sparkles size={16} />
              从脚本提取
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setRows((current) => [
                  ...current,
                  { name: '', type: 'character', description: '', prompt: '' },
                ]);
                setShowList(true);
              }}
            >
              <Plus size={16} />
              添加条目
            </Button>
            {!!rows.length && (
              <Button onClick={() => setShowList(!showList)}>
                {showList ? '收起清单' : `查看清单 · ${rows.length}`}
              </Button>
            )}
          </div>
        </div>
        {showList && !draft && extractionFields}
      </section>
      <div className={`ea-layout${draft ? ' ea-layout-editing' : ''}`}>
        <section className="ea-library">
          <div className="ea-toolbar">
            <Input
              aria-label="搜索本集素材"
              placeholder="搜索名称、描述"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <NativeSelect
              aria-label="图片状态筛选"
              value={filter}
              onChange={(e) => setFilter(e.target.value as typeof filter)}
            >
              <option value="all">全部素材</option>
              <option value="missing">缺图片 / 未采用</option>
              <option value="ready">已就绪</option>
            </NativeSelect>
            <Button disabled={busy} onClick={() => setPicker(true)}>
              从共享库选择
            </Button>
          </div>
          {!visible.length && (
            <Empty
              title={cards.length ? '没有符合筛选的素材' : '本集还没有素材'}
              description="确认上方清单，或从共享库选择已有素材及其图片版本。"
            />
          )}
          {(Object.keys(TYPES) as AssetType[]).map((type) => {
            const group = visible.filter((a) => a.type === type),
              Icon = type === 'character' ? UserRound : type === 'scene' ? Mountain : Package;
            return (
              !!group.length && (
                <section className="ea-group" key={type}>
                  <h2>
                    {TYPES[type]} <span>{group.length}</span>
                  </h2>
                  <div className="ea-grid">
                    {group.map((a) => {
                      const image = adopted(a) ?? versionsFor(a).at(-1),
                        job = activeJob(a),
                        name = drafts[a.id]?.name ?? a.name;
                      return (
                        <article
                          className={`ea-card${selectedId === a.id ? ' is-selected' : ''}${image ? ' has-image' : ' is-empty'}`}
                          key={a.id}
                        >
                          <button
                            type="button"
                            className="ea-card-select"
                            disabled={busy}
                            onClick={() => select(a)}
                            aria-label={`编辑素材 ${name}`}
                            aria-pressed={selectedId === a.id}
                            title={drafts[a.id]?.description ?? a.description}
                          >
                            <div className="ea-card-image">
                              {image ? (
                                <MediaImage fileId={image.fileId} alt={name} />
                              ) : (
                                <div className="ea-card-empty">
                                  <Icon aria-hidden="true" />
                                  <span>等待生成参考图</span>
                                </div>
                              )}
                            </div>
                            <span className="ea-badge">
                              {job
                                ? (STATUS[job.status] ?? job.status)
                                : adopted(a)
                                  ? '已采用'
                                  : image
                                    ? '待采用图片'
                                    : '未生成'}
                            </span>
                            {selectedId === a.id && (
                              <span className="ea-card-check">
                                <Check size={13} />
                                已选择
                              </span>
                            )}
                            <div className="ea-card-text">
                              <strong>{name}</strong>
                              <span>
                                {a.videoId
                                  ? '本集素材'
                                  : isEpisodeAsset(a, w.video.id)
                                    ? '共享素材 · 本集使用'
                                    : '共享素材 · 待选择复用'}
                              </span>
                            </div>
                          </button>
                          {a.videoId && (
                            <button
                              type="button"
                              className="ea-card-delete"
                              disabled={busy || !!job}
                              aria-label={`删除资产 ${a.name}`}
                              onClick={() => removeAsset(a)}
                            >
                              <Trash2 size={14} />
                              <span>删除</span>
                            </button>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </section>
              )
            );
          })}
        </section>
        {draft && (
          <aside ref={editorRef} className="ea-editor" aria-label="素材编辑">
            <header className="ea-editor-heading">
              <div className="ea-editor-title">
                <h2>{draft.name || '编辑素材'}</h2>
                <Badge variant="secondary">{TYPES[draft.type as AssetType]}</Badge>
                <span className="muted">
                  {selected && contentOf(draft as Suggestion) !== contentOf(selected as Suggestion)
                    ? '未保存修改'
                    : '已保存'}
                </span>
              </div>
              <div className="ea-actions">
                <Button
                  disabled={busy}
                  loading={pending === 'asset-save'}
                  onClick={() =>
                    action('asset-save', async () => {
                      await saveAsset(draft);
                      await refresh();
                    })
                  }
                >
                  <Save size={16} />
                  {isEpisodeAsset(draft, w.video.id) ? '保存素材' : '保存为本集变体'}
                </Button>
                <WorkflowWarning workflowId={w.project.imageWorkflowId} />
                <Button
                  primary
                  disabled={busy || !!activeJob(draft)}
                  loading={pending === 'generate' || !!activeJob(draft)}
                  onClick={() =>
                    action('generate', async () => {
                      const saved = await saveAsset(draft);
                      const job = await unwrap(
                        window.studio.jobs.generateAsset({
                          assetId: saved.id,
                          videoId: w.video.id,
                        }),
                      );
                      if (mounted.current)
                        setTrackedJobs((current) => ({ ...current, [job.id]: job }));
                      await refresh();
                    })
                  }
                >
                  <Sparkles size={16} />
                  {pending === 'generate'
                    ? '提交中…'
                    : draft && activeJob(draft)
                      ? (STATUS[activeJob(draft)!.status] ?? '生成中')
                      : '生成图片'}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <UiButton variant="outline" size="sm" disabled={busy} aria-label="更多素材操作">
                      <MoreHorizontal />
                      更多
                    </UiButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuGroup>
                      {draft.videoId && (
                        <DropdownMenuItem
                          disabled={busy}
                          onSelect={() =>
                            action('share', async () => {
                              const saved = await saveAsset(draft);
                              await unwrap(
                                window.studio.assets.share({
                                  assetId: saved.id,
                                  expectedRevision: saved.revision,
                                }),
                              );
                              await refresh();
                              if (mounted.current)
                                setNotice('已升级为共享素材，版本和本集引用已保留。');
                            })
                          }
                        >
                          升级为共享素材
                        </DropdownMenuItem>
                      )}
                      {draft.videoId && (
                        <DropdownMenuItem
                          variant="destructive"
                          disabled={busy || !!activeJob(draft)}
                          onSelect={() => void removeAsset(selected!)}
                        >
                          <Trash2 />
                          删除资产
                        </DropdownMenuItem>
                      )}
                      {!draft.videoId && isEpisodeAsset(draft, w.video.id) && (
                        <DropdownMenuItem disabled>已升级，可在共享库管理</DropdownMenuItem>
                      )}
                      {!isEpisodeAsset(draft, w.video.id) && (
                        <DropdownMenuItem disabled>共享素材将保存为本集副本</DropdownMenuItem>
                      )}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  small
                  disabled={busy}
                  aria-label="收起素材编辑"
                  onClick={() => setSelectedId('')}
                >
                  <X size={16} />
                </Button>
              </div>
            </header>
            {!draft.videoId && isEpisodeAsset(draft, w.video.id) && (
              <p className="inline-notice">
                已升级为共享素材。修改设定会同步到共享库，已引用的图片版本保持不变。
              </p>
            )}
            {!isEpisodeAsset(draft, w.video.id) && (
              <p className="inline-notice">
                这是共享素材。保存、导入或生成会创建本集副本，采用只影响本集。
              </p>
            )}
            {selectedJob && (
              <div
                role="status"
                aria-live="polite"
                className={
                  selectedJob.status === 'failed' || selectedJob.status === 'interrupted'
                    ? 'inline-error'
                    : 'inline-notice'
                }
              >
                图片任务：{STATUS[selectedJob.status] ?? selectedJob.status}
                {selectedJob.error
                  ? ` · ${selectedJob.error}`
                  : selectedJob.status === 'succeeded'
                    ? ' · 新版本已生成，可预览后采用。'
                    : ''}
              </div>
            )}
            <Tabs defaultValue="image" className="ea-editor-tabs">
              <TabsList className="ea-editor-tablist" aria-label="素材编辑分区">
                <TabsTrigger value="image">参考图片</TabsTrigger>
                <TabsTrigger value="details">素材设定</TabsTrigger>
              </TabsList>
              <div className="ea-editor-body">
                <TabsContent
                  forceMount
                  value="image"
                  className="ea-image-workspace"
                  aria-label="图片预览与版本"
                >
                  <div className="ea-section-title">
                    <h3>参考图片</h3>
                    <Button
                      small
                      disabled={busy}
                      loading={pending === 'import'}
                      onClick={() =>
                        action('import', async () => {
                          const saved = await saveAsset(draft);
                          const v = await unwrap(
                            window.studio.assets.import({ assetId: saved.id }),
                          );
                          await refresh();
                          if (v && mounted.current) setPreviewId(v.id);
                        })
                      }
                    >
                      <Upload size={16} />
                      导入图片
                    </Button>
                  </div>
                  <button
                    type="button"
                    className="ea-preview"
                    disabled={!preview}
                    aria-label="放大预览参考图"
                    onClick={() => setZoom(preview)}
                  >
                    <MediaImage fileId={preview?.fileId} alt={draft.name} />
                    {preview ? (
                      <span className="ea-preview-zoom">
                        <ZoomIn size={15} />
                        放大预览
                      </span>
                    ) : (
                      <span>生成或导入第一张参考图</span>
                    )}
                  </button>
                  <div className="ea-image-adopt">
                    <div>
                      <strong>
                        {preview ? `当前预览 v${versions.indexOf(preview) + 1}` : '暂无图片'}
                      </strong>
                      <span className="muted">
                        {preview && draft.adoptedVersionId === preview.id
                          ? '已用于本集分镜'
                          : '预览满意后采用到本集'}
                      </span>
                    </div>
                    {preview && (
                      <Button
                        primary
                        small
                        disabled={
                          busy ||
                          (isEpisodeAsset(draft, w.video.id) &&
                            draft.adoptedVersionId === preview.id)
                        }
                        loading={pending === 'adopt'}
                        onClick={() =>
                          action('adopt', async () => {
                            if (!isEpisodeAsset(draft, w.video.id)) {
                              await reuse(draft, preview);
                              return;
                            }
                            const saved = await saveAsset(draft);
                            await unwrap(
                              window.studio.assets.save({ ...saved, adoptedVersionId: preview.id }),
                            );
                            await refresh();
                          })
                        }
                      >
                        <Check size={16} />
                        {isEpisodeAsset(draft, w.video.id) ? '采用此版本' : '采用此版本到本集'}
                      </Button>
                    )}
                  </div>
                  <div className="ea-versions" aria-label="图片版本">
                    {versions.map((v, i) => (
                      <button
                        key={v.id}
                        type="button"
                        className={preview?.id === v.id ? 'is-selected' : ''}
                        onClick={() => setPreviewId(v.id)}
                        aria-label={`预览版本 ${i + 1}${draft.adoptedVersionId === v.id ? '，已采用' : ''}`}
                        aria-pressed={preview?.id === v.id}
                      >
                        <MediaImage fileId={v.fileId} alt={`版本 ${i + 1}`} />
                        <span>
                          v{i + 1}
                          {draft.adoptedVersionId === v.id ? ' · 已采用' : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                  <p className="muted">每次生成保留新版本，已采用的图片不会自动替换。</p>
                  {w.jobs.filter((j) => j.assetId === draft.id).at(-1) && (
                    <ImagePromptPreview
                      label="上次提交提示词"
                      title="上次提交提示词"
                      prompt={w.jobs.filter((j) => j.assetId === draft.id).at(-1)!.snapshot.prompt}
                    />
                  )}
                </TabsContent>
                <TabsContent
                  forceMount
                  value="details"
                  className="ea-text-workspace"
                  aria-label="素材设定与提示词"
                >
                  <h3>素材设定</h3>
                  <fieldset disabled={busy} className="ea-fields">
                    <div className="ea-name-type">
                      <Field label="名称">
                        <Input
                          value={draft.name}
                          onChange={(e) => edit({ name: e.target.value })}
                        />
                      </Field>
                      <Field label="类型">
                        <NativeSelect
                          value={draft.type}
                          onChange={(e) => edit({ type: e.target.value as AssetType })}
                        >
                          {Object.entries(TYPES).map(([key, label]) => (
                            <option key={key} value={key}>
                              {label}
                            </option>
                          ))}
                        </NativeSelect>
                      </Field>
                    </div>
                    <Field label="外观描述与本集用途">
                      <Textarea
                        rows={5}
                        value={draft.description}
                        onChange={(e) => edit({ description: e.target.value })}
                      />
                    </Field>
                    <div className="ea-prompt-section">
                      <div className="ea-section-title">
                        <label htmlFor="episode-image-prompt">图片提示词</label>
                        <div className="ea-actions">
                          <ImagePromptPreview
                            disabled={busy || !draft.prompt.trim()}
                            prompt={assembleAssetImagePrompt({
                              type: draft.type,
                              prompt: draft.prompt,
                              project: w.project,
                              video: w.video,
                            })}
                          />
                          <Button
                            small
                            disabled={busy}
                            loading={pending === 'prompt'}
                            onClick={() =>
                              action('prompt', async () => {
                                const saved = await saveAsset(draft);
                                await unwrap(
                                  window.studio.authoring.generateAssetPrompt({
                                    videoId: w.video.id,
                                    assetId: saved.id,
                                  }),
                                );
                                await refresh();
                              })
                            }
                          >
                            <Sparkles size={16} />
                            AI 编写提示词
                          </Button>
                        </div>
                      </div>
                      <Textarea
                        id="episode-image-prompt"
                        rows={9}
                        value={draft.prompt}
                        onChange={(e) => edit({ prompt: e.target.value })}
                      />
                    </div>
                  </fieldset>
                </TabsContent>
              </div>
            </Tabs>
            {w.jobs.filter((j) => j.assetId === draft.id).at(-1)?.error && (
              <p className="inline-error" role="alert">
                {w.jobs.filter((j) => j.assetId === draft.id).at(-1)?.error}
              </p>
            )}
          </aside>
        )}
      </div>
      {showList && draft && (
        <Modal
          title="本集素材清单"
          wide
          onClose={() => {
            if (!busy) setShowList(false);
          }}
        >
          {extractionFields}
        </Modal>
      )}
      {zoom && (
        <Modal title="参考图预览" wide onClose={() => setZoom(undefined)}>
          <MediaImage fileId={zoom.fileId} className="ea-full-image" alt="参考图原图" />
        </Modal>
      )}
      {confirmation && (
        <AssetConflictDialog
          rows={confirmation.rows}
          assets={confirmation.assets}
          versions={confirmation.versions}
          videoId={w.video.id}
          busy={busy}
          error={error}
          onClose={() => {
            setConfirmation(undefined);
            setError('');
          }}
          onConfirm={(choices) =>
            action('confirm', () => finishConfirmation(confirmation.stageId, choices))
          }
        />
      )}
      {picker && (
        <Modal
          title="从共享库选择"
          wide
          onClose={() => {
            if (!busy) setPicker(false);
          }}
        >
          <p className="muted">明确选择素材及版本，创建独立的本集副本。同名素材不会自动关联。</p>
          <Input
            aria-label="搜索共享素材"
            placeholder="搜索共享素材"
            value={pickerSearch}
            onChange={(e) => setPickerSearch(e.target.value)}
          />
          <div className="ea-shared-list">
            {shared
              .filter(
                (a) =>
                  !isEpisodeAsset(a, w.video.id) &&
                  a.name.toLowerCase().includes(pickerSearch.toLowerCase()),
              )
              .map((a) => (
                <article key={a.id}>
                  <h3>
                    {a.name} · {TYPES[a.type as AssetType]}
                  </h3>
                  <p>{a.description}</p>
                  <div className="ea-shared-versions">
                    {versionsFor(a).map((v, i) => (
                      <div key={v.id}>
                        <MediaImage fileId={v.fileId} alt={`${a.name} v${i + 1}`} />
                        <Button
                          small
                          disabled={busy}
                          loading={pending === `reuse-${v.id}`}
                          onClick={() => action(`reuse-${v.id}`, () => reuse(a, v))}
                        >
                          采用 v{i + 1}
                        </Button>
                      </div>
                    ))}
                  </div>
                  <Button
                    small
                    disabled={busy}
                    loading={pending === `variant-${a.id}`}
                    onClick={() => action(`variant-${a.id}`, () => reuse(a))}
                  >
                    仅复制设定为本集变体
                  </Button>
                </article>
              ))}
            {!shared.length && <p className="muted">共享库还没有角色、场景或道具。</p>}
          </div>
        </Modal>
      )}
      {settingsOpen &&
        (settings ? (
          <VideoSettingsDialog
            video={w.video}
            project={w.project}
            settings={settings}
            onDirtyChange={setSettingsDirty}
            onSaved={refresh}
            onClose={() => {
              setSettingsOpen(false);
              setSettingsDirty(false);
            }}
            onSaveAs={() => {
              setSettingsOpen(false);
              setPreset(true);
            }}
            templateActions={[
              {
                label: '素材提取模板',
                onClick: () => {
                  setSettingsOpen(false);
                  setTemplate('assets');
                },
              },
              {
                label: '素材图片提示词模板',
                onClick: () => {
                  setSettingsOpen(false);
                  setTemplate('assetImage');
                },
              },
            ]}
          />
        ) : (
          <Modal title="素材模板设置" onClose={() => setSettingsOpen(false)}>
            <div className="ea-actions">
              <Button
                onClick={() => {
                  setSettingsOpen(false);
                  setTemplate('assets');
                }}
              >
                素材提取模板
              </Button>
              <Button
                onClick={() => {
                  setSettingsOpen(false);
                  setTemplate('assetImage');
                }}
              >
                素材图片提示词模板
              </Button>
              <Button
                onClick={() => {
                  setSettingsOpen(false);
                  setPreset(true);
                }}
              >
                另存模板
              </Button>
            </div>
          </Modal>
        ))}
      {template && (
        <VideoTemplateDialog
          videoId={w.video.id}
          operation={template}
          onDirtyChange={setTemplateDirty}
          onClose={() => {
            setTemplate(undefined);
            setTemplateDirty(false);
          }}
        />
      )}
      {preset && <SavePresetDialog videoId={w.video.id} onClose={() => setPreset(false)} />}
    </div>
  );
}
