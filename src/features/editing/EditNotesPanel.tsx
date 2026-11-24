import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { ListStart, Sparkles } from 'lucide-react';
import type { Segment } from '../../shared/domain';
import type { EditNote, EditSource } from './types';

/** 拖动剪辑占位时 dataTransfer 里的类型，值为占位 id。 */
export const NOTE_DRAG_TYPE = 'application/x-mk-edit-note';

type Suggestion = EditNote['suggestions'][number];

/**
 * 剪辑素材栏的「剪辑占位」页：剪辑要点分析读出的占位（如冷开场），只是提醒设计里有这个环节。
 * 单击展开推荐素材，点推荐在素材监视器打开那一段（入出点已设好）；拖到 V1 创建占位块；
 * “按建议创建占位”把建议放片头、片尾的占位一次排到 V1 上。
 */
export function EditNotesPanel({
  notes,
  segments,
  sources,
  busy,
  analyzing,
  onAnalyze,
  onPlace,
  onOpenSuggestion,
}: {
  notes: EditNote[];
  segments: Segment[];
  sources: EditSource[];
  busy: boolean;
  analyzing: boolean;
  onAnalyze: () => void;
  onPlace: () => void;
  onOpenSuggestion: (note: EditNote, suggestion: Suggestion, source: EditSource) => void;
}) {
  const [expandedId, setExpandedId] = useState('');
  const groups = groupByKind(notes);
  const placeable = notes.some((note) => note.placement !== 'none');

  // 推荐的视频段当前采用的视频；还没采用时为 undefined，显示“未生成”。
  function adoptedSource(segmentId: string) {
    const segment = segments.find((item) => item.id === segmentId);
    if (!segment?.adoptedResultId) return undefined;
    return sources.find(
      (source) => source.segmentId === segmentId && source.resultId === segment.adoptedResultId,
    );
  }

  function renderSuggestion(note: EditNote, suggestion: Suggestion, index: number) {
    const segment = segments.find((item) => item.id === suggestion.segmentId);
    const source = adoptedSource(suggestion.segmentId);
    const range = uiText(
      '{0}–{1} 秒',
      (suggestion.inUs / 1e6).toFixed(2),
      (suggestion.outUs / 1e6).toFixed(2),
    );
    const label = `${segment?.title ?? uiText('已移除的段落')} · ${range}`;
    return (
      <button
        key={index}
        className="edit-note-suggestion"
        disabled={busy || !source}
        title={
          source ? uiText('在素材监视器打开这一段，入出点已设好') : uiText('这一段还没有采用的视频')
        }
        onClick={() => source && onOpenSuggestion(note, suggestion, source)}
      >
        {uiText(label)}
        {!source && <em>{uiText('未生成')}</em>}
      </button>
    );
  }

  function renderNote(note: EditNote, index: number) {
    const expanded = expandedId === note.id;
    return (
      <div key={note.id} className={`edit-note ${expanded ? 'expanded' : ''}`}>
        <button
          className="edit-note-card"
          disabled={busy}
          draggable={!busy}
          aria-expanded={expanded}
          aria-label={uiText('剪辑占位：{0} {1}', note.kind, note.title)}
          title={uiText('{0}\n单击查看推荐素材，拖到 V1 创建占位块', note.hint)}
          onDragStart={(event) => {
            event.dataTransfer.setData(NOTE_DRAG_TYPE, note.id);
            event.dataTransfer.effectAllowed = 'copy';
          }}
          onClick={() => setExpandedId(expanded ? '' : note.id)}
        >
          <span className="edit-note-head">
            <strong>
              {note.kind} {index + 1}
            </strong>
            <span>{uiText('约 {0} 秒', (note.durationUs / 1e6).toFixed(1))}</span>
          </span>
          <span className="edit-note-title">{note.title}</span>
          <span className="edit-note-hint">{note.hint}</span>
        </button>
        {expanded && (
          <div className="edit-note-suggestions">
            {note.suggestions.length ? (
              note.suggestions.map((suggestion, at) => renderSuggestion(note, suggestion, at))
            ) : (
              <span className="muted">{uiText('没有推荐素材，可以在视频页里自己挑一段')}</span>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="edit-note-library">
      <div className="edit-library-toolbar">
        <button
          className="edit-library-tool"
          disabled={busy && !analyzing}
          onClick={onAnalyze}
          title={
            analyzing
              ? uiText('取消正在进行的分析')
              : uiText('让模型读剧本，列出冷开场等需要剪辑处理的环节')
          }
        >
          <Sparkles size={13} />
          {analyzing ? uiText('分析中… 点击取消') : uiText('分析剧本')}
        </button>
        <button
          className="edit-library-tool"
          disabled={busy || !placeable}
          onClick={onPlace}
          title={uiText('把建议放片头、片尾的占位按顺序排到 V1 上（可撤销）')}
        >
          <ListStart size={13} />
          {uiText('按建议创建占位')}
        </button>
      </div>
      <div className="edit-source-list">
        {!notes.length && (
          <p className="muted">
            {uiText(
              '点“分析剧本”，列出剧本里设计的冷开场等剪辑环节。占位只是提醒，用不用、用哪段素材由你决定。',
            )}
          </p>
        )}
        {groups.map((group) => (
          <div key={group.kind} className="edit-note-group">
            <span className="edit-source-list-title edit-note-group-title">
              {group.kind} · {group.notes.length}
            </span>
            {group.notes.map((note, index) => renderNote(note, index))}
          </div>
        ))}
      </div>
    </div>
  );
}

// 按环节分组，组的顺序按第一次出现。
function groupByKind(notes: EditNote[]) {
  const groups: { kind: string; notes: EditNote[] }[] = [];
  for (const note of notes) {
    const group = groups.find((item) => item.kind === note.kind);
    if (group) group.notes.push(note);
    else groups.push({ kind: note.kind, notes: [note] });
  }
  return groups;
}
