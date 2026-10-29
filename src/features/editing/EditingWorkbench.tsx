import { readEditingPreference, writeEditingPreference } from '../../renderer/editing-session';
import { confirmAction } from '../../renderer/dialogs';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Timeline, type TimelineState, type TimelineEditor } from '@xzdarcy/react-timeline-editor';
import {
  ArrowLeft,
  ArrowRight,
  Download,
  Film,
  LoaderCircle,
  Music,
  Pause,
  Play,
  Plus,
  Redo2,
  Save,
  Scissors,
  SkipBack,
  SkipForward,
  Trash2,
  Undo2,
  Volume2,
} from 'lucide-react';
import type { Workspace, Stage } from '../../shared/domain';
import type { EditingService } from './service';
import {
  editContent,
  editDuration,
  positionedClips,
  quantizedClips,
  type EditClip,
  type EditDocument,
  type EditSource,
} from './types';
import { Button, mediaUrl, unwrap, type ViewProps } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';

type State = ReturnType<EditingService['get']>;
type Props = ViewProps & {
  workspace: Workspace;
  onStage: (s: Stage) => void;
  onDirtyChange: (dirty: boolean) => void;
  setGuard: (fn: ((next: () => void) => void) | null) => void;
};
const labelTime = (seconds: number) => {
  const s = Math.max(0, seconds);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;
};
const trackLabels = { video: 'V1 · 视频', music: 'A1 · 配乐', sfx: 'A2 · 音效' };
function Thumbnail({
  source,
  onImage,
}: {
  source: EditSource;
  onImage?: (id: string, fileId: string) => void;
}) {
  const [id, setId] = useState('');
  useEffect(() => {
    let live = true;
    void unwrap(
      source.kind === 'video'
        ? window.studio.media.thumbnail({ fileId: source.fileId })
        : window.studio.editing.waveform({ sourceId: source.id }),
    )
      .then((t) => {
        if (live) {
          setId(t.fileId);
          onImage?.(source.id, t.fileId);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [source.fileId]);
  return id ? (
    <img src={mediaUrl(id)} alt="" />
  ) : source.kind === 'audio' ? (
    <Music size={22} />
  ) : (
    <Film size={22} />
  );
}
export function EditingWorkbench({
  workspace: w,
  onStage,
  onDirtyChange,
  setGuard,
  refresh,
}: Props) {
  const [state, setState] = useState<State>(),
    [doc, setDoc] = useState<EditDocument>(),
    [selectedId, setSelectedId] = useState(''),
    [past, setPast] = useState<EditDocument[]>([]),
    [future, setFuture] = useState<EditDocument[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [time, setTime] = useState(0),
    [playing, setPlaying] = useState(false),
    [zoom, setZoom] = useState(80),
    [tab, setTab] = useState<'video' | 'audio'>('video'),
    [thumbs, setThumbs] = useState<Record<string, string>>({}),
    [requested, setRequested] = useState<{ id: string; purpose: 'preview' | 'export' }>(),
    [collapsed, setCollapsed] = useState(false);
  const timeline = useRef<TimelineState>(null),
    player = useRef<HTMLVideoElement>(null),
    mounted = useRef(true),
    documentRef = useRef(doc),
    loading = useRef(false),
    playNext = useRef(false),
    handledOutput = useRef('');
  documentRef.current = doc;
  const workspaceStamp = JSON.stringify({
    spec: w.video.spec,
    segments: w.segments.map((s) => [
      s.id,
      s.adoptedResultId,
      s.adoptedSelection,
      s.continuityState,
    ]),
    results: w.results.map((r) => r.id),
  });
  const dirty =
    (!!doc && !!state && editContent(doc) !== editContent(state.document)) ||
    (!!doc && !!state && doc.sourceSignature !== state.document.sourceSignature);
  const duration = doc ? editDuration(doc.clips) / 1e6 : 0,
    clips = useMemo(() => positionedClips(doc?.clips ?? []), [doc?.clips]),
    selected = clips.find((c) => c.id === selectedId),
    source = state?.sources.find((s) => s.id === selected?.sourceId),
    active = state?.outputs.find((o) => o.status === 'running');
  const currentOutput = !dirty
    ? state?.outputs
        .filter((o) => o.signature === state.signature && o.status === 'succeeded')
        .at(-1)
    : undefined;
  const legacy =
    !dirty && doc?.revision === 1
      ? w.compositions.filter((c) => c.status === 'succeeded' && c.fileId && !c.outdated).at(-1)
      : undefined;
  const outputFile = currentOutput?.fileId ?? legacy?.fileId;
  const load = async () => {
    const next = await unwrap(window.studio.editing.get({ videoId: w.video.id }));
    if (mounted.current) {
      setState(next);
      if (!documentRef.current) {
        setDoc(next.document);
        const preferredId = readEditingPreference(`editing-selected-clip:${w.video.id}`);
        setSelectedId(
          next.document.clips.find((clip) => clip.id === preferredId)?.id ??
            next.document.clips[0]?.id ??
            '',
        );
        const savedTime = Number(readEditingPreference(`editing-position:${w.video.id}`));
        if (Number.isFinite(savedTime) && savedTime >= 0)
          setTime(Math.min(savedTime, editDuration(next.document.clips) / 1e6));
      }
    }
    return next;
  };
  useEffect(() => {
    mounted.current = true;
    void load().catch((e) => setError(String(e.message ?? e)));
    return () => {
      mounted.current = false;
    };
  }, [w.video.id, workspaceStamp]);
  useEffect(
    () =>
      window.studio.subscribe((event) => {
        if (event.type === 'editing.updated' && event.payload?.videoId === w.video.id)
          void load().catch((e) => setError(e.message));
      }),
    [w.video.id],
  );
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void load().catch(() => {}), 1200);
    return () => clearInterval(timer);
  }, [active?.id]);
  useEffect(() => {
    onDirtyChange(dirty);
    setGuard(async (next) => {
      if (!dirty || (await confirmAction('剪辑有未保存修改，放弃修改并离开？'))) next();
    });
    return () => {
      onDirtyChange(false);
      setGuard(null);
    };
  }, [dirty]);
  useEffect(() => {
    if (!doc || !state) return;
    writeEditingPreference(`editing-selected-clip:${w.video.id}`, selectedId);
    writeEditingPreference(`editing-position:${w.video.id}`, String(time));
  }, [doc, state, selectedId, time, w.video.id]);
  useEffect(() => {
    timeline.current?.setTime(Math.min(time, duration));
    if (time > duration) setTime(duration);
  }, [time, duration, doc?.clips]);
  useEffect(() => {
    const output = state?.outputs.find((o) => o.id === requested?.id);
    if (busy || !output || output.status === 'running' || handledOutput.current === output.id)
      return;
    handledOutput.current = output.id;
    setRequested(undefined);
    if (output.status !== 'succeeded') {
      setError(output.error ?? '处理已中断，请重试。');
      return;
    }
    if (requested?.purpose === 'export' && output.fileId)
      void action(async () => {
        await unwrap(window.studio.media.saveAs({ fileId: output.fileId! }));
      });
    else if (!dirty && output.signature === state?.signature) {
      playNext.current = true;
      if (player.current) {
        player.current.currentTime = Math.min(time, duration);
        void player.current.play().catch(() => {});
      }
    }
  }, [state?.outputs, requested, busy]);
  useEffect(() => {
    if (!outputFile) {
      player.current?.pause();
      setPlaying(false);
    }
  }, [outputFile]);
  async function action(fn: () => Promise<unknown>) {
    if (loading.current) return;
    loading.current = true;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      loading.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function edit(next: EditDocument) {
    if (
      !doc ||
      busy ||
      (editContent(next) === editContent(doc) && next.sourceSignature === doc.sourceSignature)
    )
      return;
    player.current?.pause();
    setPlaying(false);
    setPast((p) => [...p.slice(-99), doc]);
    setFuture([]);
    const normalized = quantizedClips(next.clips, next.spec.fps, state?.sources ?? []);
    if (normalized.some((c) => c.outUs <= c.inUs)) {
      setError('视频片段至少需要保留一帧。');
      return;
    }
    setDoc({ ...next, clips: normalized });
  }
  function undo() {
    if (!doc || !past.length || busy) return;
    setFuture((f) => [doc, ...f]);
    setDoc({ ...past.at(-1)!, revision: doc.revision });
    setPast((p) => p.slice(0, -1));
    player.current?.pause();
  }
  function redo() {
    if (!doc || !future.length || busy) return;
    setPast((p) => [...p, doc]);
    setDoc({ ...future[0], revision: doc.revision });
    setFuture((f) => f.slice(1));
    player.current?.pause();
  }
  async function save() {
    if (!doc || !state) throw Error('剪辑工程未就绪');
    if (!dirty) return state.document;
    const saved = await unwrap(window.studio.editing.save(doc));
    if (mounted.current) {
      setDoc(saved);
      await load();
      await refresh();
    }
    return saved;
  }
  async function render(purpose: 'preview' | 'export') {
    const saved = await save(),
      output = await unwrap(
        window.studio.editing.render({
          videoId: w.video.id,
          expectedRevision: saved.revision,
          purpose,
        }),
      );
    if (!mounted.current) return;
    handledOutput.current = '';
    setRequested({ id: output.id, purpose });
    await load();
  }
  function seek(next: number) {
    const bounded = Math.max(0, Math.min(duration, next));
    setTime(bounded);
    timeline.current?.setTime(bounded);
    if (player.current && outputFile) player.current.currentTime = bounded;
  }
  function patchClip(patch: Partial<EditClip>) {
    if (doc && selected)
      edit({
        ...doc,
        clips: doc.clips.map((c) => (c.id === selected.id ? { ...c, ...patch } : c)),
      });
  }
  function remove() {
    if (doc && selected) {
      edit({ ...doc, clips: doc.clips.filter((c) => c.id !== selected.id) });
      setSelectedId('');
    }
  }
  function split() {
    if (!doc || !selected) return;
    const offset =
        (Math.round((time - selected.startUs / 1e6) * doc.spec.fps) / doc.spec.fps) * 1e6,
      point = Math.round(selected.inUs + offset);
    if (point <= selected.inUs || point >= selected.outUs) {
      setError('请将播放指针放在选中片段内部。');
      return;
    }
    const next = {
      ...selected,
      id: crypto.randomUUID(),
      inUs: point,
      startUs: Math.round(time * 1e6),
    };
    edit({
      ...doc,
      clips: doc.clips.flatMap((c) =>
        c.id === selected.id ? [{ ...c, outUs: point }, next] : [c],
      ),
    });
    setSelectedId(next.id);
  }
  function move(direction: number) {
    if (!doc || !selected || selected.track !== 'video') return;
    const video = doc.clips.filter((c) => c.track === 'video'),
      index = video.findIndex((c) => c.id === selected.id),
      target = index + direction;
    if (target < 0 || target >= video.length) return;
    [video[index], video[target]] = [video[target], video[index]];
    edit({ ...doc, clips: [...video, ...doc.clips.filter((c) => c.track !== 'video')] });
  }
  function add(s: EditSource) {
    if (!doc) return;
    const clip: EditClip = {
      id: crypto.randomUUID(),
      sourceId: s.id,
      track: s.kind === 'video' ? 'video' : 'music',
      inUs: s.defaultInUs,
      outUs:
        s.kind === 'audio' && duration > time
          ? Math.min(s.defaultOutUs, Math.round((duration - time) * 1e6))
          : s.defaultOutUs,
      startUs: s.kind === 'audio' ? Math.round(time * 1e6) : 0,
      volume: s.kind === 'audio' ? 0.5 : 1,
    };
    edit({ ...doc, clips: [...doc.clips, clip] });
    setSelectedId(clip.id);
  }
  async function importMedia(kind: 'audio' | 'video') {
    const imported = await unwrap(window.studio.editing.import({ videoId: w.video.id, kind }));
    if (imported && mounted.current) {
      await load();
      setTab(kind);
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable=true]'))
        return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void action(save);
      } else if (e.key === 'Delete') remove();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [doc, past, future, selectedId, dirty, busy]);
  const rows = useMemo(
    () =>
      Object.keys(trackLabels).map((track) => ({
        id: track,
        actions: clips
          .filter((c) => c.track === track)
          .map((c) => ({
            id: c.id,
            start: c.startUs / 1e6,
            end: (c.startUs + c.outUs - c.inUs) / 1e6,
            effectId: track,
            selected: c.id === selectedId,
          })),
      })),
    [clips, selectedId],
  );
  function timelineChange(next: TimelineEditor['editorData']) {
    if (!doc || busy) return false;
    const changes: EditClip[] = [];
    for (const row of next)
      for (const a of row.actions) {
        const c = clips.find((c) => c.id === a.id),
          s = state?.sources.find((s) => s.id === c?.sourceId);
        if (!c || !s || (row.id === 'video') !== (s.kind === 'video')) return false;
        const oldStart = c.startUs / 1e6,
          oldEnd = (c.startUs + c.outUs - c.inUs) / 1e6,
          moved = Math.abs(a.end - a.start - (oldEnd - oldStart)) < 0.00001,
          step = s.kind === 'video' ? 1e6 / doc.spec.fps : 1000,
          round = (us: number) => Math.round(Math.round(us / step) * step);
        const inUs = moved ? c.inUs : round(c.inUs + (a.start - oldStart) * 1e6),
          outUs = moved ? c.outUs : round(c.outUs + (a.end - oldEnd) * 1e6);
        if (inUs < 0 || outUs > s.durationUs + 1 || outUs - inUs < step - 1) return false;
        changes.push({
          ...c,
          track: row.id as EditClip['track'],
          startUs: Math.max(0, round(a.start * 1e6)),
          inUs,
          outUs: Math.min(outUs, s.durationUs),
        });
      }
    const videos = changes.filter((c) => c.track === 'video').sort((a, b) => a.startUs - b.startUs);
    edit({ ...doc, clips: [...videos, ...changes.filter((c) => c.track !== 'video')] });
    return false;
  }
  if (!doc || !state)
    return (
      <div className="workbench">
        <h1>成片剪辑</h1>
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          <p>
            <LoaderCircle className="spin" size={18} /> 正在载入剪辑工程…
          </p>
        )}
      </div>
    );
  return (
    <div className="workbench editing-workbench">
      <div className="workbench-heading">
        <div>
          <h1>成片剪辑</h1>
          <p>
            {w.video.title} · {dirty ? '有未保存修改' : '已保存'} · {labelTime(duration)}
          </p>
        </div>
        <div className="top-actions">
          <Button
            small
            title="撤销 Ctrl+Z"
            aria-label="撤销剪辑"
            disabled={!past.length || busy}
            onClick={undo}
          >
            <Undo2 size={17} />
          </Button>
          <Button
            small
            title="重做 Ctrl+Shift+Z"
            aria-label="重做剪辑"
            disabled={!future.length || busy}
            onClick={redo}
          >
            <Redo2 size={17} />
          </Button>
          <Button disabled={busy || !dirty} onClick={() => action(save)}>
            <Save size={16} />
            保存剪辑
          </Button>
          <Button
            primary
            loading={busy || active?.purpose === 'export'}
            disabled={!duration || !!active}
            onClick={() => action(() => render('export'))}
          >
            <Download size={16} />
            导出成片
          </Button>
        </div>
      </div>
      {error && (
        <div className="inline-error" role="alert">
          {error}
          <Button
            small
            disabled={busy}
            onClick={() =>
              action(async () => {
                if (dirty && !(await confirmAction('放弃本地剪辑修改并重新载入？'))) return;
                const next = await load();
                setDoc(next.document);
                setPast([]);
                setFuture([]);
                setError('');
              })
            }
          >
            重新载入工程
          </Button>
          <button className="text-button" onClick={() => setError('')}>
            关闭
          </button>
        </div>
      )}
      {state.sourceChanged && doc.sourceSignature !== state.sourceSignature && (
        <div className="edit-source-notice">
          生成段落有更新，已有剪辑已保留。
          <Button
            small
            disabled={busy}
            onClick={async () => {
              if (await confirmAction('使用最新采用段落替换视频轨？配乐与音效会保留，可撤销。'))
                edit({
                  ...doc,
                  spec: w.video.spec,
                  sourceSignature: state.sourceSignature,
                  clips: [...state.initialClips, ...doc.clips.filter((c) => c.track !== 'video')],
                });
            }}
          >
            更新视频轨
          </Button>
        </div>
      )}
      <div className={`edit-upper ${collapsed ? 'edit-upper-collapsed' : ''}`}>
        {!collapsed && (
          <aside className="edit-library">
            <div className="edit-panel-title">
              <strong>素材</strong>
              <Button small aria-label="收起素材栏" onClick={() => setCollapsed(true)}>
                收起
              </Button>
            </div>
            <div className="edit-library-tabs">
              <button aria-pressed={tab === 'video'} onClick={() => setTab('video')}>
                视频
              </button>
              <button aria-pressed={tab === 'audio'} onClick={() => setTab('audio')}>
                音乐与音效
              </button>
            </div>
            <Button small disabled={busy} onClick={() => action(() => importMedia(tab))}>
              <Plus size={15} />
              导入{tab === 'video' ? '视频' : '音频'}
            </Button>
            <div className="edit-source-list">
              {state.sources
                .filter((s) => s.kind === tab)
                .map((s) => (
                  <button
                    key={s.id}
                    disabled={busy}
                    className="edit-source"
                    onClick={() => add(s)}
                    aria-label={`添加素材：${s.title}`}
                    title="点击添加到时间轴"
                  >
                    <span className="edit-source-image">
                      <Thumbnail
                        source={s}
                        onImage={(id, fileId) => setThumbs((t) => ({ ...t, [id]: fileId }))}
                      />
                    </span>
                    <span>
                      <strong>{s.title}</strong>
                      <small>
                        {labelTime(s.durationUs / 1e6)} {s.resultId ? '· 生成素材' : ''}
                      </small>
                    </span>
                    <Plus size={14} />
                  </button>
                ))}
              {!state.sources.some((s) => s.kind === tab) && (
                <p className="muted">
                  {tab === 'audio'
                    ? '导入音乐或音效后，点击添加到音轨。'
                    : '采用生成结果，或导入本地视频。'}
                </p>
              )}
            </div>
          </aside>
        )}
        <section className="edit-preview" aria-label="剪辑预览">
          <div className="edit-preview-head">
            {collapsed && (
              <Button small onClick={() => setCollapsed(false)}>
                素材
              </Button>
            )}
            <span>
              {doc.spec.aspectRatio} · {doc.spec.fps} fps
            </span>
            <span>
              {active ? '正在处理…' : dirty ? '预览待更新' : outputFile ? '完整预览' : '预览'}
            </span>
          </div>
          <div className="edit-monitor">
            {outputFile ? (
              <video
                ref={player}
                src={mediaUrl(outputFile)}
                preload="metadata"
                onLoadedMetadata={() => {
                  if (player.current) {
                    player.current.currentTime = Math.min(time, duration);
                    if (playNext.current) {
                      playNext.current = false;
                      void player.current.play().catch(() => {});
                    }
                  }
                }}
                onTimeUpdate={() => setTime(player.current?.currentTime ?? 0)}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
                onError={() => setError('预览文件无法播放，请重新生成预览。')}
              />
            ) : (
              <div className="edit-preview-placeholder">
                {selected && thumbs[selected.sourceId] && (
                  <img src={mediaUrl(thumbs[selected.sourceId])} alt="当前片段" />
                )}
                <span>
                  {active ? <LoaderCircle size={30} className="spin" /> : <Play size={32} />}
                  <strong>
                    {active
                      ? '正在准备完整预览'
                      : duration
                        ? '点击播放，生成当前剪辑预览'
                        : '添加视频，开始剪辑'}
                  </strong>
                  {duration > 0 && <small>预览包含裁剪、顺序和全部音轨</small>}
                </span>
              </div>
            )}
          </div>
          <div className="edit-transport">
            <Button
              small
              aria-label="上一帧"
              disabled={!duration || busy}
              onClick={() => seek(time - 1 / doc.spec.fps)}
            >
              <SkipBack size={15} />
            </Button>
            <Button
              aria-label={playing ? '暂停预览' : '播放剪辑预览'}
              loading={busy || active?.purpose === 'preview'}
              disabled={!duration || !!active}
              onClick={() => {
                if (outputFile && player.current) {
                  if (playing) player.current.pause();
                  else {
                    if (time >= duration) seek(0);
                    void player.current.play().catch(() => setError('无法播放预览。'));
                  }
                } else return action(() => render('preview'));
              }}
            >
              {playing ? <Pause size={18} /> : <Play size={18} />}
            </Button>
            <Button
              small
              aria-label="下一帧"
              disabled={!duration || busy}
              onClick={() => seek(time + 1 / doc.spec.fps)}
            >
              <SkipForward size={15} />
            </Button>
            <span className="edit-time">
              {labelTime(time)} <span>/ {labelTime(duration)}</span>
            </span>
          </div>
        </section>
        <aside className="edit-properties">
          <div className="edit-panel-title">
            <strong>片段属性</strong>
          </div>
          {selected && source ? (
            <>
              <h3 title={source.title}>{source.title}</h3>
              <label>
                素材入点（秒）
                <Input
                  aria-label="素材入点（秒）"
                  type="number"
                  min={0}
                  max={selected.outUs / 1e6 - 0.01}
                  step={1 / doc.spec.fps}
                  disabled={busy}
                  value={selected.inUs / 1e6}
                  onChange={(e) => {
                    const v = Math.round(Number(e.target.value) * 1e6);
                    if (v >= 0 && v < selected.outUs) patchClip({ inUs: v });
                  }}
                />
              </label>
              <label>
                素材出点（秒）
                <Input
                  aria-label="素材出点（秒）"
                  type="number"
                  min={selected.inUs / 1e6 + 0.01}
                  max={source.durationUs / 1e6}
                  step={1 / doc.spec.fps}
                  disabled={busy}
                  value={selected.outUs / 1e6}
                  onChange={(e) => {
                    const v = Math.round(Number(e.target.value) * 1e6);
                    if (v > selected.inUs && v <= source.durationUs) patchClip({ outUs: v });
                  }}
                />
              </label>
              {selected.track !== 'video' && (
                <>
                  <label>
                    开始时间（秒）
                    <Input
                      aria-label="音频开始时间（秒）"
                      type="number"
                      min={0}
                      step={0.1}
                      disabled={busy}
                      value={selected.startUs / 1e6}
                      onChange={(e) =>
                        patchClip({
                          startUs: Math.max(0, Math.round(Number(e.target.value) * 1e6)),
                        })
                      }
                    />
                  </label>
                  <label>
                    音轨
                    <NativeSelect
                      aria-label="音轨"
                      disabled={busy}
                      value={selected.track}
                      onChange={(e) => patchClip({ track: e.target.value as 'music' | 'sfx' })}
                    >
                      <option value="music">配乐</option>
                      <option value="sfx">音效</option>
                    </NativeSelect>
                  </label>
                </>
              )}
              <label>
                <span>
                  <Volume2 size={14} />
                  音量 · {Math.round(selected.volume * 100)}%
                </span>
                <input
                  aria-label="片段音量"
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  disabled={busy}
                  value={selected.volume}
                  onChange={(e) => patchClip({ volume: Number(e.target.value) })}
                />
              </label>
              <p className="muted">
                片段时长 {((selected.outUs - selected.inUs) / 1e6).toFixed(2)} 秒
              </p>
              {selected.track === 'video' && (
                <div className="edit-property-actions">
                  <Button
                    small
                    disabled={
                      busy || clips.filter((c) => c.track === 'video')[0]?.id === selected.id
                    }
                    onClick={() => move(-1)}
                  >
                    <ArrowLeft size={14} />
                    前移
                  </Button>
                  <Button
                    small
                    disabled={
                      busy || clips.filter((c) => c.track === 'video').at(-1)?.id === selected.id
                    }
                    onClick={() => move(1)}
                  >
                    后移
                    <ArrowRight size={14} />
                  </Button>
                </div>
              )}
            </>
          ) : (
            <p className="muted">选择时间轴上的片段，调整裁剪区间和音量。</p>
          )}
        </aside>
      </div>
      <section className="edit-timeline-panel" aria-label="剪辑时间轴">
        <div className="edit-timeline-toolbar">
          <strong>时间轴</strong>
          <Button small disabled={!selected || busy} onClick={split}>
            <Scissors size={15} />
            分割
          </Button>
          <Button small disabled={!selected || busy} onClick={remove}>
            <Trash2 size={15} />
            删除
          </Button>
          <span className="edit-timeline-hint">视频自动紧接 · 音轨可自由移动</span>
          <label>
            缩放
            <input
              aria-label="时间轴缩放"
              type="range"
              min={20}
              max={200}
              step={10}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
            />
          </label>
        </div>
        <div className="edit-timeline-body">
          <div className="edit-track-labels">
            <div>{labelTime(time)}</div>
            {Object.entries(trackLabels).map(([id, label]) => (
              <div key={id} data-track={id}>
                {id === 'video' ? <Film size={15} /> : <Music size={15} />}
                <span>{label}</span>
              </div>
            ))}
          </div>
          <Timeline
            ref={timeline}
            editorData={rows}
            effects={{
              video: { id: 'video', name: '视频' },
              music: { id: 'music', name: '配乐' },
              sfx: { id: 'sfx', name: '音效' },
            }}
            style={{ width: '100%', height: 260 }}
            rowHeight={64}
            scale={1}
            scaleWidth={zoom}
            minScaleCount={Math.ceil(duration) + 5}
            maxScaleCount={Math.max(60, Math.ceil(duration) + 60)}
            scaleSplitCount={doc.spec.fps}
            startLeft={10}
            gridSnap
            dragLine
            autoScroll
            autoReRender={false}
            disableDrag={busy}
            onActionResizing={({ action, start, end }) => {
              const c = clips.find((c) => c.id === action.id),
                s = state.sources.find((s) => s.id === c?.sourceId);
              if (!c || !s) return false;
              const input = c.inUs + (start - c.startUs / 1e6) * 1e6,
                output = c.outUs + (end - (c.startUs + c.outUs - c.inUs) / 1e6) * 1e6;
              return (
                input >= 0 &&
                output <= s.durationUs + 1 &&
                output - input >= (s.kind === 'video' ? 1e6 / doc.spec.fps : 1000) - 1
              );
            }}
            onChange={timelineChange}
            onClickActionOnly={(_e, p) => {
              setSelectedId(p.action.id);
              seek(p.time);
            }}
            onClickTimeArea={(t) => {
              seek(t);
              return true;
            }}
            onCursorDrag={seek}
            getScaleRender={(t) => <span>{labelTime(t)}</span>}
            getActionRender={(action, row) => {
              const c = clips.find((c) => c.id === action.id),
                s = state.sources.find((s) => s.id === c?.sourceId);
              return (
                <div
                  className={`edit-timeline-clip ${row.id} ${selectedId === action.id ? 'selected' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`选择剪辑片段：${s?.title ?? '素材'}`}
                  aria-pressed={selectedId === action.id}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setSelectedId(action.id);
                      seek(action.start);
                    }
                  }}
                  style={
                    s && thumbs[s.id]
                      ? {
                          backgroundImage: `url("${mediaUrl(thumbs[s.id])}")`,
                          ...(s.kind === 'audio' && c
                            ? {
                                backgroundSize: `${(s.durationUs / (c.outUs - c.inUs)) * 100}% 100%`,
                                backgroundPosition: `${s.durationUs > c.outUs - c.inUs ? (c.inUs / (s.durationUs - c.outUs + c.inUs)) * 100 : 0}% center`,
                              }
                            : {}),
                        }
                      : undefined
                  }
                >
                  <span>
                    {s?.title ?? '素材'}
                    {c?.volume === 0 ? ' · 静音' : ''}
                  </span>
                </div>
              );
            }}
          />
        </div>
        {!clips.length && (
          <div className="edit-empty-timeline">
            从左侧点击素材添加，或
            <Button
              small
              onClick={() => onStage(w.video.productionMode === 'continuous' ? 'plan' : 'review')}
            >
              返回生成阶段
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
