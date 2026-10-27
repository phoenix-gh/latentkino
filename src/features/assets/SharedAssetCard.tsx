import { History, MoreHorizontal, Pencil, Sparkles, Trash2, Upload } from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { cn } from '../../lib/utils';
import { MediaImage, STATUS } from '../../renderer/ui';
import { assetSummary } from '../../shared/asset-content';
import type { Asset, AssetVersion, Job } from '../../shared/domain';

const TYPE_LABELS = { character: '角色', scene: '场景', prop: '道具', frame: '镜头画面' };

type SharedAssetCardProps = {
  asset: Asset;
  cover?: AssetVersion;
  activeJob?: Job;
  selected: boolean;
  busy: boolean;
  hasHistory: boolean;
  onEdit: () => void;
  onImport: () => void;
  onGenerate: () => void;
  onHistory: () => void;
  onRemove: () => void;
};

/** 总览和编辑侧栏共用完整画面，次要操作独立于图片按钮，避免嵌套按钮及误选。 */
export function SharedAssetCard({
  asset,
  cover,
  activeJob,
  selected,
  busy,
  hasHistory,
  onEdit,
  onImport,
  onGenerate,
  onHistory,
  onRemove,
}: SharedAssetCardProps) {
  return (
    <article className={cn('asset-card', selected && 'is-selected')}>
      <button
        type="button"
        className="asset-art"
        aria-label={`编辑素材 ${asset.name}`}
        aria-pressed={selected}
        onClick={onEdit}
      >
        <MediaImage fileId={cover?.fileId} alt={asset.name} />
        {activeJob && (
          <Badge variant="secondary" className="version-tag asset-card-status">
            {STATUS[activeJob.status]}
          </Badge>
        )}
      </button>
      <div className="asset-card-body">
        <div className="section-heading">
          <h3 title={assetSummary(asset) || asset.name}>{asset.name}</h3>
          <Badge variant="secondary" className="asset-card-type">
            {TYPE_LABELS[asset.type]}
          </Badge>
        </div>
      </div>
      <div className="asset-card-menu">
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={busy}
            render={
              <Button
                variant="outline"
                size="icon-sm"
                className="asset-card-menu-button"
                aria-label={`素材操作 ${asset.name}`}
                title="素材操作"
              />
            }
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>
              <DropdownMenuItem onSelect={onEdit}>
                <Pencil />
                编辑素材
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy} onSelect={onImport}>
                <Upload />
                导入图片
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy || !!activeJob} onSelect={onGenerate}>
                <Sparkles />
                {activeJob ? '生成中' : '生成参考图'}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!hasHistory} onSelect={onHistory}>
                <History />
                生成历史
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem
                variant="destructive"
                disabled={busy || !!activeJob}
                aria-label={`删除资产 ${asset.name}`}
                onSelect={onRemove}
              >
                <Trash2 />
                删除素材
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </article>
  );
}
