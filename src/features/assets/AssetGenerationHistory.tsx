import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { Check, Trash2, ZoomIn } from 'lucide-react';
import { toast } from 'sonner';
import { ASSET_TYPE_LABELS, assetSummary, isDesignAsset } from '../../shared/asset-content';
import { NO_COMPOSITION } from '../../shared/asset-template';
import type { Asset, AssetEditableContent, AssetVersion, Job } from '../../shared/domain';
import { Badge } from '../../components/ui/badge';
import { confirmAction } from '../../renderer/dialogs';
import { Button, Empty, MediaImage, Modal, unwrap } from '../../renderer/ui';
import './asset-generation-history.css';

type AssetGenerationHistoryProps = {
  asset: Asset;
  versions: AssetVersion[];
  jobs: Job[];
  onClose: () => void;
  onPreview: (version: AssetVersion) => void;
  onRefresh?: () => Promise<void>;
};

function HistoryField({ label, value }: { label: string; value?: string }) {
  return (
    <div className="asset-history-field">
      <dt>{uiText(label)}</dt>
      <dd>{value || uiText('未填写')}</dd>
    </div>
  );
}

function ContentSnapshot({ content }: { content: AssetEditableContent }) {
  return (
    <dl className="asset-history-snapshot-fields">
      <HistoryField label={uiText('名称')} value={content.name} />
      <HistoryField label={uiText('类型')} value={uiText(ASSET_TYPE_LABELS[content.type])} />
      <HistoryField label={uiText('简单描述')} value={assetSummary(content)} />
      <HistoryField label={uiText('画面描述')} value={content.design} />
      <HistoryField label={uiText('原始图片提示词')} value={content.prompt} />
      {isDesignAsset(content) && (
        <>
          <HistoryField
            label={uiText('美术设定模板版本')}
            value={content.templateSelections?.design ?? uiText('跟随项目默认，未单独选择模板版本')}
          />
          <HistoryField
            label={uiText('构图')}
            value={
              content.templateSelections?.composition === NO_COMPOSITION
                ? uiText('无')
                : (content.templateSelections?.composition ?? uiText('跟随创作方案默认'))
            }
          />
        </>
      )}
    </dl>
  );
}

/** 历史图片只展示当时保存的快照，不能用当前正式内容或最近编辑补齐旧记录。 */
export function AssetGenerationHistory({
  asset,
  versions,
  jobs,
  onClose,
  onPreview,
  onRefresh,
}: AssetGenerationHistoryProps) {
  const [busyId, setBusyId] = useState('');
  const historyVersions = [...versions]
    .reverse()
    .sort(
      (firstVersion, secondVersion) =>
        Date.parse(secondVersion.createdAt) - Date.parse(firstVersion.createdAt),
    );

  async function adoptVersion(version: AssetVersion) {
    setBusyId(version.id);
    try {
      await unwrap(
        window.studio.assets.adopt({
          assetId: asset.id,
          versionId: version.id,
          expectedRevision: asset.revision,
        }),
      );
      await onRefresh?.();
      toast.success(uiText('已采纳为正式素材。'), { duration: 3500 });
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyId('');
    }
  }

  async function deleteVersion(version: AssetVersion) {
    if (
      !(await confirmAction(uiText('删除这个历史版本？删除后无法恢复。'), {
        confirmLabel: uiText('删除'),
      }))
    )
      return;
    setBusyId(version.id);
    try {
      await unwrap(
        window.studio.assets.removeVersion({
          assetId: asset.id,
          versionId: version.id,
        }),
      );
      await onRefresh?.();
      toast.success(uiText('已删除历史版本。'), { duration: 3500 });
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyId('');
    }
  }

  return (
    <Modal title={uiText('生成历史 · {0}', asset.name)} drawer onClose={onClose}>
      <section
        className="asset-generation-history"
        aria-label={uiText('{0}的历史图片', asset.name)}
      >
        {historyVersions.length ? (
          <>
            <p className="asset-history-description">
              {uiText(
                '{0} 张图片，按时间从新到旧排列。点击缩略图可放大预览。',
                historyVersions.length,
              )}
            </p>
            {historyVersions.map((version, index) => {
              const sourceJob = jobs.find((job) => job.id === version.sourceJobId);
              const snapshot = sourceJob?.snapshot;
              const imageModel = snapshot?.imageApi?.modelName ?? snapshot?.imageApi?.model;
              const workflowName = snapshot?.workflow?.name;
              const serviceName =
                snapshot?.execution?.serviceName ?? snapshot?.imageApi?.providerName;
              return (
                <article className="asset-history-item" key={version.id}>
                  <div className="asset-history-summary">
                    <button
                      type="button"
                      className="asset-history-thumbnail"
                      aria-label={uiText('预览历史图片 {0}', index + 1)}
                      onClick={() => onPreview(version)}
                    >
                      <MediaImage
                        fileId={version.fileId}
                        alt={uiText('{0}的历史图片', asset.name)}
                      />
                      <span aria-hidden="true">
                        <ZoomIn size={16} />
                      </span>
                    </button>
                    <div className="asset-history-info">
                      <time dateTime={version.createdAt}>
                        {new Date(version.createdAt).toLocaleString(getInterfaceLanguage())}
                      </time>
                      <div className="asset-history-badges">
                        <Badge variant="secondary">
                          {version.sourceJobId ? uiText('生成图片') : uiText('导入图片')}
                        </Badge>
                        {asset.adoptedVersionId === version.id && (
                          <Badge variant="success">{uiText('已采纳')}</Badge>
                        )}
                      </div>
                      {asset.adoptedVersionId !== version.id && (
                        <div className="asset-history-actions">
                          <Button
                            small
                            primary
                            disabled={!!busyId}
                            onClick={() => void adoptVersion(version)}
                          >
                            <Check size={14} />
                            {uiText('采纳')}
                          </Button>
                          {version.assetId === asset.id && (
                            <Button
                              small
                              disabled={!!busyId}
                              onClick={() => void deleteVersion(version)}
                            >
                              <Trash2 size={14} />
                              {uiText('删除')}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <details className="asset-history-snapshot">
                    <summary>{uiText('生成快照')}</summary>
                    {version.contentSnapshot ? (
                      <ContentSnapshot content={version.contentSnapshot} />
                    ) : (
                      <p className="asset-history-missing-snapshot">
                        {uiText('此历史图片未保存完整素材快照。')}
                      </p>
                    )}
                    {snapshot && (
                      <dl className="asset-history-submission-fields">
                        {snapshot.prompt !== undefined && (
                          <HistoryField label={uiText('实际提交提示词')} value={snapshot.prompt} />
                        )}
                        {imageModel && (
                          <HistoryField label={uiText('图片模型')} value={imageModel} />
                        )}
                        {workflowName && (
                          <HistoryField label={uiText('工作流')} value={workflowName} />
                        )}
                        {serviceName && (
                          <HistoryField label={uiText('生成服务')} value={serviceName} />
                        )}
                        {snapshot.imageApi?.size && (
                          <HistoryField label={uiText('生成尺寸')} value={snapshot.imageApi.size} />
                        )}
                        {!snapshot.imageApi && snapshot.videoSpec && (
                          <HistoryField
                            label={uiText('生成尺寸')}
                            value={`${snapshot.videoSpec.width} × ${snapshot.videoSpec.height}`}
                          />
                        )}
                        {snapshot.seed !== undefined && (
                          <HistoryField label={uiText('种子')} value={String(snapshot.seed)} />
                        )}
                      </dl>
                    )}
                  </details>
                </article>
              );
            })}
          </>
        ) : (
          <Empty
            title={uiText('暂无历史图片')}
            description={uiText('成功生成或导入的图片会保存在这里。')}
          />
        )}
      </section>
    </Modal>
  );
}
