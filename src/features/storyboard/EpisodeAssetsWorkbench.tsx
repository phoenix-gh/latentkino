import { uiText } from '../../renderer/i18n/text';
import { readEditingPreference, writeEditingPreference } from '../../renderer/editing-session';
import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import {
  assetSummary,
  assetSummaryFields,
  changeAssetType,
  isDesignAsset,
} from '../../shared/asset-content';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { toast } from 'sonner';
import { NoticeToast } from '../../renderer/NoticeToast';
import { isEpisodeAsset } from '../../shared/asset-scope';
import { ImageCreationEditor } from '../assets/ImageCreationEditor';
import { AssetGenerationHistory } from '../assets/AssetGenerationHistory';
import type { AssetEditorState } from '../assets/asset-editor-state';
import { AssetConflictDialog } from './AssetConflictDialog';
import {
  extractedAssetKey,
  extractionCandidates,
  isSharedPick,
  type AssetResolution,
  type SharedAssetPick,
} from '../../shared/asset-extraction';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Plus,
  Save,
  Settings2,
  Sparkles,
  Trash2,
  UserRound,
  Mountain,
  Package,
  Search,
} from 'lucide-react';
import type { Asset, AssetVersion, Job, Settings, Stage, Workspace } from '../../shared/domain';
import {
  Button,
  Empty,
  Field,
  MediaImage,
  Modal,
  mediaUrl,
  STATUS,
  unwrap,
  type ViewProps,
} from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { NativeSelect } from '../../components/ui/native-select';
import { VideoSettingsDialog } from '../settings/VideoSettingsDialog';
import './episode-assets.css';
import './episode-assets-polish.css';
import { ImageViewer } from '../../renderer/ImageViewer';

type ScopedAsset = Asset & {
  videoId?: string;
  sourceAssetVersionId?: string;
  adoptedVersionId?: string;
};
type AssetType = 'character' | 'scene' | 'prop';
type Suggestion = {
  name: string;
  type: AssetType;
  brief?: string;
  description?: string;
  prompt: string;
  design?: Asset['design'];
  templateSelections?: Asset['templateSelections'];
};
/** 清单条目：新写设定的素材，或选用共享库中已有的素材。 */
type ListRow = Suggestion | SharedAssetPick;
type Props = Pick<ViewProps, 'refresh'> &
  Partial<Pick<ViewProps, 'busy' | 'run'>> & {
    workspace: Workspace;
    settings?: Settings;
    onStage: (stage: Stage) => void;
    onDirtyChange: (dirty: boolean) => void;
    setGuard: (fn: ((next: () => void) => void) | null) => void;
  };
const TYPES: Record<AssetType, string> = { character: '角色', scene: '场景', prop: '道具' };
function suggestions(content: unknown): ListRow[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter(
      (a): a is ListRow =>
        !!a && typeof a === 'object' && typeof a.name === 'string' && a.type in TYPES,
    )
    .map((a) =>
      isSharedPick(a)
        ? { sharedAssetId: a.sharedAssetId, name: a.name, type: a.type }
        : {
            name: a.name,
            type: a.type,
            ...assetSummaryFields(a.type, assetSummary(a)),
            prompt: typeof a.prompt === 'string' ? a.prompt : '',
          },
    );
}

// 切换视频时重建会话，避免清单及迟到的请求响应串到其他视频。
export function EpisodeAssetsWorkbench(props: Props) {
  return <EpisodeAssetsSession key={props.workspace.video.id} {...props} />;
}
function EpisodeAssetsSession({
  workspace,
  settings,
  refresh,
  onStage,
  onDirtyChange,
  setGuard,
  busy: externalBusy = false,
}: Props) {
  // 自由创作没有脚本，不显示从脚本提取和返回脚本的入口，其余素材操作相同。
  const freeCreation = workspace.video.productionMode === 'free';
  const latest = workspace.stages.filter((s) => s.stage === 'assets').at(-1);
  const [rows, setRows] = useState(() => suggestions(latest?.content));
  const [baseRows, setBaseRows] = useState(() => JSON.stringify(suggestions(latest?.content)));
  const [selectedId, setSelectedId] = useState(() =>
    readEditingPreference(`episode-selected-asset:${workspace.video.id}`),
  );
  const [zoom, setZoom] = useState<AssetVersion>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorPending, setEditorPending] = useState(false);
  const editorState = useRef<AssetEditorState>({ dirty: false, pending: false });
  const [filter, setFilter] = useState<'all' | 'missing' | 'ready'>('all');
  const [search, setSearch] = useState('');
  const [picker, setPicker] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showList, setShowList] = useState(() => {
    const savedAssetExists = workspace.assets.some(
      (asset) =>
        asset.id === selectedId &&
        !asset.deletedAt &&
        isDesignAsset(asset) &&
        (!asset.videoId || asset.videoId === workspace.video.id),
    );
    return !savedAssetExists && latest?.status !== 'confirmed';
  });
  const [confirmation, setConfirmation] = useState<{
    stageId: string;
    rows: ListRow[];
    assets: Asset[];
    versions: AssetVersion[];
  }>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const reportEditorState = useCallback((state: AssetEditorState) => {
    editorState.current = state;
    setEditorDirty(state.dirty);
    setEditorPending(state.pending);
  }, []);
  const mounted = useRef(true);
  const lock = useRef(false);
  const seenStage = useRef(latest?.id);
  const assets = (workspace.assets as ScopedAsset[]).filter(
    (a) =>
      !a.deletedAt &&
      a.projectId === workspace.project.id &&
      isDesignAsset(a) &&
      (!a.videoId || a.videoId === workspace.video.id),
  );
  const shared = assets.filter((asset) => !asset.videoId);
  const episode = assets.filter((asset) => isEpisodeAsset(asset, workspace.video.id));
  const rowsDirty = JSON.stringify(rows) !== baseRows;
  const dirty = rowsDirty || settingsDirty || editorDirty;
  const busy = externalBusy || !!pending || editorPending;
  const selected = assets.find((asset) => asset.id === selectedId);
  useEffect(() => {
    writeEditingPreference(`episode-selected-asset:${workspace.video.id}`, selected?.id ?? '');
  }, [selected?.id, workspace.video.id]);
  const versionsFor = (a: ScopedAsset) =>
    workspace.assetVersions.filter((v) => v.assetId === a.id || v.id === a.sourceAssetVersionId);
  const adopted = (a: ScopedAsset) =>
    workspace.assetVersions.find(
      (v) => v.id === a.adoptedVersionId && (v.assetId === a.id || v.id === a.sourceAssetVersionId),
    );
  const [trackedJobs, setTrackedJobs] = useState<Record<string, Job>>({});
  const jobsById = new Map(workspace.jobs.map((j) => [j.id, j]));
  for (const job of Object.values(trackedJobs)) {
    const current = jobsById.get(job.id);
    if (!current || current.revision < job.revision) jobsById.set(job.id, job);
  }
  const assetJobs = [...jobsById.values()];
  const activeJob = (a: ScopedAsset) =>
    assetJobs.find((job) => job.assetId === a.id && isJobFollowUpActive(job));
  const activeIds = assetJobs
    .filter((job) => job.assetId && isJobFollowUpActive(job))
    .map((j) => j.id)
    .sort()
    .join(',');
  const observedActiveJobs = useRef(new Map<string, boolean>());
  useEffect(() => {
    // 只报告本次页面中观察到的任务结束，避免打开素材时反复弹出历史结果。
    for (const job of assetJobs) {
      const wasActive = observedActiveJobs.current.get(job.id);
      const active = isJobFollowUpActive(job);
      observedActiveJobs.current.set(job.id, active);
      if (!wasActive || active || job.followUpStoppedAt) continue;
      const assetName = assets.find((asset) => asset.id === job.assetId)?.name ?? uiText('素材');
      if (job.status === 'succeeded') {
        toast.success(uiText('{0}：图片已生成，可预览后采用。', assetName), { duration: 3500 });
      } else if (job.status === 'failed' || job.status === 'interrupted') {
        toast.error(`${assetName}：${STATUS[job.status]}${job.error ? ` · ${job.error}` : ''}`, {
          duration: 6500,
        });
      }
    }
  }, [assetJobs, assets]);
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
      if (jobs.some((job) => !isJobFollowUpActive(job))) void refreshRef.current().catch(() => {});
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
        !isEpisodeAsset(a, workspace.video.id) &&
        relevant.has(`${a.type}:${a.name}`) &&
        !episode.some((e) => extractedAssetKey(e) === extractedAssetKey(a)) &&
        !episode.some(
          (e) =>
            e.sourceAssetVersionId &&
            workspace.assetVersions.some(
              (v) => v.id === e.sourceAssetVersionId && v.assetId === a.id,
            ),
        ),
    ),
  ];
  const visible = cards.filter(
    (a) =>
      (filter === 'all' || (filter === 'ready') === !!adopted(a)) &&
      `${a.name} ${assetSummary(a)}`.toLowerCase().includes(search.toLowerCase()),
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
    setGuard(async (next) => {
      if (lock.current) {
        setNotice(uiText('操作进行中，请稍候再离开。'));
        return;
      }
      if (!(await prepareEditorAction())) return;
      if (!rowsDirty && !settingsDirty) next();
      else if (await confirmAction(uiText('素材有未保存修改，放弃修改并离开？'))) next();
    });
    const unregisterUnsavedChanges = registerUnsavedChanges(() => dirty || lock.current);
    return () => {
      onDirtyChange(false);
      setGuard(null);
      unregisterUnsavedChanges();
    };
  }, [dirty, rowsDirty, settingsDirty, onDirtyChange, setGuard]);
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
  async function prepareEditorAction() {
    if (editorState.current.pending) return false;
    try {
      const saved = await editorState.current.flush?.();
      if (saved?.dirty && !(await confirmAction(uiText('模板有未保存修改，放弃修改？'))))
        return false;
      return true;
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
      return false;
    }
  }
  function removeAsset(a: ScopedAsset) {
    return action('delete', async () => {
      if (
        !(await confirmAction(
          uiText(
            '删除本集资产「{0}」？将移除资产并放弃其未保存修改，已有分镜、视频和历史图片引用会保留。',
            a.name,
          ),
        ))
      )
        return;
      await unwrap(window.studio.assets.remove({ assetId: a.id, revision: a.revision }));
      if (selectedId === a.id) {
        setSelectedId('');
      }
      await refresh();
      setNotice(uiText('资产已删除，已有作品引用保留。'));
    });
  }
  async function select(asset: ScopedAsset) {
    if (busy || !(await prepareEditorAction())) return;
    if (!isEpisodeAsset(asset, workspace.video.id)) {
      await action('reuse', () => reuse(asset, adopted(asset) ?? versionsFor(asset).at(-1)));
      return;
    }
    setSelectedId(asset.id);
    setShowList(false);
  }
  async function saveRows() {
    if (rows.some((a) => !a.name.trim())) throw Error(uiText('请补全清单中的素材名称。'));
    const saved = await unwrap(
      window.studio.authoring.save({
        videoId: workspace.video.id,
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
    if (!(await prepareEditorAction())) return;
    if (rowsDirty) await saveRows();
    await refresh();
  }
  async function finishConfirmation(stageId: string, assetResolutions: AssetResolution[] = []) {
    await unwrap(
      window.studio.authoring.confirm({
        videoId: workspace.video.id,
        stage: 'assets',
        assetsStageId: stageId,
        assetResolutions,
      }),
    );
    await refresh();
    if (mounted.current) {
      setConfirmation(undefined);
      setShowList(false);
      setNotice(
        assetResolutions.some((c) => c.action === 'new_version')
          ? uiText('清单已确认，新图片正在生成；旧图片和采用状态已保留。')
          : uiText('素材清单已确认，已按选择处理同名资产。'),
      );
    }
  }
  async function prepareConfirmation() {
    const keys = rows.map(extractedAssetKey);
    if (new Set(keys).size !== keys.length)
      throw Error(uiText('清单中存在同类型同名条目，请合并或移除重复条目后确认。'));
    await saveAll();
    await saveRows();
    const fresh = await unwrap(window.studio.videos.get({ videoId: workspace.video.id })),
      stage = fresh.stages.filter((s) => s.stage === 'assets').at(-1)!;
    const proposed = suggestions(stage.content);
    if (
      proposed.some(
        (row) =>
          !isSharedPick(row) && extractionCandidates(row, fresh.assets, workspace.video.id).length,
      )
    ) {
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
      projectId: workspace.project.id,
      videoId: workspace.video.id,
      type: a.type,
      name: a.name,
      ...assetSummaryFields(a.type, assetSummary(a)),
      prompt: a.prompt,
      design: a.design,
      templateSelections: a.templateSelections,
      promptDesignRevision: a.promptDesignRevision,
      copyFromAssetId: a.id,
      sourceAssetVersionId: v?.id,
      adoptedVersionId: v?.id,
    };
    const saved = await unwrap(window.studio.assets.create(input));
    await refresh();
    if (mounted.current) {
      setPicker(false);
      setSelectedId(saved.id);
      setShowList(false);
      setNotice(uiText('已创建本集素材副本；共享素材保持原样。'));
    }
  }
  const navigate = async (stage: Stage) => {
    if (busy || !(await prepareEditorAction())) return;
    if (
      !(rowsDirty || settingsDirty) ||
      (await confirmAction(uiText('素材有未保存修改，放弃修改并离开？')))
    )
      onStage(stage);
  };
  // 选用条目的缩略图取所选素材当前采用的图片，没有采用时取最新一张。
  function sharedPickImage(row: SharedAssetPick) {
    const shared = assets.find((asset) => asset.id === row.sharedAssetId);
    return shared ? (adopted(shared) ?? versionsFor(shared).at(-1)) : undefined;
  }
  const extractionFields = (
    <>
      <div className="ea-suggestions">
        {rows.map((row, index) =>
          isSharedPick(row) ? (
            <SharedPickRow
              key={index}
              index={index}
              row={row}
              shared={assets.find((asset) => asset.id === row.sharedAssetId)}
              videoId={workspace.video.id}
              image={sharedPickImage(row)}
              linked={episode.some((asset) => extractedAssetKey(asset) === extractedAssetKey(row))}
              busy={busy}
              onRemove={() => setRows((current) => current.filter((_, i) => i !== index))}
            />
          ) : (
            <article className="ea-suggestion" key={index}>
              <div className="ea-suggestion-title">
                <NativeSelect
                  aria-label={uiText('条目 {0} 类型', index + 1)}
                  disabled={busy}
                  value={row.type}
                  onChange={(e) =>
                    setRows((current) =>
                      current.map((r, i) =>
                        i === index && !isSharedPick(r)
                          ? changeAssetType(r, e.target.value as AssetType)
                          : r,
                      ),
                    )
                  }
                >
                  {Object.entries(TYPES).map(([key, label]) => (
                    <option key={key} value={key}>
                      {uiText(label)}
                    </option>
                  ))}
                </NativeSelect>
                <Input
                  aria-label={uiText('条目 {0} 名称', index + 1)}
                  placeholder={uiText('素材名称')}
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
                  aria-label={uiText('移除条目 {0}', index + 1)}
                  onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
                >
                  <Trash2 size={15} />
                </Button>
              </div>
              <Field label={uiText('外观与用途')}>
                <Textarea
                  rows={3}
                  disabled={busy}
                  value={assetSummary(row)}
                  onChange={(e) =>
                    setRows((current) =>
                      current.map((r, i) =>
                        i === index && !isSharedPick(r)
                          ? { ...r, ...assetSummaryFields(r.type, e.target.value) }
                          : r,
                      ),
                    )
                  }
                />
              </Field>
            </article>
          ),
        )}
      </div>
      <div className="ea-confirm">
        <span className="muted">
          {uiText('共享素材确认后关联，本集已有的原样沿用，新素材创建为本集素材。')}
        </span>
        <Button
          primary
          disabled={busy || !rows.length}
          loading={pending === 'confirm'}
          onClick={() => action('confirm', prepareConfirmation)}
        >
          <Check size={16} />
          {uiText('确认素材清单')}
        </Button>
      </div>
    </>
  );
  return (
    <div className={`episode-assets-workbench${selected ? ' ea-focused' : ''}`}>
      <header className="ea-heading">
        <div>
          <p className="ea-eyebrow">
            {freeCreation
              ? uiText('素材准备 / 视频创作')
              : uiText('故事脚本 / 素材准备 / 视频创作')}
          </p>
          <h1>{uiText('素材准备')}</h1>
          <p className="muted">
            {uiText('为本集准备角色、场景和道具。图片可随时补充，不影响开始分镜。')}
          </p>
        </div>
        <div className="ea-actions">
          {!freeCreation && (
            <Button disabled={busy} onClick={() => navigate('script')}>
              <ArrowLeft size={16} />
              {uiText('故事脚本')}
            </Button>
          )}
          <Button disabled={busy || !settings} onClick={() => setSettingsOpen(true)}>
            <Settings2 size={16} />
            {uiText('视频设置')}
          </Button>
          <Button
            disabled={busy || (!editorDirty && !rowsDirty)}
            loading={pending === 'save'}
            onClick={() => action('save', saveAll)}
          >
            <Save size={16} />
            {uiText('保存修改')}
            {dirty ? ' *' : ''}
          </Button>
          <Button primary disabled={busy} onClick={() => navigate('storyboard')}>
            {uiText('前往分镜')}
            <ArrowRight size={16} />
          </Button>
        </div>
      </header>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <NoticeToast message={notice} />
      <section className="ea-extraction">
        <div className="ea-section-title">
          <div className="ea-toolbar">
            <label className="ea-search">
              <Search size={17} aria-hidden="true" />
              <Input
                aria-label={uiText('搜索本集素材')}
                placeholder={uiText('搜索名称或描述')}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <NativeSelect
              aria-label={uiText('图片状态筛选')}
              value={filter}
              onChange={(event) => setFilter(event.target.value as typeof filter)}
            >
              <option value="all">{uiText('全部素材')}</option>
              <option value="missing">{uiText('缺图片 / 未采用')}</option>
              <option value="ready">{uiText('已就绪')}</option>
            </NativeSelect>
            <Button disabled={busy} onClick={() => setPicker(true)}>
              {uiText('从共享库选择')}
            </Button>
          </div>
          <div className="ea-actions">
            {!freeCreation && (
              <Button
                disabled={busy}
                loading={pending === 'extract'}
                onClick={() =>
                  action('extract', async () => {
                    if (
                      (rowsDirty || rows.length) &&
                      !(await confirmAction(
                        uiText('重新提取将替换当前建议清单，已有素材和图片会保留。继续？'),
                      ))
                    )
                      return;
                    const result = await unwrap(
                      window.studio.authoring.generate({
                        videoId: workspace.video.id,
                        stage: 'assets',
                      }),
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
                {uiText('从脚本提取')}
              </Button>
            )}
            <Button
              disabled={busy}
              onClick={() => {
                setRows((current) => [
                  ...current,
                  { name: '', type: 'character', brief: '', prompt: '' },
                ]);
                setShowList(true);
              }}
            >
              <Plus size={16} />
              {uiText('添加条目')}
            </Button>
            {!!rows.length && (
              <Button onClick={() => setShowList(!showList)}>
                {showList ? uiText('收起清单') : uiText('查看清单 · {0}', rows.length)}
              </Button>
            )}
          </div>
        </div>
        {showList && !selected && extractionFields}
      </section>
      <div className={`ea-layout${selected ? ' ea-layout-editing' : ''}`}>
        <section className="ea-library">
          {!visible.length && (
            <Empty
              title={cards.length ? uiText('没有符合筛选的素材') : uiText('本集还没有素材')}
              description={uiText('确认上方清单，或从共享库选择已有素材及其图片版本。')}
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
                        name = a.name;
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
                            aria-label={uiText('编辑素材 {0}', name)}
                            aria-pressed={selectedId === a.id}
                            title={assetSummary(a)}
                          >
                            <div className="ea-card-image">
                              {image ? (
                                <MediaImage fileId={image.fileId} alt={name} />
                              ) : (
                                <div className="ea-card-empty">
                                  <Icon aria-hidden="true" />
                                  <span>{uiText('等待生成参考图')}</span>
                                </div>
                              )}
                            </div>
                            <span className="ea-badge">
                              {job
                                ? (uiText(STATUS[job.status]) ?? job.status)
                                : adopted(a)
                                  ? uiText('已采用')
                                  : image
                                    ? uiText('待采用图片')
                                    : uiText('未生成')}
                            </span>
                            {selectedId === a.id && (
                              <span className="ea-card-check">
                                <Check size={13} />
                                {uiText('已选择')}
                              </span>
                            )}
                            <div className="ea-card-text">
                              <strong>{name}</strong>
                              <span className="ea-card-type">{TYPES[type]}</span>
                              <span className="sr-only">
                                {a.videoId
                                  ? uiText('本集素材')
                                  : isEpisodeAsset(a, workspace.video.id)
                                    ? uiText('共享素材 · 本集使用')
                                    : uiText('共享素材 · 待选择复用')}
                              </span>
                            </div>
                          </button>
                          {a.videoId && (
                            <button
                              type="button"
                              className="ea-card-delete"
                              disabled={busy || !!job}
                              aria-label={uiText('删除资产 {0}', a.name)}
                              onClick={() => removeAsset(a)}
                            >
                              <Trash2 size={14} />
                              <span className="sr-only">{uiText('删除')}</span>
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
        {selected && (
          <ImageCreationEditor
            key={selected.id}
            project={workspace.project}
            asset={selected}
            busy={busy}
            refresh={refresh}
            run={(operation) =>
              action('editor', async () => {
                await operation();
              })
            }
            onClose={() => {
              setSelectedId('');
              setHistoryOpen(false);
            }}
            editing={{
              videoId: workspace.video.id,
              versions: workspace.assetVersions,
              jobs: assetJobs,
              onRefresh: refresh,
              onStateChange: reportEditorState,
              onJob: (job) => setTrackedJobs((current) => ({ ...current, [job.id]: job })),
              onHistory: () => setHistoryOpen(true),
              headerActions: selected.videoId ? (
                <Button
                  small
                  disabled={busy || !!activeJob(selected)}
                  onClick={() =>
                    action('share', async () => {
                      if (!(await prepareEditorAction())) return;
                      await unwrap(
                        window.studio.assets.share({
                          assetId: selected.id,
                          expectedRevision: selected.revision,
                        }),
                      );
                      await refresh();
                      setNotice(uiText('已升级为共享素材，版本和本集引用已保留。'));
                    })
                  }
                >
                  {uiText('升级为共享素材')}
                </Button>
              ) : undefined,
            }}
          />
        )}
      </div>
      {historyOpen && selected && (
        <AssetGenerationHistory
          asset={selected}
          versions={versionsFor(selected)}
          jobs={assetJobs}
          onClose={() => setHistoryOpen(false)}
          onPreview={setZoom}
          onRefresh={refresh}
        />
      )}
      {showList && selected && (
        <Modal
          title={uiText('本集素材清单')}
          wide
          onClose={() => {
            if (!busy) setShowList(false);
          }}
        >
          {extractionFields}
        </Modal>
      )}
      {zoom && (
        <Modal title={uiText('参考图预览')} wide onClose={() => setZoom(undefined)}>
          <ImageViewer src={mediaUrl(zoom.fileId)} alt={uiText('参考图原图')} />
        </Modal>
      )}
      {confirmation && (
        <AssetConflictDialog
          rows={confirmation.rows}
          assets={confirmation.assets}
          versions={confirmation.versions}
          videoId={workspace.video.id}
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
          title={uiText('从共享库选择')}
          wide
          onClose={() => {
            if (!busy) setPicker(false);
          }}
        >
          <p className="muted">
            {uiText('明确选择素材及版本，创建独立的本集副本。同名素材不会自动关联。')}
          </p>
          <Input
            aria-label={uiText('搜索共享素材')}
            placeholder={uiText('搜索共享素材')}
            value={pickerSearch}
            onChange={(e) => setPickerSearch(e.target.value)}
          />
          <div className="ea-shared-list">
            {shared
              .filter(
                (a) =>
                  !isEpisodeAsset(a, workspace.video.id) &&
                  a.name.toLowerCase().includes(pickerSearch.toLowerCase()),
              )
              .map((a) => (
                <article key={a.id}>
                  <h3>
                    {a.name} · {TYPES[a.type as AssetType]}
                  </h3>
                  <p>{assetSummary(a)}</p>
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
                          {uiText('采用 v{0}', i + 1)}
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
                    {uiText('仅复制设定为本集变体')}
                  </Button>
                </article>
              ))}
            {!shared.length && <p className="muted">{uiText('共享库还没有角色、场景或道具。')}</p>}
          </div>
        </Modal>
      )}
      {settingsOpen && settings && (
        <VideoSettingsDialog
          video={workspace.video}
          project={workspace.project}
          settings={settings}
          onDirtyChange={setSettingsDirty}
          onSaved={refresh}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsDirty(false);
          }}
        />
      )}
    </div>
  );
}

/**
 * 清单中选用的已有素材：只显示名称和图片，内容到本集素材里编辑。
 * 共享素材确认后关联到本集；本集已有素材原样沿用，重新提取时不会被改名重写。
 */
function SharedPickRow({
  index,
  row,
  shared,
  videoId,
  image,
  linked,
  busy,
  onRemove,
}: {
  index: number;
  row: SharedAssetPick;
  shared?: Asset;
  videoId: string;
  image?: AssetVersion;
  linked: boolean;
  busy: boolean;
  onRemove: () => void;
}) {
  const fromEpisode = !!shared && isEpisodeAsset(shared, videoId);
  const label = fromEpisode
    ? uiText('本集{0}', uiText(TYPES[row.type]))
    : uiText('共享{0}', uiText(TYPES[row.type]));
  const status = !shared
    ? uiText('素材已删除，请移除')
    : fromEpisode
      ? uiText('沿用，不改名')
      : linked
        ? uiText('已关联本集')
        : uiText('确认后关联');
  const Icon = row.type === 'character' ? UserRound : row.type === 'scene' ? Mountain : Package;
  return (
    <article
      className="ea-suggestion ea-suggestion-shared"
      aria-label={
        fromEpisode ? uiText('沿用本集素材 {0}', row.name) : uiText('选用共享素材 {0}', row.name)
      }
      title={shared ? assetSummary(shared) : undefined}
    >
      <div className="ea-suggestion-shared-image">
        {image ? <MediaImage fileId={image.fileId} alt={row.name} /> : <Icon aria-hidden="true" />}
      </div>
      <div className="ea-suggestion-shared-text">
        <strong>{row.name}</strong>
        <span className="muted">
          {uiText(label)} · {status}
        </span>
      </div>
      <Button
        small
        disabled={busy}
        aria-label={uiText('移除条目 {0}', index + 1)}
        onClick={onRemove}
      >
        <Trash2 size={15} />
      </Button>
    </article>
  );
}
