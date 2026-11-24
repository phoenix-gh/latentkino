import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { TimeRangeBar } from './TimeRangeBar';
import { MIN_SUBTITLE_US, type EditSubtitle, type TranslationTrack } from './subtitles';
import { SubtitleStyleFields } from './SubtitleStyleFields';
import type { SubtitleStyle, SubtitleStyleScope } from './subtitle-style';
import { publishLanguageLabel } from '../../shared/cover/publish';

// 每秒超过这么多个词，观众（尤其是学英语的观众）读不完，提示偏快。
const FAST_WORDS_PER_SECOND = 3;

function SubtitleTextField({
  label,
  text,
  draft,
  onDraft,
  onCommit,
  busy,
  field,
}: {
  label: string;
  text: string;
  draft: string;
  onDraft: (draft: string) => void;
  onCommit: (text: string) => void;
  busy: boolean;
  field?: React.Ref<HTMLTextAreaElement>;
}) {
  function commitText() {
    const trimmed = draft.trim();
    if (!trimmed) onDraft(text);
    else if (trimmed !== text) onCommit(trimmed);
  }
  return (
    <textarea
      ref={field}
      className="subtitle-text"
      aria-label={label}
      rows={2}
      maxLength={500}
      disabled={busy}
      value={draft}
      onChange={(event) => onDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          event.currentTarget.blur();
        }
        if (event.key === 'Escape') onDraft(text);
      }}
      onBlur={commitText}
    />
  );
}

/**
 * 属性面板里的字幕：上面是按成片里的样子显示的文字（深色底、白色粗体描边、居中），
 * 下面一行是词数和语速，然后是外观（本视频默认或只改这条）和显示时间条。
 * 文字在回车或失去焦点时提交，Shift+回车换行；一次修改只占一步撤销。
 */
export function SubtitleProperties({
  subtitle,
  focusText = false,
  onTextFocused,
  busy,
  playheadUs,
  trackStyle,
  translationTrack,
  onChange,
  scope,
  onScopeChange,
  onStyleChange,
  onRemove,
}: {
  subtitle: EditSubtitle;
  /** 手动新增时直接选中文字；完成后清除请求，避免编辑中反复抢焦点。 */
  focusText?: boolean;
  onTextFocused?: () => void;
  busy: boolean;
  playheadUs?: number;
  trackStyle?: SubtitleStyle;
  translationTrack?: TranslationTrack;
  onChange: (patch: Partial<EditSubtitle>) => void;
  scope: SubtitleStyleScope;
  onScopeChange: (scope: SubtitleStyleScope) => void;
  onStyleChange: (style: SubtitleStyle | undefined) => void;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState(subtitle.text);
  const field = useRef<HTMLTextAreaElement>(null);
  // 撤销、重做或重新识别后文字变了，草稿跟着更新。
  useEffect(() => setDraft(subtitle.text), [subtitle.text]);
  useEffect(() => {
    if (!focusText) return;
    field.current?.focus();
    field.current?.select();
    onTextFocused?.();
  }, [focusText, onTextFocused]);

  // 语速按正在编辑的文字算，改字时立刻看到变化。
  const words = draft.trim() ? draft.trim().split(/\s+/).length : 0;
  const seconds = (subtitle.endUs - subtitle.startUs) / 1e6;
  const wordsPerSecond = seconds > 0 ? words / seconds : 0;
  const fast = wordsPerSecond > FAST_WORDS_PER_SECOND;

  return (
    <div className="graphic-editor subtitle-editor">
      <SubtitleTextField
        field={field}
        label={
          subtitle.track === 'translation' && translationTrack
            ? uiText('字幕译文（{0}）', uiText(publishLanguageLabel(translationTrack.language)))
            : uiText('字幕文字')
        }
        text={subtitle.text}
        draft={draft}
        onDraft={setDraft}
        onCommit={(text) => onChange({ text })}
        busy={busy}
      />
      <div className={`subtitle-pace ${fast ? 'fast' : ''}`}>
        <span>{uiText('{0} 词', words)}</span>
        <span>{uiText('每秒 {0} 词', wordsPerSecond.toFixed(1))}</span>
        {fast && (
          <strong
            title={uiText(
              '每秒超过 {0} 个词不容易读完，可以拉长显示时间或拆成两条',
              FAST_WORDS_PER_SECOND,
            )}
          >
            {uiText('偏快')}
          </strong>
        )}
      </div>
      <SubtitleStyleFields
        subtitle={subtitle}
        trackDefault={trackStyle}
        bilingual={!!translationTrack}
        busy={busy}
        scope={scope}
        onScopeChange={onScopeChange}
        onStyleChange={onStyleChange}
      />
      <TimeRangeBar
        startUs={subtitle.startUs}
        endUs={subtitle.endUs}
        playheadUs={playheadUs}
        disabled={busy}
        labelPrefix={uiText('字幕')}
        hint={uiText('也可以在时间轴上拖动字幕块，或拉伸两端调整时间')}
        canUse={(range) => range.endUs - range.startUs >= MIN_SUBTITLE_US}
        onChange={(range) => onChange(range)}
      />
      <button type="button" className="graphic-remove" disabled={busy} onClick={onRemove}>
        <Trash2 size={13} aria-hidden="true" />
        {uiText('删除字幕')}
      </button>
    </div>
  );
}
