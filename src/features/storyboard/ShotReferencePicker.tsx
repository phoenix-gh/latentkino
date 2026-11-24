/**
 * 选择分镜段参考素材：按素材列出可用图片版本，点选加入或移出，新选的排在末尾。
 * 也可以从其他分镜段的视频里截取一帧加入；截取过的画面和普通素材一起列出，便于移出或复用。
 */
import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import type { Workspace } from '../../shared/domain';
import { Button, MediaImage, Modal } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import type { BoardShot } from './types';
import { boardAssets, capturedFrames } from './board-view';
import { ShotFrameCapture } from './ShotFrameCapture';

export function ShotReferencePicker({
  workspace,
  shots,
  shot,
  onToggle,
  onCaptured,
  onSupplement,
  onClose,
}: {
  workspace: Workspace;
  shots: BoardShot[];
  shot: BoardShot;
  onToggle: (versionId: string) => void;
  onCaptured: (versionId: string) => Promise<void>;
  onSupplement: () => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const selected = shot.referenceVersionIds;

  // 已删除的素材只在当前分镜段仍引用时出现，避免误选。
  const assets = [...boardAssets(workspace), ...capturedFrames(workspace)].filter(
    (asset) =>
      (!asset.deletedAt ||
        selected.some(
          (id) =>
            workspace.assetVersions.some(
              (version) => version.id === id && version.assetId === asset.id,
            ) || id === asset.sourceAssetVersionId,
        )) &&
      asset.name.includes(search),
  );

  return (
    <Modal title={uiText('选择分镜引用素材')} wide onClose={onClose}>
      <ShotFrameCapture workspace={workspace} shots={shots} shot={shot} onCaptured={onCaptured} />
      <Input
        placeholder={uiText('搜索角色、场景或道具')}
        aria-label={uiText('搜索分镜素材')}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <div className="board-reference-picker">
        {assets.map((asset) => (
          <article key={asset.id}>
            <h3>
              {asset.name}{' '}
              <small>
                {asset.deletedAt
                  ? uiText('已删除 · 保留当前引用')
                  : asset.type === 'frame'
                    ? uiText('截取画面')
                    : asset.videoId
                      ? uiText('本集')
                      : uiText('共享')}
              </small>
            </h3>
            <div>
              {workspace.assetVersions
                .filter(
                  (version) =>
                    (version.assetId === asset.id || version.id === asset.sourceAssetVersionId) &&
                    (!asset.deletedAt || selected.includes(version.id)),
                )
                .map((version, index) => {
                  const order = selected.indexOf(version.id);
                  return (
                    <button
                      type="button"
                      key={version.id}
                      className={order >= 0 ? 'selected' : ''}
                      onClick={() => onToggle(version.id)}
                      aria-pressed={order >= 0}
                    >
                      <MediaImage fileId={version.fileId} alt={asset.name} />
                      <span>
                        v{index + 1}
                        {order >= 0 ? uiText(' · 图{0}', order + 1) : ''}
                      </span>
                    </button>
                  );
                })}
            </div>
          </article>
        ))}
        {!assets.length && <p className="muted">{uiText('没有匹配的素材。')}</p>}
      </div>
      <div className="modal-actions">
        <Button onClick={onSupplement}>{uiText('补充素材')}</Button>
        <Button primary onClick={onClose}>
          {uiText('完成选择')}
        </Button>
      </div>
    </Modal>
  );
}
