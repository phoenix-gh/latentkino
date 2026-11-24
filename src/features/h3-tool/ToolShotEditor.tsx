/** 工具镜头只编辑时间与描述，不创建分镜、关键帧或项目记录。时间重排复用分镜的统一规则。 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { GripVertical, ImagePlus, Play, Plus, Trash2 } from 'lucide-react';
import { Input } from '../../components/ui/input';
import { ToolVideoPromptInput } from './ToolPromptInputs';
import type { MentionChoice } from '../assets/reference-description';
import { beatsSeconds, insertBeatAfter, moveBeat, normalizeBeats } from '../storyboard/shot-beats';
import type { ToolShot } from './types';
import { setToolShotDuration, toolGenerationSeconds } from './shot-selection';

export function ToolShotEditor({
  shots,
  seconds,
  choices,
  disabled,
  canPlay,
  onChange,
  onPlay,
  onOpenStoryboard,
}: {
  shots: ToolShot[];
  seconds: number;
  choices: MentionChoice[];
  disabled: boolean;
  canPlay: boolean;
  onChange: (shots: ToolShot[], seconds: number) => void;
  onPlay: (shot: ToolShot) => void;
  onOpenStoryboard: (shot: ToolShot) => void;
}) {
  const [draggedShotId, setDraggedShotId] = useState<string>();
  const [dropShotId, setDropShotId] = useState<string>();
  const enabledCount = shots.filter((shot) => shot.enabled !== false).length;
  const generationSeconds = toolGenerationSeconds(shots, seconds);
  function apply(next: ToolShot[]) {
    onChange(next, next.length ? beatsSeconds(next) : seconds);
  }
  function addShot() {
    if (!shots.length) apply([{ id: crypto.randomUUID(), start: 0, end: seconds, text: '' }]);
    else apply(insertBeatAfter(shots, shots.length - 1, () => crypto.randomUUID()));
  }
  function finishDrag() {
    setDraggedShotId(undefined);
    setDropShotId(undefined);
  }
  function dropShot(targetId: string) {
    const from = shots.findIndex((shot) => shot.id === draggedShotId);
    const to = shots.findIndex((shot) => shot.id === targetId);
    if (!disabled && from >= 0 && to >= 0 && from !== to) apply(moveBeat(shots, from, to));
    finishDrag();
  }
  return (
    <section className="h3-shot-editor" aria-label={uiText('镜头编辑')} tabIndex={-1}>
      <div className="h3-shot-heading">
        <div className="h3-shot-title">
          <h3>{uiText('镜头')}</h3>
          <button
            type="button"
            className="h3-shot-add"
            aria-label={uiText('添加镜头')}
            title={uiText('新增镜头')}
            disabled={disabled || shots.length >= 20}
            onClick={addShot}
          >
            <Plus size={14} />
          </button>
        </div>
        <span title={uiText('本次只计算启用镜头，重排起止位置，保留每个镜头自身的持续时间')}>
          {shots.length
            ? uiText('{0}/{1} 启用 · 本次 {2} 秒', enabledCount, shots.length, generationSeconds)
            : uiText('未添加镜头')}
        </span>
      </div>
      <div className="h3-shot-list">
        {shots.map((shot, index) => (
          <div
            className={`h3-shot-row${shot.enabled === false ? ' is-disabled' : ''}${draggedShotId === shot.id ? ' is-dragging' : ''}${dropShotId === shot.id && draggedShotId !== shot.id ? ' is-drop-target' : ''}`}
            key={shot.id}
            role="group"
            aria-label={uiText('镜头 {0}', index + 1)}
            onDragOverCapture={(event) => {
              if (!draggedShotId) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = disabled ? 'none' : 'move';
              if (!disabled) setDropShotId(shot.id);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                setDropShotId(undefined);
            }}
            onDropCapture={(event) => {
              if (!draggedShotId) return;
              // 在描述编辑器处理拖放之前接管排序，防止镜头标识被插入文本。
              event.preventDefault();
              event.stopPropagation();
              dropShot(shot.id);
            }}
          >
            <div className="h3-shot-times">
              <label className="h3-shot-duration">
                <ShotDuration
                  label={uiText('镜头 {0} 持续时间（秒）', index + 1)}
                  value={Math.round((shot.end - shot.start) * 100) / 100}
                  disabled={disabled}
                  onCommit={(duration) => apply(setToolShotDuration(shots, shot.id, duration))}
                />
                <span aria-hidden="true">s</span>
              </label>
              <button
                type="button"
                className="h3-shot-play"
                aria-label={uiText('播放镜头 {0}', index + 1)}
                disabled={!canPlay || shot.enabled === false}
                onClick={() => onPlay(shot)}
                title={uiText('在右侧视频预览中播放本镜头')}
              >
                <Play size={13} fill="currentColor" />
              </button>
            </div>
            <ToolVideoPromptInput
              label={uiText('镜头 {0} 描述', index + 1)}
              value={shot.text}
              onChange={(text) =>
                onChange(
                  shots.map((item) => (item.id === shot.id ? { ...item, text } : item)),
                  seconds,
                )
              }
              choices={choices}
              disabled={disabled}
              placeholder={uiText('景别、运镜、人物动作与表演，声音写在动作里；输入 @ 引用素材')}
              menuLabel={uiText('选择引用素材')}
              emptyHint={uiText('先选择参考素材，再输入 @ 引用')}
            />
            <div className="h3-shot-actions">
              <button
                type="button"
                role="switch"
                className="h3-shot-toggle"
                aria-label={uiText('镜头 {0} 启用', index + 1)}
                aria-checked={shot.enabled !== false}
                title={
                  shot.enabled === false
                    ? uiText('已停用：生成时跳过，点击启用')
                    : uiText('已启用：点击停用，本次生成将跳过此镜头')
                }
                disabled={disabled}
                onClick={() =>
                  onChange(
                    shots.map((item) =>
                      item.id === shot.id ? { ...item, enabled: item.enabled === false } : item,
                    ),
                    seconds,
                  )
                }
              >
                <span />
              </button>
              <button
                type="button"
                aria-label={uiText('编辑镜头 {0} 分镜图', index + 1)}
                disabled={disabled}
                onClick={() => onOpenStoryboard(shot)}
              >
                <ImagePlus size={14} />
              </button>
              <button
                type="button"
                className="h3-shot-drag"
                aria-label={uiText('拖动调整镜头 {0} 顺序', index + 1)}
                title={uiText('按住拖动排序，也可聚焦后使用上下方向键')}
                draggable={!disabled && shots.length > 1}
                disabled={disabled || shots.length < 2}
                onDragStart={(event) => {
                  if (disabled || shots.length < 2) {
                    event.preventDefault();
                    return;
                  }
                  setDraggedShotId(shot.id);
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-mk-h3-shot', shot.id);
                  const row = event.currentTarget.closest<HTMLElement>('.h3-shot-row');
                  if (row) event.dataTransfer.setDragImage(row, 24, 20);
                }}
                onDragEnd={finishDrag}
                onKeyDown={(event) => {
                  if (disabled || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                  event.preventDefault();
                  apply(moveBeat(shots, index, index + (event.key === 'ArrowUp' ? -1 : 1)));
                }}
              >
                <GripVertical size={14} />
              </button>
              <button
                type="button"
                aria-label={uiText('删除镜头 {0}', index + 1)}
                disabled={disabled}
                onClick={() => apply(normalizeBeats(shots.filter((item) => item.id !== shot.id)))}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** 键盘输入失焦时提交；悬停滚轮即时按 0.1 秒调整，不要求输入框获得焦点。 */
function ShotDuration({
  label,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);
  const latest = useRef({ value, draft, disabled, onCommit });
  latest.current = { value, draft, disabled, onCommit };

  function adjustDuration(step: number) {
    const current = latest.current;
    if (current.disabled) return;
    const entered = current.draft?.trim() ? Number(current.draft) : NaN;
    const base = Number.isFinite(entered) ? entered : current.value;
    const next = Math.max(0.5, Math.round((base + step) * 100) / 100);
    // 连续滚轮事件可能先于下一次渲染到达，先推进 ref，避免快速滚动时丢步进。
    latest.current = { ...current, value: next, draft: undefined };
    setDraft(undefined);
    if (next !== current.value || current.draft !== undefined) current.onCommit(next);
  }

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const target = input.closest<HTMLElement>('.h3-shot-duration') ?? input;
    function adjustOnWheel(event: WheelEvent) {
      if (latest.current.disabled || event.ctrlKey || event.metaKey || !event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      adjustDuration(event.deltaY < 0 ? 0.1 : -0.1);
    }
    // 悬停即可调整；非被动监听同时阻止数字框默认滚轮行为和编辑区滚动。
    target.addEventListener('wheel', adjustOnWheel, { passive: false });
    return () => target.removeEventListener('wheel', adjustOnWheel);
  }, []);
  function commit() {
    const current = latest.current;
    const entered = current.draft?.trim() ? Number(current.draft) : NaN;
    latest.current = { ...current, draft: undefined };
    setDraft(undefined);
    if (!current.disabled && Number.isFinite(entered) && entered >= 0.5) {
      latest.current.value = entered;
      current.onCommit(entered);
    }
  }
  return (
    <Input
      ref={inputRef}
      className="h-6 px-1 text-xs"
      aria-label={uiText(label)}
      title={uiText('悬停滚轮每格调整 0.1 秒；其他镜头保持各自时长，起止位置自动顺延')}
      type="number"
      min={0.5}
      step={0.1}
      inputMode="decimal"
      value={draft ?? value.toFixed(2)}
      disabled={disabled}
      onChange={(event) => {
        latest.current = { ...latest.current, draft: event.target.value };
        setDraft(event.target.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          adjustDuration(event.key === 'ArrowUp' ? 0.1 : -0.1);
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          latest.current = { ...latest.current, draft: undefined };
          setDraft(undefined);
        }
      }}
    />
  );
}
