/**
 * 关键帧的图片来源：从本集已有的截取画面和素材图片中选一张，或从已采用的视频里截一帧。
 * 选中或截取后由调用方把它加入关键帧并采用；图片本身仍留在原素材里，不会被移动。
 */
import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import type { Workspace } from '../../shared/domain';
import { MediaImage, Modal } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import type { BoardShot } from './types';
import { keyframeSourceAssets } from './board-view';
import { ShotFrameCapture } from './ShotFrameCapture';

export type KeyframeSource = 'assets' | 'capture';

export function KeyframeSourcePicker({
  workspace,
  shots,
  shot,
  source,
  shotNumber,
  beatId,
  onPick,
  onClose,
}: {
  workspace: Workspace;
  shots: BoardShot[];
  shot: BoardShot;
  source: KeyframeSource;
  shotNumber: number;
  beatId: string;
  /** 选中或截取到的图片版本；调用方加入关键帧并采用，完成后关闭。 */
  onPick: (versionId: string) => Promise<void>;
  onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const assets = keyframeSourceAssets(workspace, shot, beatId).filter((asset) =>
    asset.name.includes(search),
  );

  if (source === 'capture')
    return (
      <Modal title={uiText('截取视频画面 · Shot {0} 关键帧', shotNumber)} wide onClose={onClose}>
        <ShotFrameCapture
          workspace={workspace}
          shots={shots}
          shot={shot}
          purpose="keyframe"
          onCaptured={onPick}
        />
      </Modal>
    );

  return (
    <Modal title={uiText('从素材选择 · Shot {0} 关键帧', shotNumber)} wide onClose={onClose}>
      <Input
        placeholder={uiText('搜索截取画面、角色、场景或道具')}
        aria-label={uiText('搜索关键帧图片')}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <div className="board-reference-picker">
        {assets.map((asset) => (
          <article key={asset.id}>
            <h3>
              {asset.name}{' '}
              <small>
                {asset.type === 'frame'
                  ? uiText('本集画面')
                  : asset.videoId
                    ? uiText('本集')
                    : uiText('共享')}
              </small>
            </h3>
            <div>
              {workspace.assetVersions
                .filter(
                  (version) =>
                    version.assetId === asset.id || version.id === asset.sourceAssetVersionId,
                )
                .map((version, index) => (
                  <button
                    type="button"
                    key={version.id}
                    aria-label={uiText('选择 {0} v{1} 作为关键帧', asset.name, index + 1)}
                    onClick={() => void onPick(version.id)}
                  >
                    <MediaImage fileId={version.fileId} alt={asset.name} />
                    <span>v{index + 1}</span>
                  </button>
                ))}
            </div>
          </article>
        ))}
        {!assets.length && <p className="muted">{uiText('没有可用的图片。')}</p>}
      </div>
    </Modal>
  );
}
