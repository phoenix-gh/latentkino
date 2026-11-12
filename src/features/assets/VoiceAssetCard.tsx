/**
 * 素材库里的音色卡片：波形缩略图、名称、时长与语言，可直接试听当前采用版本。
 */
import { useRef, useState } from 'react';
import { MoreHorizontal, Pause, Pencil, Play, Trash2 } from 'lucide-react';
import type { Asset, AssetVersion } from '../../shared/domain';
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
import { mediaUrl } from '../../renderer/ui';
import { VoiceWaveform, formatVoiceDuration } from './VoiceWaveform';

const LANGUAGE_LABELS: Record<string, string> = { zh: '中文', en: '英语', ja: '日语' };

export function VoiceAssetCard({
  asset,
  adoptedVersion,
  selected,
  busy,
  onEdit,
  onRemove,
}: {
  asset: Asset;
  adoptedVersion?: AssetVersion;
  selected: boolean;
  busy: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const [playing, setPlaying] = useState(false);
  const player = useRef<HTMLAudioElement>(null);

  function togglePlay() {
    const element = player.current;
    if (!element) return;
    if (playing) {
      element.pause();
      return;
    }
    element.currentTime = 0;
    void element.play();
    setPlaying(true);
  }

  return (
    <article className={cn('asset-card voice-asset-card', selected && 'is-selected')}>
      <button
        type="button"
        className="asset-art voice-asset-art"
        aria-label={`编辑素材 ${asset.name}`}
        aria-pressed={selected}
        onClick={onEdit}
      >
        {adoptedVersion ? (
          <VoiceWaveform fileId={adoptedVersion.fileId} />
        ) : (
          <span className="muted">还没有参考音频</span>
        )}
      </button>
      <div className="asset-card-body">
        <div className="section-heading">
          <h3 title={asset.description || asset.name}>{asset.name}</h3>
          <Badge variant="secondary" className="asset-card-type">
            音色
          </Badge>
        </div>
        <div className="voice-card-meta">
          <span>{formatVoiceDuration(adoptedVersion?.durationSeconds)}</span>
          {asset.voiceLanguage && (
            <span>{LANGUAGE_LABELS[asset.voiceLanguage] ?? asset.voiceLanguage}</span>
          )}
          {adoptedVersion && (
            <>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={playing ? `停止试听 ${asset.name}` : `试听 ${asset.name}`}
                onClick={togglePlay}
              >
                {playing ? <Pause /> : <Play />}
              </Button>
              <audio
                ref={player}
                src={mediaUrl(adoptedVersion.fileId)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
              />
            </>
          )}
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
                编辑音色
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem
                variant="destructive"
                disabled={busy}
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
