/**
 * 分镜段的镜头列表编辑器：一行一个镜头，可挂一张关键帧（ADR-0006）。
 *
 * 左侧上下两个数字框是开始和结束时间，改动后由 shot-beats 自动重排后面的镜头和总时长；
 * 时间框下方的小播放按钮让右侧视频预览只播放这个镜头的时间区间；本段还没有视频时不可用。
 * 有关键帧的镜头在时间和文字之间显示缩略图，点缩略图在右侧分镜图栏编辑它，没有关键帧的行不留空位；
 * 声音直接写在镜头文字的动作里；右侧操作区（插入、关键帧、删除、拖动排序）鼠标移上才显示，但始终占位。
 * 镜头文字里右键打开景别与运镜选择器，顶部是关键帧操作；行内其他位置右键只显示关键帧操作。
 * 关键帧的添加、移除和首帧标记是服务端操作，交给父组件执行；时间和文字改动通过 onChange 保存。
 * 环境声和衔接是段落级的独立编辑器，放在列表下方。
 */
import { uiText } from '../../renderer/i18n/text';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { GripVertical, ImageMinus, ImagePlus, Play, Plus, Trash2 } from 'lucide-react';
import { confirmAction } from '../../renderer/dialogs';
import { MediaImage } from '../../renderer/ui';
import { ReferenceDescriptionEditor, type CaretAnchor } from '../assets/ReferenceDescriptionEditor';
import type { MentionChoice } from '../assets/reference-description';
import {
  beatsSeconds,
  formatTimelineSeconds,
  insertBeatAfter,
  moveBeat,
  removeBeat,
  setBeatEnd,
  setBeatStart,
} from './shot-beats';
import { ShotTermPicker, type ShotAction } from './ShotTermPicker';
import { ActionMenu } from '../../components/action-menu/ActionMenu';
import type { ShotBeat } from './types';

/** 方向键调整时间的步长。 */
const TIME_STEP = 0.5;
/** 时间框有焦点时滚动鼠标滚轮，每格调整的秒数。 */
const WHEEL_STEP = 0.1;

export type KeyframeAction = 'add' | 'remove' | 'first-frame-on' | 'first-frame-off';

export type KeyframeThumbnail = {
  fileId?: string;
  status: string;
};

type ActionMenu = { beatIndex: number; left: number; top: number };
type TermPicker = { beatIndex: number; anchor: CaretAnchor };

export function ShotTimelineEditor({
  beats,
  transition,
  ambience,
  choices,
  disabled,
  aspectRatio,
  selectedBeatId,
  keyframeThumbnail,
  canPlay,
  onMentionOpen,
  onChange,
  onSelectKeyframe,
  onKeyframeAction,
  onPlay,
}: {
  beats: ShotBeat[];
  transition: string;
  ambience: string;
  choices: MentionChoice[];
  disabled: boolean;
  /** 缩略图按画幅比例显示，如 “16:9”。 */
  aspectRatio: string;
  /** 右侧分镜图栏正在编辑的关键帧所属镜头。 */
  selectedBeatId?: string;
  keyframeThumbnail: (beat: ShotBeat) => KeyframeThumbnail | undefined;
  /** 本段已有视频可以预览时，镜头才能单独播放。 */
  canPlay: boolean;
  /** 双击文字里的素材标签查看大图，参数是素材版本 id。 */
  onMentionOpen: (versionId: string) => void;
  onChange: (patch: {
    shots?: ShotBeat[];
    seconds?: number;
    transition?: string;
    ambience?: string;
  }) => void;
  onSelectKeyframe: (beatId: string) => void;
  onKeyframeAction: (beatId: string, action: KeyframeAction) => void;
  /** 在右侧视频预览里播放这个镜头的时间区间。 */
  onPlay: (beat: ShotBeat) => void;
}) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [picker, setPicker] = useState<TermPicker | null>(null);
  const [menu, setMenu] = useState<ActionMenu | null>(null);
  const closePicker = useCallback(() => setPicker(null), []);
  const closeMenu = useCallback(() => setMenu(null), []);

  function apply(next: ShotBeat[]) {
    if (next === beats) return;
    onChange({ shots: next, seconds: beatsSeconds(next) });
  }

  function changeBeat(index: number, patch: Partial<ShotBeat>) {
    apply(beats.map((beat, position) => (position === index ? { ...beat, ...patch } : beat)));
  }

  function dropOn(index: number) {
    if (dragIndex !== null) apply(moveBeat(beats, dragIndex, index));
    setDragIndex(null);
    setDropIndex(null);
  }

  /** 有内容的镜头删除前弹窗确认；刚插入还没写内容的空镜头直接删除。 */
  async function confirmRemove(index: number) {
    const beat = beats[index];
    if (beat.text.trim() || beat.keyframe) {
      const confirmed = await confirmAction(uiText('删除镜头 {0}？后面的镜头会前移。', index + 1), {
        title: uiText('删除镜头'),
        confirmLabel: uiText('删除'),
      });
      if (!confirmed) return;
    }
    apply(removeBeat(beats, index));
  }

  /** 拖动条也能用方向键上下移动，键盘可完成排序。 */
  function moveWithKeys(event: KeyboardEvent, index: number) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    apply(moveBeat(beats, index, index + (event.key === 'ArrowUp' ? -1 : 1)));
  }

  /** 关键帧操作：添加或移除；第一个镜头另有设为或取消首帧。 */
  function keyframeActions(index: number): ShotAction[] {
    const beat = beats[index];
    const run = (action: KeyframeAction) => () => onKeyframeAction(beat.id, action);
    if (!beat.keyframe) return [{ label: uiText('添加关键帧'), onSelect: run('add') }];
    const actions: ShotAction[] = [{ label: uiText('移除关键帧'), onSelect: run('remove') }];
    if (index === 0)
      actions.push(
        beat.keyframe.isFirstFrame
          ? { label: uiText('取消首帧'), onSelect: run('first-frame-off') }
          : { label: uiText('设为首帧'), onSelect: run('first-frame-on') },
      );
    return actions;
  }

  function openMenu(event: React.MouseEvent, index: number) {
    // 镜头文字和音效编辑器内的右键由编辑器自己处理（景别与运镜选择器）。
    if ((event.target as HTMLElement).closest('.reference-description-editor')) return;
    if (disabled) return;
    event.preventDefault();
    setPicker(null);
    setMenu({ beatIndex: index, left: event.clientX, top: event.clientY });
  }

  const count = beats.length;
  return (
    <div className="shot-timeline">
      <ol className="shot-timeline-list" aria-label={uiText('镜头列表')}>
        {beats.map((beat, index) => {
          const number = index + 1;
          const thumbnail = beat.keyframe ? keyframeThumbnail(beat) : undefined;
          const rowClass = [
            'shot-timeline-row',
            beat.keyframe ? 'has-keyframe' : '',
            beat.id === selectedBeatId ? 'is-selected' : '',
            dropIndex === index && dragIndex !== index ? 'is-drop-target' : '',
            dragIndex === index ? 'is-dragging' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <li
              key={beat.id}
              className={rowClass}
              aria-label={uiText('镜头 {0}', number)}
              onContextMenu={(event) => openMenu(event, index)}
              onDragOver={(event) => {
                if (dragIndex === null) return;
                event.preventDefault();
                setDropIndex(index);
              }}
              onDrop={(event) => {
                event.preventDefault();
                dropOn(index);
              }}
            >
              <div className="shot-timeline-times">
                <TimeInput
                  label={uiText('镜头 {0} 开始（秒）', number)}
                  value={beat.start}
                  disabled={disabled || index === 0}
                  title={
                    index === 0
                      ? uiText('第一个镜头从 0 秒开始')
                      : uiText(
                          '改开始时间会同时改上一个镜头的结束时间；有焦点时可用滚轮按 0.1 秒调整',
                        )
                  }
                  onCommit={(start) => apply(setBeatStart(beats, index, start))}
                />
                <TimeInput
                  label={uiText('镜头 {0} 结束（秒）', number)}
                  value={beat.end}
                  disabled={disabled}
                  title={uiText(
                    '改结束时间后，后面的镜头保持各自时长自动顺延；有焦点时可用滚轮按 0.1 秒调整',
                  )}
                  onCommit={(end) => apply(setBeatEnd(beats, index, end))}
                />
                <button
                  type="button"
                  className="shot-timeline-play"
                  aria-label={uiText('播放镜头 {0}', number)}
                  title={canPlay ? uiText('在视频预览里播放这个镜头') : uiText('本段还没有视频')}
                  disabled={!canPlay}
                  onClick={() => onPlay(beat)}
                >
                  <Play size={12} fill="currentColor" />
                </button>
              </div>
              {beat.keyframe && (
                <button
                  type="button"
                  className="shot-timeline-keyframe"
                  style={{ aspectRatio: aspectRatio.replace(':', '/') }}
                  aria-label={uiText('编辑 Shot {0} 关键帧', number)}
                  aria-pressed={beat.id === selectedBeatId}
                  title={uiText('在右侧分镜图栏编辑这个关键帧')}
                  onClick={() => onSelectKeyframe(beat.id)}
                >
                  <MediaImage fileId={thumbnail?.fileId} alt={uiText('Shot {0} 关键帧', number)} />
                  <span className="shot-timeline-keyframe-badges">
                    {beat.keyframe.isFirstFrame && <span>{uiText('首帧')}</span>}
                    {thumbnail && <span>{uiText(thumbnail.status)}</span>}
                  </span>
                </button>
              )}
              <div className="shot-timeline-text">
                <ReferenceDescriptionEditor
                  label={uiText('镜头 {0} 画面', number)}
                  placeholder={uiText(
                    '景别、运镜，谁在哪里、怎么动、结果，声音写在动作里；右键插入景别和运镜',
                  )}
                  emptyHint={uiText('先选择参考素材，再输入 @ 引用')}
                  menuLabel={uiText('选择引用素材')}
                  value={beat.text}
                  onChange={(text) => changeBeat(index, { text })}
                  choices={choices}
                  onMentionOpen={onMentionOpen}
                  disabled={disabled}
                  onContextMenu={(anchor) => {
                    setMenu(null);
                    setPicker({ beatIndex: index, anchor });
                  }}
                />
              </div>
              <div className="shot-timeline-actions">
                <button
                  type="button"
                  aria-label={uiText('在镜头 {0} 下方插入镜头', number)}
                  title={uiText('在下方插入一个 2 秒的镜头')}
                  disabled={disabled}
                  onClick={() => apply(insertBeatAfter(beats, index, () => crypto.randomUUID()))}
                >
                  <Plus size={14} />
                </button>
                <button
                  type="button"
                  aria-label={
                    beat.keyframe
                      ? uiText('移除 Shot {0} 关键帧', number)
                      : uiText('为 Shot {0} 添加关键帧', number)
                  }
                  title={beat.keyframe ? uiText('移除关键帧') : uiText('添加关键帧图片')}
                  disabled={disabled}
                  onClick={() => onKeyframeAction(beat.id, beat.keyframe ? 'remove' : 'add')}
                >
                  {beat.keyframe ? <ImageMinus size={14} /> : <ImagePlus size={14} />}
                </button>
                <button
                  type="button"
                  aria-label={uiText('删除镜头 {0}', number)}
                  title={count > 1 ? uiText('删除后，后面的镜头前移') : uiText('至少保留一个镜头')}
                  disabled={disabled || count <= 1}
                  onClick={() => void confirmRemove(index)}
                >
                  <Trash2 size={14} />
                </button>
                <span
                  role="button"
                  tabIndex={disabled ? -1 : 0}
                  className="shot-timeline-drag"
                  aria-label={uiText('拖动调整镜头 {0} 顺序', number)}
                  title={uiText('按住上下拖动调整顺序，也可以用方向键')}
                  draggable={!disabled && count > 1}
                  onKeyDown={(event) => !disabled && moveWithKeys(event, index)}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', String(index));
                    // 拖动影像按按下时鼠标在整行里的位置对齐，影像和原来的行重合，
                    // 不会因为拖动条在最右侧而整行偏到鼠标右边。
                    const row = event.currentTarget.closest('li');
                    if (row) {
                      const rect = row.getBoundingClientRect();
                      event.dataTransfer.setDragImage(
                        row,
                        event.clientX - rect.left,
                        event.clientY - rect.top,
                      );
                    }
                    setDragIndex(index);
                  }}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setDropIndex(null);
                  }}
                >
                  <GripVertical size={16} />
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="shot-timeline-row shot-timeline-field">
        <span className="shot-timeline-field-label">{uiText('环境声')}</span>
        <div className="shot-timeline-text">
          <ReferenceDescriptionEditor
            label={uiText('环境声')}
            placeholder={uiText('整段持续的环境声，如：林间鸟鸣，风吹树叶沙沙作响')}
            emptyHint={uiText('先选择参考素材，再输入 @ 引用')}
            menuLabel={uiText('选择引用素材')}
            value={ambience}
            onChange={(value) => onChange({ ambience: value })}
            choices={choices}
            onMentionOpen={onMentionOpen}
            disabled={disabled}
          />
        </div>
      </div>
      <div className="shot-timeline-row shot-timeline-field">
        <span className="shot-timeline-field-label">{uiText('衔接')}</span>
        <div className="shot-timeline-text">
          <ReferenceDescriptionEditor
            label={uiText('衔接')}
            placeholder={uiText('与下一段如何衔接，只给分镜看，不进入视频提示词')}
            emptyHint={uiText('先选择参考素材，再输入 @ 引用')}
            menuLabel={uiText('选择引用素材')}
            value={transition}
            onChange={(value) => onChange({ transition: value })}
            choices={choices}
            onMentionOpen={onMentionOpen}
            disabled={disabled}
          />
        </div>
      </div>
      {picker && (
        <ShotTermPicker
          anchor={picker.anchor}
          actions={beats[picker.beatIndex] ? keyframeActions(picker.beatIndex) : []}
          onClose={closePicker}
        />
      )}
      {menu && beats[menu.beatIndex] && (
        <ActionMenu
          left={menu.left}
          top={menu.top}
          label={uiText('Shot {0} 操作', menu.beatIndex + 1)}
          actions={keyframeActions(menu.beatIndex)}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}

/**
 * 时间输入：输入时只改草稿，失焦或回车才提交，避免“1”到“12”之间的中间值触发重排；
 * 方向键按 0.5 秒直接调整；有焦点时滚动鼠标滚轮按 0.1 秒调整，向上滚增加。
 */
function TimeInput({
  label,
  value,
  disabled,
  title,
  onCommit,
}: {
  label: string;
  value: number;
  disabled: boolean;
  title: string;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // 滚轮监听只注册一次，最新的值和提交函数从 ref 读取。
  const latest = useRef({ value, onCommit });
  latest.current = { value, onCommit };
  const shown = draft ?? formatTimelineSeconds(value);

  // React 的 onWheel 是被动监听，无法阻止页面滚动，所以直接注册非被动监听。
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    function adjustOnWheel(event: WheelEvent) {
      if (document.activeElement !== input || input!.disabled || !event.deltaY) return;
      event.preventDefault();
      setDraft(null);
      const step = event.deltaY < 0 ? WHEEL_STEP : -WHEEL_STEP;
      latest.current.onCommit(Math.round((latest.current.value + step) * 10) / 10);
    }
    input.addEventListener('wheel', adjustOnWheel, { passive: false });
    return () => input.removeEventListener('wheel', adjustOnWheel);
  }, []);

  function commit() {
    if (draft === null) return;
    const parsed = Number(draft.trim().replace(/s$/i, ''));
    setDraft(null);
    if (draft.trim() && Number.isFinite(parsed)) onCommit(parsed);
  }

  return (
    <input
      ref={inputRef}
      className="shot-timeline-time"
      aria-label={uiText(label)}
      title={title}
      inputMode="decimal"
      value={shown}
      disabled={disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          setDraft(null);
          onCommit(value + (event.key === 'ArrowUp' ? TIME_STEP : -TIME_STEP));
        } else if (event.key === 'Escape') setDraft(null);
      }}
    />
  );
}
