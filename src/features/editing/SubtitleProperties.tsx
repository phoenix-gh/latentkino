import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '../../renderer/ui';
import { PropertyFact, PropertySection, SecondsField } from './PropertyFields';
import { MIN_SUBTITLE_US, type EditSubtitle } from './subtitles';

/**
 * 属性面板里的字幕：文字和显示时间。文字在失去焦点时提交，一次修改只占一步撤销；
 * 时间显示到 0.01 秒，开始、结束之间不能短于最短显示时长。
 */
export function SubtitleProperties({
  subtitle,
  busy,
  onChange,
  onRemove,
}: {
  subtitle: EditSubtitle;
  busy: boolean;
  onChange: (patch: Partial<EditSubtitle>) => void;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState(subtitle.text);

  function commitText() {
    const text = draft.trim();
    if (!text) {
      setDraft(subtitle.text);
      return;
    }
    if (text !== subtitle.text) onChange({ text });
  }

  return (
    <>
      <PropertySection title="文字">
        <textarea
          aria-label="字幕文字"
          rows={3}
          disabled={busy}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitText}
        />
      </PropertySection>
      <PropertySection title="显示时间">
        <div className="edit-property-grid">
          <SecondsField
            label="开始（秒）"
            ariaLabel="字幕开始时间（秒）"
            valueUs={subtitle.startUs}
            disabled={busy}
            onCommit={(startUs) => {
              if (subtitle.endUs - startUs < MIN_SUBTITLE_US) return false;
              onChange({ startUs });
            }}
          />
          <SecondsField
            label="结束（秒）"
            ariaLabel="字幕结束时间（秒）"
            valueUs={subtitle.endUs}
            disabled={busy}
            onCommit={(endUs) => {
              if (endUs - subtitle.startUs < MIN_SUBTITLE_US) return false;
              onChange({ endUs });
            }}
          />
        </div>
        <PropertyFact
          label="显示时长"
          value={`${((subtitle.endUs - subtitle.startUs) / 1e6).toFixed(2)} 秒`}
        />
        <p className="muted">也可以在时间轴上拖动字幕块，或拉伸两端调整时间。</p>
      </PropertySection>
      <div className="edit-property-actions">
        <Button small disabled={busy} onClick={onRemove}>
          <Trash2 size={14} />
          删除字幕
        </Button>
      </div>
    </>
  );
}
