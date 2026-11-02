/**
 * 分镜段的镜头列表编辑器：动作说明按时间线拆成一行一个镜头。
 *
 * 左侧上下两个数字框是开始和结束时间，改动后由 shot-timeline 自动重排后面的镜头和总时长；
 * 右侧操作区（插入、删除、拖动排序）鼠标移上才显示，但始终占位，不改变布局；
 * 镜头文字支持 @ 引用，右键打开景别与运镜选择器插入到光标处。
 * 保存时写回原来的动作说明文字；音效和衔接是段落级的独立编辑器，放在列表下方。
 * 旧内容里的“剪辑保留”只作参考，不提供编辑，写回时原样保留。
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { GripVertical, Plus, Trash2 } from 'lucide-react';
import { confirmAction } from '../../renderer/dialogs';
import { ReferenceDescriptionEditor, type CaretAnchor } from '../assets/ReferenceDescriptionEditor';
import type { MentionChoice } from '../assets/reference-description';
import {
  formatTimelineSeconds,
  insertShotAfter,
  moveShot,
  parseTimeline,
  removeShot,
  serializeTimeline,
  setShotEnd,
  setShotStart,
  timelineSeconds,
  type Timeline,
} from './shot-timeline';
import { ShotTermPicker } from './ShotTermPicker';

/** 方向键调整时间的步长。 */
const TIME_STEP = 0.5;
/** 时间框有焦点时滚动鼠标滚轮，每格调整的秒数。 */
const WHEEL_STEP = 0.1;

export function ShotTimelineEditor({
  value,
  seconds,
  choices,
  disabled,
  onChange,
}: {
  value: string;
  seconds: number;
  choices: MentionChoice[];
  disabled: boolean;
  onChange: (patch: { motionIntent: string; seconds: number }) => void;
}) {
  const [timeline, setTimeline] = useState<Timeline>(() => parseTimeline(value, seconds));
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [picker, setPicker] = useState<CaretAnchor | null>(null);
  // 自己写回的文字不再重新解析，避免镜头 key 变化导致编辑器失焦。
  const lastWritten = useRef(value);
  const closePicker = useCallback(() => setPicker(null), []);

  useEffect(() => {
    if (value === lastWritten.current) return;
    lastWritten.current = value;
    setTimeline(parseTimeline(value, seconds));
  }, [value, seconds]);

  function apply(next: Timeline) {
    if (next === timeline) return;
    const motionIntent = serializeTimeline(next);
    lastWritten.current = motionIntent;
    setTimeline(next);
    onChange({ motionIntent, seconds: timelineSeconds(next) });
  }

  function changeText(index: number, text: string) {
    apply({
      ...timeline,
      shots: timeline.shots.map((shot, position) =>
        position === index ? { ...shot, text } : shot,
      ),
    });
  }

  function dropOn(index: number) {
    if (dragIndex !== null) apply(moveShot(timeline, dragIndex, index));
    setDragIndex(null);
    setDropIndex(null);
  }

  /** 有内容的镜头删除前弹窗确认；刚插入还没写内容的空镜头直接删除。 */
  async function confirmRemove(index: number) {
    const shot = timeline.shots[index];
    if (shot.text.trim()) {
      const confirmed = await confirmAction(`删除镜头 ${index + 1}？后面的镜头会前移。`, {
        title: '删除镜头',
        confirmLabel: '删除',
      });
      if (!confirmed) return;
    }
    apply(removeShot(timeline, index));
  }

  /** 拖动条也能用方向键上下移动，键盘可完成排序。 */
  function moveWithKeys(event: KeyboardEvent, index: number) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    apply(moveShot(timeline, index, index + (event.key === 'ArrowUp' ? -1 : 1)));
  }

  const count = timeline.shots.length;
  return (
    <div className="shot-timeline">
      <ol className="shot-timeline-list" aria-label="镜头列表">
        {timeline.shots.map((shot, index) => {
          const number = index + 1;
          return (
            <li
              key={shot.id}
              className={`shot-timeline-row${dropIndex === index && dragIndex !== index ? ' is-drop-target' : ''}${dragIndex === index ? ' is-dragging' : ''}`}
              aria-label={`镜头 ${number}`}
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
                  label={`镜头 ${number} 开始（秒）`}
                  value={shot.start}
                  disabled={disabled || index === 0}
                  title={
                    index === 0
                      ? '第一个镜头从 0 秒开始'
                      : '改开始时间会同时改上一个镜头的结束时间；有焦点时可用滚轮按 0.1 秒调整'
                  }
                  onCommit={(start) => apply(setShotStart(timeline, index, start))}
                />
                <TimeInput
                  label={`镜头 ${number} 结束（秒）`}
                  value={shot.end}
                  disabled={disabled}
                  title="改结束时间后，后面的镜头保持各自时长自动顺延；有焦点时可用滚轮按 0.1 秒调整"
                  onCommit={(end) => apply(setShotEnd(timeline, index, end))}
                />
              </div>
              <div className="shot-timeline-text">
                <ReferenceDescriptionEditor
                  label={`镜头 ${number} 画面`}
                  placeholder="景别、运镜，谁在哪里、怎么动、结果；右键插入景别和运镜"
                  emptyHint="先选择参考素材，再输入 @ 引用"
                  menuLabel="选择引用素材"
                  value={shot.text}
                  onChange={(text) => changeText(index, text)}
                  choices={choices}
                  disabled={disabled}
                  onContextMenu={setPicker}
                />
              </div>
              <div className="shot-timeline-actions">
                <button
                  type="button"
                  aria-label={`在镜头 ${number} 下方插入镜头`}
                  title="在下方插入一个 2 秒的镜头"
                  disabled={disabled}
                  onClick={() => apply(insertShotAfter(timeline, index))}
                >
                  <Plus size={14} />
                </button>
                <button
                  type="button"
                  aria-label={`删除镜头 ${number}`}
                  title={count > 1 ? '删除后，后面的镜头前移' : '至少保留一个镜头'}
                  disabled={disabled || count <= 1}
                  onClick={() => void confirmRemove(index)}
                >
                  <Trash2 size={14} />
                </button>
                <span
                  role="button"
                  tabIndex={disabled ? -1 : 0}
                  className="shot-timeline-drag"
                  aria-label={`拖动调整镜头 ${number} 顺序`}
                  title="按住上下拖动调整顺序，也可以用方向键"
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
      <SegmentFieldRow
        label="音效"
        placeholder="本段的音效，如：急刹车、咕咚"
        value={timeline.sfx}
        choices={choices}
        disabled={disabled}
        onChange={(sfx) => apply({ ...timeline, sfx })}
      />
      <SegmentFieldRow
        label="衔接"
        placeholder="与下一段如何衔接"
        value={timeline.transition}
        choices={choices}
        disabled={disabled}
        onChange={(transition) => apply({ ...timeline, transition })}
      />
      {picker && <ShotTermPicker anchor={picker} onClose={closePicker} />}
    </div>
  );
}

/** 段落级字段（音效、衔接）：与镜头行同样的布局，左侧显示字段名，文字支持 @ 引用。 */
function SegmentFieldRow({
  label,
  placeholder,
  value,
  choices,
  disabled,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  choices: MentionChoice[];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="shot-timeline-row shot-timeline-field">
      <span className="shot-timeline-field-label">{label}</span>
      <div className="shot-timeline-text">
        <ReferenceDescriptionEditor
          label={label}
          placeholder={placeholder}
          emptyHint="先选择参考素材，再输入 @ 引用"
          menuLabel="选择引用素材"
          value={value}
          onChange={onChange}
          choices={choices}
          disabled={disabled}
        />
      </div>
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
      aria-label={label}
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
