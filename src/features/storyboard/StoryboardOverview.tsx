/** 分镜总览：一行一个分镜段，便于通读整个故事的内容、素材、生成方式和制作进度。 */
import { uiText } from '../../renderer/i18n/text';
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
            <th>{uiText('分镜段')}</th>
            <th>{uiText('画面')}</th>
            <th>{uiText('参考素材')}</th>
            <th>{uiText('生成方式')}</th>
            <th>{uiText('分镜图')}</th>
            <th>{uiText('视频')}</th>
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
                    aria-label={uiText('编辑分镜 {0}：{1}', index + 1, shot.title)}
                    onClick={() => onSelect(shot.id)}
                  >
                    {shot.title || uiText('未命名分镜段')}
                    {shot.roll === 'b-roll' && <span className="board-roll-tag">B-roll</span>}
                  </button>
                  <small>{uiText('{0} 秒', shot.seconds)}</small>
                </td>
                <td className="board-overview-text">
                  {shotTextForModel(shot.description, shot.referenceVersionIds, false) || (
                    <span className="muted">{uiText('未填写')}</span>
                  )}
                </td>
                <td>
                  <div className="board-overview-references">
                    {boardReferences(workspace, shot).map((reference) => (
                      <MediaImage
                        key={reference.versionId}
                        fileId={reference.version?.fileId}
                        alt={reference.asset?.name ?? uiText('素材已不可用')}
                      />
                    ))}
                  </div>
                </td>
                <td>{uiText(SHOT_MODE_LABELS[modeOf(shot)])}</td>
                <td>
                  {thumbnail ? (
                    <MediaImage
                      className="board-overview-image"
                      fileId={thumbnail.fileId}
                      alt={shot.title}
                    />
                  ) : (
                    <span className="muted">{uiText(shotImageStatus(workspace, shot))}</span>
                  )}
                </td>
                <td>{uiText(shotProductionStatus(workspace, shot.id))}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <Button small disabled={busy || structuralBusy} onClick={onAdd}>
        <Plus size={15} />
        {uiText('添加分镜段')}
      </Button>
    </div>
  );
}
