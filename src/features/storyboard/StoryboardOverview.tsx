/** 分镜总览：一行一个分镜段，便于通读整个故事的内容、素材、生成方式和制作进度。 */
import { Plus } from 'lucide-react';
import type { Workspace } from '../../shared/domain';
import { Button, MediaImage } from '../../renderer/ui';
import type { BoardShot } from './types';
import { boardReferences, shotImageStatus, shotPreview } from './board-view';
import { shotProductionStatus } from './board-production';
import { shotTextForModel } from './shot-text';
import { SHOT_MODE_LABELS, type ShotMode } from './shot-mode';

export function StoryboardOverview({
  workspace,
  shots,
  busy,
  structuralBusy,
  modeOf,
  onSelect,
  onAdd,
}: {
  workspace: Workspace;
  shots: BoardShot[];
  busy: boolean;
  structuralBusy: boolean;
  modeOf: (shot: BoardShot) => ShotMode;
  onSelect: (shotId: string) => void;
  onAdd: () => void;
}) {
  return (
    <div className="board-overview">
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>分镜段</th>
            <th>画面</th>
            <th>参考素材</th>
            <th>生成方式</th>
            <th>分镜图</th>
            <th>视频</th>
          </tr>
        </thead>
        <tbody>
          {shots.map((shot, index) => {
            const thumbnail = shotPreview(workspace, shot);
            return (
              <tr key={shot.id}>
                <td className="board-overview-index">{String(index + 1).padStart(2, '0')}</td>
                <td>
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    aria-label={`编辑分镜 ${index + 1}：${shot.title}`}
                    onClick={() => onSelect(shot.id)}
                  >
                    {shot.title || '未命名分镜段'}
                    {shot.roll === 'b-roll' && <span className="board-roll-tag">B-roll</span>}
                  </button>
                  <small>{shot.seconds} 秒</small>
                </td>
                <td className="board-overview-text">
                  {shotTextForModel(shot.description, shot.referenceVersionIds, false) || (
                    <span className="muted">未填写</span>
                  )}
                </td>
                <td>
                  <div className="board-overview-references">
                    {boardReferences(workspace, shot).map((reference) => (
                      <MediaImage
                        key={reference.versionId}
                        fileId={reference.version?.fileId}
                        alt={reference.asset?.name ?? '素材已不可用'}
                      />
                    ))}
                  </div>
                </td>
                <td>{SHOT_MODE_LABELS[modeOf(shot)]}</td>
                <td>
                  {thumbnail ? (
                    <MediaImage
                      className="board-overview-image"
                      fileId={thumbnail.fileId}
                      alt={shot.title}
                    />
                  ) : (
                    <span className="muted">{shotImageStatus(workspace, shot)}</span>
                  )}
                </td>
                <td>{shotProductionStatus(workspace, shot.id)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <Button small disabled={busy || structuralBusy} onClick={onAdd}>
        <Plus size={15} />
        添加分镜段
      </Button>
    </div>
  );
}
