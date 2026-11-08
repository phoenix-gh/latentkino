/** 分镜段列表：按文字展示分镜段、生成方式和制作状态，有分镜图时才显示缩略图；支持拖动排序。 */
import { useRef } from 'react';
import { Plus } from 'lucide-react';
import type { Workspace } from '../../shared/domain';
import { Button, MediaImage } from '../../renderer/ui';
import type { BoardShot } from './types';
import { shotImageJobActive, shotPreview } from './board-view';
import { shotProductionStatus } from './board-production';
import { SHOT_MODE_LABELS, type ShotMode } from './shot-mode';

export function ShotRail({
  workspace,
  shots,
  selectedId,
  busy,
  reorderBusy,
  shotPending,
  modeOf,
  onSelect,
  onMove,
  onAdd,
}: {
  workspace: Workspace;
  shots: BoardShot[];
  selectedId?: string;
  busy: boolean;
  reorderBusy: boolean;
  shotPending: Record<string, string>;
  modeOf: (shot: BoardShot) => ShotMode;
  onSelect: (shotId: string) => void;
  onMove: (shotId: string, order: number) => void;
  onAdd: () => void;
}) {
  const draggingId = useRef('');
  const totalSeconds = shots.reduce((sum, shot) => sum + shot.seconds, 0);

  return (
    <aside className="board-rail" aria-label="分镜段列表">
      <div className="board-rail-heading">
        <strong>分镜段</strong>
        <span className="muted">
          {shots.length} 个 · {totalSeconds} 秒
        </span>
      </div>
      <div className="board-rail-list">
        {shots.map((shot, index) => {
          const thumbnail = shotPreview(workspace, shot);
          return (
            <button
              key={shot.id}
              type="button"
              className={`board-rail-item${shot.id === selectedId ? ' is-selected' : ''}`}
              disabled={busy}
              draggable={!reorderBusy}
              aria-label={`编辑分镜 ${index + 1}：${shot.title}`}
              aria-pressed={shot.id === selectedId}
              onDragStart={() => {
                draggingId.current = shot.id;
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                if (!reorderBusy) onMove(draggingId.current, index);
              }}
              onClick={() => onSelect(shot.id)}
            >
              <span className="board-rail-index">{String(index + 1).padStart(2, '0')}</span>
              <span className="board-rail-text">
                <span className="board-rail-title">
                  <strong>{shot.title || '未命名分镜段'}</strong>
                  {shot.roll === 'b-roll' && <span className="board-roll-tag">B-roll</span>}
                </span>
                <small>
                  {shot.seconds} 秒 · {SHOT_MODE_LABELS[modeOf(shot)]}
                </small>
                <small
                  className="board-rail-status"
                  data-status={shotProductionStatus(workspace, shot.id)}
                >
                  {shotPending[shot.id]
                    ? '处理中…'
                    : shotImageJobActive(workspace, shot)
                      ? '生成中'
                      : shotProductionStatus(workspace, shot.id)}
                </small>
              </span>
              {thumbnail && <MediaImage fileId={thumbnail.fileId} alt="" />}
            </button>
          );
        })}
      </div>
      <Button small disabled={reorderBusy} onClick={onAdd}>
        <Plus size={15} />
        添加分镜段
      </Button>
    </aside>
  );
}
