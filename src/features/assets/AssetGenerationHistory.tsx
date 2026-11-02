import { ZoomIn } from 'lucide-react';
import { NO_COMPOSITION } from '../../shared/asset-template';
import type { Asset, AssetEditableContent, AssetVersion, Job } from '../../shared/domain';
import { assetSummary } from '../../shared/asset-content';
import { Badge } from '../../components/ui/badge';
import { Empty, MediaImage, Modal } from '../../renderer/ui';
import './asset-generation-history.css';

type AssetGenerationHistoryProps = {
  asset: Asset;
  versions: AssetVersion[];
  jobs: Job[];
  onClose: () => void;
  onPreview: (version: AssetVersion) => void;
};

const ASSET_TYPE_LABELS: Record<Asset['type'], string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
  frame: '镜头画面',
};

function HistoryField({ label, value }: { label: string; value?: string }) {
  return (
    <div className="asset-history-field">
      <dt>{label}</dt>
      <dd>{value || '未填写'}</dd>
    </div>
  );
}

function ContentSnapshot({ content }: { content: AssetEditableContent }) {
  return (
    <dl className="asset-history-snapshot-fields">
      <HistoryField label="名称" value={content.name} />
      <HistoryField label="类型" value={ASSET_TYPE_LABELS[content.type]} />
      <HistoryField label="简单描述" value={assetSummary(content)} />
      <HistoryField label="画面描述" value={content.design} />
      <HistoryField label="原始图片提示词" value={content.prompt} />
      <HistoryField
        label="提示词使用方式"
        value={
          content.promptFormat === 'complete'
            ? '完整画面要求，按正文生成'
            : '主体描述，附加默认展示要求'
        }
      />
      <HistoryField
        label="美术设定模板版本"
        value={content.templateSelections?.design ?? '跟随项目默认，未单独选择模板版本'}
      />
      <HistoryField
        label="构图"
        value={
          content.templateSelections?.composition === NO_COMPOSITION
            ? '无'
            : (content.templateSelections?.composition ?? '跟随创作方案默认')
        }
      />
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
}: AssetGenerationHistoryProps) {
  const historyVersions = [...versions]
    .reverse()
    .sort(
      (firstVersion, secondVersion) =>
        Date.parse(secondVersion.createdAt) - Date.parse(firstVersion.createdAt),
    );

  return (
    <Modal title={`生成历史 · ${asset.name}`} drawer onClose={onClose}>
      <section className="asset-generation-history" aria-label={`${asset.name}的历史图片`}>
        {historyVersions.length ? (
          <>
            <p className="asset-history-description">
              {historyVersions.length} 张图片，按时间从新到旧排列。点击缩略图可放大预览。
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
                      aria-label={`预览历史图片 ${index + 1}`}
                      onClick={() => onPreview(version)}
                    >
                      <MediaImage fileId={version.fileId} alt={`${asset.name}的历史图片`} />
                      <span aria-hidden="true">
                        <ZoomIn size={16} />
                      </span>
                    </button>
                    <div className="asset-history-info">
                      <time dateTime={version.createdAt}>
                        {new Date(version.createdAt).toLocaleString()}
                      </time>
                      <div className="asset-history-badges">
                        <Badge variant="secondary">
                          {version.sourceJobId ? '生成图片' : '导入图片'}
                        </Badge>
                        {asset.adoptedVersionId === version.id && (
                          <Badge variant="success">已采纳</Badge>
                        )}
                      </div>
                    </div>
                  </div>
                  <details className="asset-history-snapshot">
                    <summary>生成快照</summary>
                    {version.contentSnapshot ? (
                      <ContentSnapshot content={version.contentSnapshot} />
                    ) : (
                      <p className="asset-history-missing-snapshot">
                        此历史图片未保存完整素材快照。
                      </p>
                    )}
                    {snapshot && (
                      <dl className="asset-history-submission-fields">
                        {snapshot.prompt !== undefined && (
                          <HistoryField label="实际提交提示词" value={snapshot.prompt} />
                        )}
                        {imageModel && <HistoryField label="图片模型" value={imageModel} />}
                        {workflowName && <HistoryField label="工作流" value={workflowName} />}
                        {serviceName && <HistoryField label="生成服务" value={serviceName} />}
                        {snapshot.imageApi?.size && (
                          <HistoryField label="生成尺寸" value={snapshot.imageApi.size} />
                        )}
                        {!snapshot.imageApi && snapshot.videoSpec && (
                          <HistoryField
                            label="生成尺寸"
                            value={`${snapshot.videoSpec.width} × ${snapshot.videoSpec.height}`}
                          />
                        )}
                        {snapshot.seed !== undefined && (
                          <HistoryField label="种子" value={String(snapshot.seed)} />
                        )}
                      </dl>
                    )}
                  </details>
                </article>
              );
            })}
          </>
        ) : (
          <Empty title="暂无历史图片" description="成功生成或导入的图片会保存在这里。" />
        )}
      </section>
    </Modal>
  );
}
