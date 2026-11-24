/**
 * 右栏：分镜段的制作。以标签页切换“视频”和可选的“分镜图”，可收起成窄条专心编写内容。
 */
import { uiText } from '../../renderer/i18n/text';
import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight, History } from 'lucide-react';
import type { Workspace } from '../../shared/domain';
import { Button, MediaImage } from '../../renderer/ui';
import { Badge } from '../../components/ui/badge';
import type { BoardShot } from './types';
import { shotImageStatus, shotPreview } from './board-view';
import { shotProductionStatus } from './board-production';

export type ProductionTab = 'video' | 'image';

export function ShotProductionPanel({
  workspace,
  shot,
  tab,
  collapsed,
  onTabChange,
  onToggle,
  video,
  image,
  onHistory,
  historyDisabled,
}: {
  workspace: Workspace;
  shot: BoardShot;
  tab: ProductionTab;
  collapsed: boolean;
  onTabChange: (tab: ProductionTab) => void;
  onToggle: () => void;
  video: ReactNode;
  image: ReactNode;
  onHistory: () => void;
  historyDisabled: boolean;
}) {
  const videoStatus = shotProductionStatus(workspace, shot.id);
  const imageStatus = shotImageStatus(workspace, shot);

  if (collapsed) {
    const thumbnail = shotPreview(workspace, shot);
    return (
      <aside className="board-production is-collapsed" aria-label={uiText('分镜段制作')}>
        <button
          type="button"
          aria-label={uiText('展开制作栏')}
          title={uiText('展开制作栏')}
          onClick={onToggle}
        >
          <ChevronLeft size={16} />
          {thumbnail && <MediaImage fileId={thumbnail.fileId} alt="" />}
          <span className="board-production-collapsed-label">
            {uiText('视频 ·')} {uiText(videoStatus)}
          </span>
        </button>
      </aside>
    );
  }

  return (
    <aside className="board-production" aria-label={uiText('分镜段制作')}>
      <div className="board-production-heading">
        <div className="board-production-tabs" role="tablist" aria-label={uiText('制作内容')}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'video'}
            onClick={() => onTabChange('video')}
          >
            {uiText('视频')}
            <Badge variant={statusVariant(videoStatus)}>{uiText(videoStatus)}</Badge>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'image'}
            onClick={() => onTabChange('image')}
            title={
              shot.imageNeedsReview
                ? uiText('分镜段内容或参考素材已变化，已采用的宫格故事板需要重新核对。')
                : undefined
            }
          >
            {uiText('分镜图')}
            <Badge variant={imageStatus === '需复核' ? 'warning' : 'outline'}>
              {imageStatus === '待生成' ? uiText('可选') : uiText(imageStatus)}
            </Badge>
          </button>
        </div>
        {tab === 'video' && (
          <Button
            small
            aria-label={uiText('生成历史')}
            title={uiText('生成历史')}
            disabled={historyDisabled}
            onClick={onHistory}
          >
            <History size={16} />
          </Button>
        )}
        <Button
          small
          aria-label={uiText('收起制作栏')}
          title={uiText('收起制作栏')}
          onClick={onToggle}
        >
          <ChevronRight size={16} />
        </Button>
      </div>
      {tab === 'video' ? video : image}
    </aside>
  );
}

function statusVariant(status: string) {
  if (status === '已采用') return 'success';
  if (status === '内容已改') return 'warning';
  return 'secondary';
}
