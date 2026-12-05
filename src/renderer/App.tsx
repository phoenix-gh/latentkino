import { uiText } from './i18n/text';
import { registerUnsavedChanges } from './dialogs';
import {
  readEditingPreference,
  readEditingSession,
  restoredStage,
  writeEditingPreference,
  writeEditingSession,
} from './editing-session';
import { ComfyPage } from '../features/comfy/ComfyPage';
import type { PendingHubWorkflowImport } from '../features/settings/WorkflowSettings';
import { H3ToolPage } from '../features/h3-tool/H3ToolPage';
import { ImageToolPage } from '../features/h3-tool/ImageToolPage';
import { SpeechToolPage } from '../features/h3-tool/SpeechToolPage';
import { MusicToolPage } from '../features/h3-tool/MusicToolPage';
import { FavoritesPage } from '../features/favorites/FavoritesPage';
import { TaskDrawerButton } from '../features/jobs/TaskDrawer';
import { CloudGpuPage } from '../features/cloud/CloudGpuPage';
import { EpisodeAssetsWorkbench } from '../features/storyboard/EpisodeAssetsWorkbench';
import { StoryboardWorkbench } from '../features/storyboard/StoryboardWorkbench';
import { EditingWorkbench } from '../features/editing/EditingWorkbench';
import { CoverWorkbench } from '../features/cover/CoverWorkbench';
import { ProjectVideos } from './ProjectVideos';
import { BrandMark } from './BrandMark';
import { Input } from '../components/ui/input';
import { NativeSelect } from '../components/ui/native-select';
import { LanguageToggle } from './i18n/LanguageToggle';
import { useInterfaceLanguage } from './i18n/useInterfaceLanguage';
import { ThemeToggle } from './theme';
import { Toaster } from '../components/ui/sonner';
import { toast as notify } from 'sonner';
import {
  flowPageStage,
  getProductionFlow,
  PRODUCTION_MODE_LABELS,
  type ProjectProductionMode,
} from '../shared/production-flows';
import { ContinuousWorkbench } from './workbench/ContinuousWorkbench';
import type { SchemeOption } from '../features/prompts/scheme-templates';
import { writeLlmConsole } from '../shared/console-log';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Film,
  Folder,
  Cloud,
  Workflow,
  Settings2,
  Plus,
  FolderOpen,
  Save,
  CheckCircle2,
  Clapperboard,
  WandSparkles,
  ImagePlus,
  AudioLines,
  Music,
  Star,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
} from 'lucide-react';
import type { Project, Video, Workspace, Settings, Stage } from '../shared/domain';
import { STAGES, STAGE_LABELS } from '../shared/domain';
import { unwrap, Button, Field, Modal, Empty } from './ui';
import { VideoWorkbench } from './workbench/VideoWorkbench';
import { SettingsPage } from '../features/settings/SettingsPage';
import { UpdateDialog } from '../features/settings/UpdateDialog';
import { hasActionableUpdate, useUpdaterState } from '../features/settings/useUpdaterState';
import { NoticeToast } from './NoticeToast';
import { ProjectSettings } from '../features/projects/ProjectSettings';
import { AssetLibrary } from '../features/assets/AssetLibrary';
const VIDEO_SORT_ORDER_KEY = 'sidebar-video-sort-order-v1';

export default function App() {
  const interfaceLanguage = useInterfaceLanguage();
  const [navigationScope, setNavigationScope] = useState<'project' | 'tools'>('project');
  const lastProjectPage = useRef('videos');
  const updaterState = useUpdaterState();
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [updateNotice, setUpdateNotice] = useState({
    message: '',
    sequence: 0,
    withAction: false,
  });
  const lastUpdaterNoticeSequence = useRef(0);
  const openUpdateDialog = useCallback(() => setUpdateDialogOpen(true), []);
  const updateToastAction = useMemo(
    () =>
      updateNotice.withAction
        ? { label: uiText('查看更新'), onClick: openUpdateDialog }
        : undefined,
    [updateNotice.withAction, openUpdateDialog],
  );
  useEffect(() => {
    if (
      !updaterState ||
      updaterState.noticeSequence <= lastUpdaterNoticeSequence.current ||
      !updaterState.availableVersion
    ) {
      return;
    }
    lastUpdaterNoticeSequence.current = updaterState.noticeSequence;
    setUpdateNotice({
      message: uiText('发现新版本 v{0}', updaterState.availableVersion),
      sequence: updaterState.noticeSequence,
      withAction: true,
    });
  }, [updaterState]);
  const [comfyInitialTab, setComfyInitialTab] = useState('comfy');
  const [settingsInitialTab, setSettingsInitialTab] = useState('llm');
  const [pendingHubImport, setPendingHubImport] = useState<PendingHubWorkflowImport>();
  const [projects, setProjects] = useState<Project[]>([]),
    [projectId, setProjectId] = useState(''),
    [videos, setVideos] = useState<Video[]>([]),
    [workspace, setWorkspace] = useState<Workspace>(),
    [settings, setSettings] = useState<Settings>(),
    [page, setPage] = useState('videos'),
    [stage, setStage] = useState<Stage>('brief'),
    [busy, setBusy] = useState(false),
    [toast, setToast] = useState(''),
    [modal, setModal] = useState<'project' | 'video' | null>(null),
    [name, setName] = useState('');
  useEffect(() => {
    document.querySelector('.main-workspace')?.scrollTo({ top: 0 });
    if (['projects', 'videos', 'assets', 'project-settings', 'workspace'].includes(page)) {
      lastProjectPage.current = page;
      setNavigationScope('project');
    } else if (['tools', 'image-tool', 'speech-tool', 'music-tool', 'favorites'].includes(page))
      setNavigationScope('tools');
  }, [page]);
  // 新建项目时选的制作方式；新建视频统一沿用所属项目的方式。
  const [productionMode, setProductionMode] = useState<ProjectProductionMode>('storyboard'),
    [creativeSchemeId, setCreativeSchemeId] = useState(''),
    [schemes, setSchemes] = useState<SchemeOption[]>([]);
  useEffect(() => {
    if (modal !== 'video') return;
    let live = true;
    // 默认选中项目的默认创作方案，未设置时选第一个（通用）。
    const projectSchemeId = projects.find((item) => item.id === projectId)?.creativeSchemeId;
    void unwrap(window.studio.promptTemplates.schemes()).then((options) => {
      if (!live) return;
      const preferred = options.find((scheme) => scheme.id === projectSchemeId) ?? options[0];
      setSchemes(options);
      setCreativeSchemeId(preferred?.id ?? '');
    });
    return () => {
      live = false;
    };
  }, [modal, projects, projectId]);
  const [sessionReady, setSessionReady] = useState(false);
  const [hasUnsaved, setHasUnsaved] = useState(false);
  const [videoSortOrder, setVideoSortOrder] = useState<'asc' | 'desc'>(() =>
    readEditingPreference(VIDEO_SORT_ORDER_KEY) === 'asc' ? 'asc' : 'desc',
  );
  useEffect(() => {
    return registerUnsavedChanges(() => hasUnsaved);
  }, [hasUnsaved]);
  const guard = useRef<((next: () => void) => void) | null>(null),
    currentVideo = useRef(''),
    currentProject = useRef('');
  const videoListRef = useRef<HTMLDivElement>(null);
  const project = projects.find((p) => p.id === projectId);
  const showError = (error: unknown) =>
    setToast(error instanceof Error ? error.message : String(error));
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  }
  async function openVideo(id: string, nextStage?: Stage) {
    const w = await unwrap(window.studio.videos.get({ videoId: id }));
    currentVideo.current = id;
    setWorkspace(w);
    setPage('workspace');
    // 切换视频时保持当前制作步骤不变；若目标视频的流程不含该步骤，则按其流程映射或回退。
    setStage((current) => restoredStage(w.video, nextStage ?? current));
    return w;
  }
  async function openProject(id: string, preferredVideoId?: string) {
    currentProject.current = id;
    setProjectId(id);
    const list = await unwrap(window.studio.videos.list({ projectId: id }));
    setVideos(list);
    if (list.length)
      await openVideo(
        list.find((video) => video.id === preferredVideoId)?.id ?? list[0].id,
        'brief',
      );
    else {
      setWorkspace(undefined);
      currentVideo.current = '';
      setPage('videos');
    }
    await unwrap(window.studio.projects.rememberOpened({ projectId: id }));
  }
  /** 当前项目被删除后：打开剩下的第一个项目，一个都不剩时回到项目列表。 */
  async function openRemainingProject() {
    guard.current = null;
    setHasUnsaved(false);
    const list = await unwrap(window.studio.projects.list());
    setProjects(list);
    if (list.length) {
      await openProject(list[0].id);
      return;
    }
    currentProject.current = '';
    currentVideo.current = '';
    setProjectId('');
    setVideos([]);
    setWorkspace(undefined);
    setPage('projects');
  }
  async function refresh() {
    const list = await unwrap(window.studio.projects.list());
    setProjects(list);
    setSettings(await unwrap(window.studio.settings.list()));
    if (currentProject.current)
      setVideos(await unwrap(window.studio.videos.list({ projectId: currentProject.current })));
    if (currentVideo.current)
      setWorkspace(await unwrap(window.studio.videos.get({ videoId: currentVideo.current })));
  }
  useEffect(() => {
    void (async () => {
      try {
        const list = await unwrap(window.studio.projects.list());
        setProjects(list);
        setSettings(await unwrap(window.studio.settings.list()));
        if (list.length) {
          const session = readEditingSession();
          const last = await unwrap(window.studio.projects.lastOpened());
          const restoredProjectId = list.find((item) => item.id === session?.projectId)?.id;
          const initialProjectId =
            restoredProjectId ?? list.find((item) => item.id === last.projectId)?.id ?? list[0].id;
          await openProject(initialProjectId, restoredProjectId ? session?.videoId : undefined);
          if (restoredProjectId && session) {
            const selectedVideo = currentVideo.current
              ? await unwrap(window.studio.videos.get({ videoId: currentVideo.current }))
              : undefined;
            if (selectedVideo && selectedVideo.video.id === session.videoId) {
              setStage(restoredStage(selectedVideo.video, session.stage));
              setPage(session.page);
            } else if (session.page !== 'workspace') {
              setPage(session.page);
            }
          }
        }
      } catch (error) {
        showError(error);
      } finally {
        setSessionReady(true);
      }
    })();
    return window.studio?.subscribe((event) => {
      if (event.type === 'console.llm') {
        writeLlmConsole(event.entry);
        return;
      }
      // 流式生成、成片导出进度和素材草稿更新由对应页面自己处理，不刷新整个工作区。
      if (
        event.type === 'authoring.progress' ||
        event.type === 'editing.renderProgress' ||
        event.type === 'asset.draft.updated' ||
        event.type === 'account.changed' ||
        event.type === 'account.authCallback'
      )
        return;
      void refresh().catch(showError);
    });
  }, []);
  useEffect(() => {
    if (!sessionReady || !projectId) return;
    writeEditingSession({
      projectId,
      videoId: workspace?.video.projectId === projectId ? workspace.video.id : '',
      page: (navigationScope === 'tools' ? lastProjectPage.current : page) as Parameters<
        typeof writeEditingSession
      >[0]['page'],
      stage,
    });
  }, [sessionReady, projectId, workspace?.video.id, page, stage, navigationScope]);
  useEffect(() => {
    if (!toast) return;
    notify.error(toast, { duration: 6500 });
    setToast('');
  }, [toast]);
  useEffect(() => {
    return window.studio.subscribe((event) => {
      if (event?.type === 'hub.importWorkflow' && typeof event.slug === 'string') {
        const nextImport: PendingHubWorkflowImport = {
          slug: event.slug,
          sourceUrl: typeof event.sourceUrl === 'string' ? event.sourceUrl : undefined,
        };
        navigate(() => {
          setComfyInitialTab('workflow');
          setPendingHubImport(nextImport);
          setPage('comfy');
        });
        return;
      }
      if (event?.type === 'account.authCallback') {
        const code = typeof event.code === 'string' ? event.code : undefined;
        const token = typeof event.token === 'string' ? event.token : undefined;
        const sourceUrl = typeof event.sourceUrl === 'string' ? event.sourceUrl : undefined;
        if (!code && !token) return;
        void unwrap(window.studio.account.authorize({ code, token, sourceUrl }))
          .then((status) => {
            const label = status.user?.nickname || status.user?.email || '';
            notify.success(
              label ? uiText('已登录官网账号：{0}', label) : uiText('官网账号授权成功。'),
            );
            navigate(() => {
              setSettingsInitialTab('account');
              setPage('settings');
            });
          })
          .catch((error) => {
            notify.error(error instanceof Error ? error.message : uiText('官网账号授权失败。'), {
              duration: 6500,
            });
          });
      }
    });
  }, []);
  function navigate(next: () => void) {
    guard.current ? guard.current(next) : next();
  }
  const indexedVideos = videos.map((video, index) => ({
    video,
    orderNumber: index + 1,
  }));
  const displayedVideos = videoSortOrder === 'desc' ? [...indexedVideos].reverse() : indexedVideos;

  function toggleVideoSortOrder() {
    setVideoSortOrder((current) => {
      const nextOrder = current === 'desc' ? 'asc' : 'desc';
      writeEditingPreference(VIDEO_SORT_ORDER_KEY, nextOrder);
      return nextOrder;
    });
  }

  /** 切换到上一集或下一集；在列表内按键时保留列表焦点，全局快捷键只滚动定位。 */
  function switchAdjacentVideo(delta: -1 | 1, focusListButton: boolean) {
    if (busy || displayedVideos.length < 2) return;
    const currentIndex = displayedVideos.findIndex((item) => item.video.id === workspace?.video.id);
    const nextIndex = (currentIndex === -1 ? 0 : currentIndex) + delta;
    if (nextIndex < 0 || nextIndex >= displayedVideos.length) return;
    const target = displayedVideos[nextIndex].video;
    navigate(() => {
      const nextButton =
        videoListRef.current?.querySelectorAll<HTMLButtonElement>('button')[nextIndex];
      if (focusListButton) nextButton?.focus();
      nextButton?.scrollIntoView({ block: 'nearest' });
      void run(() => openVideo(target.id));
    });
  }
  /** 焦点在项目视频列表内时，用上下方向键切换上一集或下一集。 */
  function handleVideoListKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      displayedVideos.length < 2
    )
      return;
    const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (!delta) return;
    event.preventDefault();
    switchAdjacentVideo(delta, true);
  }
  // 仅在制作步骤页面（创意与脚本、素材准备、分镜/视频创作、成片剪辑、封面发布）启用全局 Ctrl+↑/↓ 切换视频。
  // 使用捕获阶段，避免页面内局部控件 stopPropagation 后吞掉全局切集快捷键。
  useEffect(() => {
    const handleGlobalVideoSwitch = (event: KeyboardEvent) => {
      if (navigationScope !== 'project' || page !== 'workspace' || !workspace) return;
      if (modal || document.querySelector('[data-dialog-layer][data-open]')) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (!delta) return;
      event.preventDefault();
      event.stopPropagation();
      switchAdjacentVideo(delta, false);
    };
    window.addEventListener('keydown', handleGlobalVideoSwitch, true);
    return () => window.removeEventListener('keydown', handleGlobalVideoSwitch, true);
  }, [navigationScope, page, workspace, modal, busy, videos, videoSortOrder]);
  function switchNavigationScope(scope: 'project' | 'tools') {
    navigate(() => {
      setNavigationScope(scope);
      setPage(scope === 'tools' ? 'tools' : lastProjectPage.current);
    });
  }
  const add = (kind: 'project' | 'video') =>
    navigate(() => {
      setName('');
      setProductionMode('storyboard');
      setModal(kind);
    });
  const saveNew = () =>
    void run(async () => {
      if (modal === 'project') {
        const p = await unwrap(window.studio.projects.create({ name, productionMode }));
        await refresh();
        setModal(null);
        await openProject(p.id);
      } else {
        const v = await unwrap(
          window.studio.videos.create({
            projectId,
            title: name,
            creativeSchemeId: creativeSchemeId || undefined,
          }),
        );
        await refresh();
        setModal(null);
        await openVideo(v.id, 'brief');
      }
    });
  const props = { busy, run, refresh };
  // 分镜制作的创意阶段并入“创意与脚本”页面，导航高亮和工作台都按实际页面阶段处理。
  const pageStage = workspace ? flowPageStage(workspace.video, stage) : stage;
  return (
    <div className="application">
      <header className="app-header">
        <button className="brand" onClick={() => navigate(() => setPage('projects'))}>
          <BrandMark />
          <span>LatentKino</span>
          {interfaceLanguage === 'zh' && <span className="brand-cn">映格</span>}
        </button>
        <span className="header-divider" />
        <span className="breadcrumb">
          {navigationScope === 'tools'
            ? page === 'tools'
              ? uiText('工具箱 / H3 视频生成')
              : page === 'image-tool'
                ? uiText('工具箱 / 图片生成')
                : page === 'speech-tool'
                  ? uiText('工具箱 / 语音生成')
                  : page === 'music-tool'
                    ? uiText('工具箱 / 音乐制作')
                    : page === 'favorites'
                      ? uiText('工具箱 / 收藏库')
                      : uiText('工具箱')
            : (project?.name ?? uiText('项目'))}
          {page === 'workspace' && workspace && (
            <>
              {' '}
              / <strong>{workspace.video.title}</strong>
            </>
          )}
        </span>
        <div className="header-right">
          {/* 保存状态文案宽度会动态变化，放在最左侧避免抖动右侧固定图标按钮。 */}
          <span>
            <CheckCircle2 size={15} />
            {hasUnsaved ? uiText('有未保存修改') : uiText('已保存')}
          </span>
          <div className="sidebar-scope-tabs" role="tablist" aria-label={uiText('导航范围')}>
            {(
              [
                { scope: 'project', label: uiText('项目'), Icon: Clapperboard },
                { scope: 'tools', label: uiText('工具箱'), Icon: WandSparkles },
              ] as const
            ).map(({ scope, label, Icon }) => (
              <button
                key={scope}
                type="button"
                role="tab"
                aria-selected={navigationScope === scope}
                aria-controls={`${scope}-navigation`}
                tabIndex={navigationScope === scope ? 0 : -1}
                onClick={() => switchNavigationScope(scope)}
                onKeyDown={(event) => {
                  if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
                    event.preventDefault();
                    const next = scope === 'project' ? 'tools' : 'project';
                    switchNavigationScope(next);
                    (
                      event.currentTarget.parentElement?.querySelector(
                        `[aria-controls="${next}-navigation"]`,
                      ) as HTMLElement
                    )?.focus();
                  }
                }}
              >
                <Icon size={15} />
                {label}
              </button>
            ))}
          </div>
          <LanguageToggle />
          <ThemeToggle />
          <TaskDrawerButton />
        </div>
      </header>
      <aside className="sidebar">
        <div
          className="sidebar-scope-panel"
          role="tabpanel"
          id={`${navigationScope}-navigation`}
          aria-label={navigationScope === 'project' ? uiText('项目导航') : uiText('工具箱导航')}
        >
          {navigationScope === 'project' ? (
            <>
              <div className="project-switcher">
                <NativeSelect
                  aria-label={uiText('切换项目')}
                  value={projectId}
                  onChange={(e) => navigate(() => void run(() => openProject(e.target.value)))}
                >
                  {!projectId && <option value="">{uiText('选择项目')}</option>}
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </NativeSelect>
                <FolderOpen size={18} aria-hidden="true" />
              </div>
              <div className="nav-label">
                {uiText('项目')}
                <button
                  className="icon-button"
                  aria-label={uiText('新建项目')}
                  onClick={() => add('project')}
                >
                  <Plus size={16} />
                </button>
              </div>
              <nav className="project-nav">
                <button
                  className={page === 'videos' ? 'active' : ''}
                  onClick={() => navigate(() => setPage('videos'))}
                >
                  <Film />
                  {uiText('视频列表')}
                </button>
                <button
                  className={page === 'assets' ? 'active' : ''}
                  onClick={() => navigate(() => setPage('assets'))}
                >
                  <Folder />
                  {uiText('共享素材')}
                </button>
                <button
                  className={page === 'project-settings' ? 'active' : ''}
                  onClick={() => navigate(() => setPage('project-settings'))}
                >
                  <Settings2 />
                  {uiText('项目设置')}
                </button>
              </nav>
              <div className="nav-label video-nav-label">
                {uiText('项目视频')}
                <div className="video-nav-actions">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={
                      videoSortOrder === 'desc'
                        ? uiText('当前倒序，点击切换为顺序')
                        : uiText('当前顺序，点击切换为倒序')
                    }
                    title={
                      videoSortOrder === 'desc'
                        ? uiText('当前倒序，点击切换为顺序')
                        : uiText('当前顺序，点击切换为倒序')
                    }
                    disabled={!project || videos.length < 2}
                    onClick={toggleVideoSortOrder}
                  >
                    {videoSortOrder === 'desc' ? (
                      <ArrowDownWideNarrow size={15} />
                    ) : (
                      <ArrowUpNarrowWide size={15} />
                    )}
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={uiText('新建视频')}
                    disabled={!project}
                    onClick={() => add('video')}
                  >
                    <Plus size={16} />
                  </button>
                </div>
              </div>
              <div
                ref={videoListRef}
                className="video-nav"
                onKeyDown={handleVideoListKeyDown}
                title={uiText('在制作步骤页面可用 Ctrl + ↑/↓ 切换上一集或下一集')}
              >
                {displayedVideos.map(({ video, orderNumber }) => (
                  <button
                    key={video.id}
                    className={workspace?.video.id === video.id ? 'active' : ''}
                    // 切换视频时不改变当前制作步骤，保持在当前页面。
                    onClick={() => navigate(() => void run(() => openVideo(video.id)))}
                    aria-label={video.title}
                  >
                    <Film size={18} />
                    <span className="video-index">{String(orderNumber).padStart(2, '0')}</span>
                    <span>{video.title}</span>
                  </button>
                ))}
                {!videos.length && <p className="nav-empty">{uiText('还没有视频')}</p>}
              </div>
              <div className="sidebar-rule" />
              <div className="nav-label">{uiText('制作步骤')}</div>
              <nav className="stage-nav">
                {getProductionFlow(workspace?.video ?? {}).stages.map((s, i) => (
                  <button
                    key={s}
                    aria-label={uiText(getProductionFlow(workspace?.video ?? {}).labels[i])}
                    disabled={!workspace}
                    className={page === 'workspace' && pageStage === s ? 'active' : ''}
                    onClick={() =>
                      navigate(() => {
                        setPage('workspace');
                        setStage(s);
                      })
                    }
                  >
                    <span className="step-number">{i + 1}</span>
                    {/* 步骤可以随意跳转，确认状态不代表进度，这里不显示完成钩子；需要处理的问题在各页提示。 */}
                    <span>{uiText(getProductionFlow(workspace?.video ?? {}).labels[i])}</span>
                  </button>
                ))}
              </nav>
            </>
          ) : (
            <>
              <div className="nav-label">{uiText('工具箱')}</div>
              <nav className="project-nav" aria-label={uiText('工具列表')}>
                <button
                  className={page === 'tools' ? 'active' : ''}
                  onClick={() => navigate(() => setPage('tools'))}
                >
                  <Film />
                  {uiText('视频生成')}
                </button>
                <button
                  className={page === 'image-tool' ? 'active' : ''}
                  onClick={() => navigate(() => setPage('image-tool'))}
                >
                  <ImagePlus />
                  {uiText('图片生成')}
                </button>
                <button
                  className={page === 'speech-tool' ? 'active' : ''}
                  onClick={() => navigate(() => setPage('speech-tool'))}
                >
                  <AudioLines />
                  {uiText('语音生成')}
                </button>
                <button
                  className={page === 'music-tool' ? 'active' : ''}
                  onClick={() => navigate(() => setPage('music-tool'))}
                >
                  <Music />
                  {uiText('音乐制作')}
                </button>
                <button
                  className={page === 'favorites' ? 'active' : ''}
                  onClick={() => navigate(() => setPage('favorites'))}
                >
                  <Star />
                  {uiText('收藏库')}
                </button>
              </nav>
            </>
          )}
        </div>
        <nav className="sidebar-utilities" aria-label={uiText('全局工具')}>
          <button
            className={`sidebar-utility${page === 'comfy' ? ' active' : ''}`}
            aria-current={page === 'comfy' ? 'page' : undefined}
            onClick={() => navigate(() => setPage('comfy'))}
          >
            <Workflow size={18} />
            <span>ComfyUI</span>
          </button>
          <button
            className={`sidebar-utility${page === 'cloud' ? ' active' : ''}`}
            aria-current={page === 'cloud' ? 'page' : undefined}
            onClick={() => navigate(() => setPage('cloud'))}
          >
            <Cloud size={18} />
            <span>{uiText('云 GPU')}</span>
          </button>
          <button
            className={`sidebar-utility${page === 'settings' ? ' active' : ''}`}
            aria-current={page === 'settings' ? 'page' : undefined}
            onClick={() => navigate(() => setPage('settings'))}
          >
            <Settings2 size={18} />
            <span>{uiText('设置')}</span>
            {hasActionableUpdate(updaterState) && (
              <span className="sidebar-update-dot" aria-hidden="true" />
            )}
          </button>
        </nav>
      </aside>
      <main className="main-workspace">
        {page === 'tools' && settings && (
          <H3ToolPage
            settings={settings}
            onDirtyChange={setHasUnsaved}
            setGuard={(handler) => {
              guard.current = handler;
            }}
          />
        )}
        {page === 'image-tool' && settings && <ImageToolPage settings={settings} />}
        {page === 'speech-tool' && settings && <SpeechToolPage settings={settings} />}
        {page === 'music-tool' && settings && <MusicToolPage settings={settings} />}
        {page === 'favorites' && <FavoritesPage />}
        {page === 'comfy' && settings && (
          <ComfyPage
            initialTab={comfyInitialTab}
            pendingHubImport={pendingHubImport}
            onHubImportHandled={() => setPendingHubImport(undefined)}
            onCloud={() => navigate(() => setPage('cloud'))}
            settings={settings}
            project={project}
            workspace={workspace}
            setGuard={(nextGuard) => {
              guard.current = nextGuard;
            }}
            onDirtyChange={setHasUnsaved}
            {...props}
          />
        )}
        {page === 'cloud' && settings && (
          <CloudGpuPage
            settings={settings}
            onComfy={(tab) =>
              navigate(() => {
                setComfyInitialTab(tab);
                setPage('comfy');
              })
            }
            {...props}
          />
        )}
        {page === 'workspace' &&
          workspace &&
          React.createElement(
            pageStage === 'cover'
              ? CoverWorkbench
              : pageStage === 'export'
                ? EditingWorkbench
                : workspace.video.productionMode === 'continuous'
                  ? ContinuousWorkbench
                  : pageStage === 'assets'
                    ? EpisodeAssetsWorkbench
                    : pageStage === 'storyboard'
                      ? StoryboardWorkbench
                      : VideoWorkbench,
            {
              key: workspace.video.id,
              workspace,
              stage: pageStage,
              settings,
              ...props,
              onDirtyChange: setHasUnsaved,
              setGuard: (fn: ((next: () => void) => void) | null) => {
                guard.current = fn;
              },
              onStage: setStage,
              onProjectSettings: () => navigate(() => setPage('project-settings')),
              onAssets: () => navigate(() => setPage('assets')),
            },
          )}

        {page === 'settings' && settings && (
          <SettingsPage
            initialTab={settingsInitialTab}
            settings={settings}
            setGuard={(fn) => {
              guard.current = fn;
            }}
            onDirtyChange={setHasUnsaved}
            {...props}
          />
        )}
        {page === 'project-settings' &&
          (project ? (
            <ProjectSettings
              key={project.id}
              project={project}
              settings={settings}
              videos={videos}
              setGuard={(handler) => {
                guard.current = handler;
              }}
              onDirtyChange={setHasUnsaved}
              onRemoved={openRemainingProject}
              {...props}
            />
          ) : (
            <Empty title={uiText('先创建一个项目')}>
              <Button primary onClick={() => add('project')}>
                {uiText('新建项目')}
              </Button>
            </Empty>
          ))}
        {page === 'assets' &&
          (project ? (
            <AssetLibrary
              key={project.id}
              project={project}
              workspace={workspace}
              {...props}
              onDirtyChange={setHasUnsaved}
              setGuard={(handler) => {
                guard.current = handler;
              }}
            />
          ) : (
            <Empty title={uiText('先创建一个项目')}>
              <Button primary onClick={() => add('project')}>
                {uiText('新建项目')}
              </Button>
            </Empty>
          ))}
        {page === 'videos' && (
          <ProjectVideos
            key={projectId}
            project={project}
            videos={videos}
            busy={busy}
            onDelete={async (video) => {
              await unwrap(
                window.studio.videos.remove({
                  videoId: video.id,
                  expectedRevision: video.revision,
                }),
              );
              if (currentVideo.current === video.id) {
                currentVideo.current = '';
                setWorkspace(undefined);
                setHasUnsaved(false);
                guard.current = null;
                setStage('brief');
              }
              await refresh();
            }}
            onCreate={() => add('video')}
            onCreateProject={() => add('project')}
            onOpen={(id, nextStage) => run(() => openVideo(id, nextStage))}
          />
        )}
        {page === 'projects' && (
          <>
            <div className="page-heading">
              <div>
                <h1>{uiText('我的项目')}</h1>
                <p>{uiText('每个项目拥有独立的素材库与制作设定。')}</p>
              </div>
              <Button primary onClick={() => add('project')}>
                <Plus size={17} />
                {uiText('新建项目')}
              </Button>
            </div>
            <div className="project-list">
              {projects.map((p) => (
                <button key={p.id} onClick={() => void run(() => openProject(p.id))}>
                  <FolderOpen size={26} />
                  <span>
                    <strong>{p.name}</strong>
                    <small>{p.style || uiText('尚未设置视觉风格')}</small>
                  </span>
                  <span>{p.defaultSpec.aspectRatio}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </main>
      {/* 提示浮在顶部栏中间的空白处，不遮挡右下角的生成、采用等操作按钮。 */}
      <Toaster position="top-center" offset={{ top: 8 }} closeButton />
      <NoticeToast
        key={updateNotice.sequence}
        message={updateNotice.message}
        action={updateToastAction}
      />
      {updateDialogOpen && updaterState && (
        <UpdateDialog
          snapshot={updaterState}
          onClose={() => setUpdateDialogOpen(false)}
          onNotice={(message) =>
            setUpdateNotice((current) => ({
              message,
              sequence: current.sequence + 1,
              withAction: false,
            }))
          }
        />
      )}
      {modal && (
        <Modal
          title={modal === 'project' ? uiText('新建项目') : uiText('新建视频')}
          onClose={() => setModal(null)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveNew();
            }}
          >
            <Field label={modal === 'project' ? uiText('项目名称') : uiText('视频名称')}>
              <Input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  modal === 'project' ? uiText('例如：森林奇遇') : uiText('例如：发光的门')
                }
              />
            </Field>
            {modal === 'project' && (
              <Field label={uiText('制作方式')} hint={uiText('创建后不能修改。')}>
                <NativeSelect
                  value={productionMode}
                  onChange={(e) => setProductionMode(e.target.value as ProjectProductionMode)}
                >
                  <option value="storyboard">{uiText(PRODUCTION_MODE_LABELS.storyboard)}</option>
                  <option value="free">{uiText(PRODUCTION_MODE_LABELS.free)}</option>
                </NativeSelect>
              </Field>
            )}
            {modal === 'video' && (
              <>
                <Field label={uiText('创作方案')}>
                  <NativeSelect
                    value={creativeSchemeId}
                    onChange={(e) => setCreativeSchemeId(e.target.value)}
                  >
                    {schemes.map((scheme) => (
                      <option key={scheme.id} value={scheme.id}>
                        {scheme.name}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              </>
            )}
            <div className="modal-actions">
              <Button onClick={() => setModal(null)}>{uiText('取消')}</Button>
              <Button primary type="submit" disabled={busy || !name.trim()}>
                {uiText('创建并打开')}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
