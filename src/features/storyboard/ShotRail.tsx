/** 分镜段列表：按文字展示分镜段、生成方式和制作状态，有分镜图时才显示缩略图；支持拖动排序。 */
import { useRef } from 'react';
import { Plus } from 'lucide-react';
import type { Workspace } from '../../shared/domain';
import { Button, MediaImage } from '../../renderer/ui';
import type { BoardShot } from './types';
import { shotThumbnail } from './board-view';
import { shotProductionStatus } from './board-production';
import { SHOT_MODE_LABELS, type ShotMode } from './shot-mode';

export function ShotRail({
  workspace,
  shots,
  selectedId,
  busy,
  modeOf,
  onSelect,
  onMove,
  onAdd,
}: {
  workspace: Workspace;
  shots: BoardShot[];
  selectedId?: string;
  busy: boolean;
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
          const thumbnail = shotThumbnail(workspace, shot);
          return (
            <button
              key={shot.id}
              type="button"
              className={`board-rail-item${shot.id === selectedId ? ' is-selected' : ''}`}
              disabled={busy}
              draggable={!busy}
              aria-label={`编辑分镜 ${index + 1}：${shot.title}`}
              aria-pressed={shot.id === selectedId}
              onDragStart={() => {
                draggingId.current = shot.id;
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                onMove(draggingId.current, index);
              }}
              onClick={() => onSelect(shot.id)}
            >
              <span className="board-rail-index">{String(index + 1).padStart(2, '0')}</span>
              <span className="board-rail-text">
                <strong>{shot.title || '未命名分镜段'}</strong>
                <small>
                  {shot.seconds} 秒 · {SHOT_MODE_LABELS[modeOf(shot)]}
                </small>
                <small
                  className="board-rail-status"
                  data-status={shotProductionStatus(workspace, shot.id)}
                >
                  {shotProductionStatus(workspace, shot.id)}
                </small>
              </span>
              {thumbnail && <MediaImage fileId={thumbnail.fileId} alt="" />}
            </button>
          );
        })}
      </div>
      <Button small disabled={busy} onClick={onAdd}>
        <Plus size={15} />
        添加分镜段
      </Button>
    </aside>
  );
}
