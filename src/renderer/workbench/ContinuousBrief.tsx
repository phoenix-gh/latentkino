import { uiText } from '../i18n/text';
import { confirmAction } from '../dialogs';
import {
  canRetryImageDownload,
  ImageGenerationHint,
  useImageGenerationTarget,
} from '../../features/settings/ImageGenerationHint';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import React, { useEffect, useState } from 'react';
import type { Video, Workspace, Segment, Settings } from '../../shared/domain';
import { Button, Field, MediaImage, mediaUrl, Modal } from '../ui';
export function ContinuousBrief({
  workspace: w,
  settings,
  video,
  onChange,
  busy,
  onSave,
  onGenerate,
  onPick,
  onGenerateImage,
  imagePromptPending,
  onWriteImagePrompt,
  imagePrompt,
  onImagePromptChange,
  onImport,
  onPlan,
  planBlocked,
  draft,
  onSegmentChange,
  onSelectSegment,
  onSaveSegment,
  segmentDirty,
}: {
  workspace: Workspace;
  settings?: Settings;
  video: Video;
  onChange: (v: Video) => void;
  busy: boolean;
  onSave: () => void;
  onGenerate: () => void;
  onPick: () => void;
  onGenerateImage: (action: string) => void;
  imagePromptPending: boolean;
  onWriteImagePrompt: () => void;
  imagePrompt: string;
  onImagePromptChange: (value: string) => void;
  onImport: () => void;
  onPlan: () => void;
  planBlocked?: string;
  draft?: Segment;
  onSegmentChange: (s: Segment) => void;
  onSelectSegment: (s: Segment) => void;
  onSaveSegment: () => void;
  segmentDirty: boolean;
}) {
  const imageGeneration = useImageGenerationTarget(w.project, settings);
  const c = video.continuous ?? { firstMode: 'T2VA', motionIntent: '' },
    patch = (value: Partial<typeof c>) => onChange({ ...video, continuous: { ...c, ...value } }),
    frame = w.assetVersions.find((v) => v.id === c.firstFrameVersionId),
    asset = w.assets.find((a) => a.id === c.initialAssetId),
    imageJobs = w.jobs.filter((j) => j.assetId === asset?.id),
    versions = w.assetVersions.filter((v) => v.assetId === asset?.id);
  const imageActive = imageJobs.some(isJobFollowUpActive);
  const recoveryAvailable = imageJobs.some(canRetryImageDownload);
  const planned = w.segments.filter((s) => s.continuousPlanned),
    hasPlan = planned.length > 0,
    started =
      w.jobs.some((j) => w.segments.some((s) => s.id === j.segmentId)) ||
      w.segments.some((s) => s.adoptedResultId || s.continuationSource),
    stale = hasPlan && w.video.continuous?.planSource !== (c.motionIntent || video.brief);
  const [replan, setReplan] = useState(false);
  const requestPlan = () => (hasPlan ? setReplan(true) : onPlan());
  const [step, setStep] = useState(hasPlan ? 'segments' : c.motionIntent ? 'content' : 'idea'),
    [editingSegment, setEditingSegment] = useState<string>();
  useEffect(() => {
    if (w.video.continuous?.motionIntent)
      setStep((current) => (current === 'idea' ? 'content' : current));
  }, [w.video.continuous?.motionIntent]);
  useEffect(() => {
    if (hasPlan) setStep('segments');
  }, [hasPlan, w.video.continuous?.planSource, planned[0]?.id]);
  return (
    <div className="continuous-brief creative-development">
      {replan && (
        <Modal title={uiText('重新规划段落')} onClose={() => setReplan(false)}>
          <p>{uiText('将根据当前完整内容与目标时长，重新生成整套段落规划。')}</p>
          <p className="muted">
            {uiText(
              '新规划成功后替换当前段落，需重新制作和采用。原有生成结果保留在历史中，已有剪辑草稿不会被覆盖；规划失败时保留当前段落。',
            )}
          </p>
          <div className="modal-actions">
            <Button onClick={() => setReplan(false)}>{uiText('取消')}</Button>
            <Button
              primary
              disabled={busy || !!planBlocked}
              onClick={() => {
                setReplan(false);
                return onPlan();
              }}
            >
              {uiText('确认重新规划')}
            </Button>
          </div>
        </Modal>
      )}

      <details className="creative-step" open={step === 'idea'}>
        <summary
          onClick={(e) => {
            e.preventDefault();
            setStep(step === 'idea' ? '' : 'idea');
          }}
        >
          <span className="creative-step-number">01</span>
          <div>
            <h2>{uiText('原始创意')}</h2>
            <p>{video.brief || uiText('从一句想法开始')}</p>
          </div>
        </summary>
        <div className="creative-step-body">
          <Field label={uiText('文字创意')}>
            <Textarea
              rows={5}
              value={video.brief}
              placeholder={uiText('例如：清晨森林小路，镜头缓慢向前，薄雾流动')}
              onChange={(e) => onChange({ ...video, brief: e.target.value })}
            />
          </Field>
          <Button primary disabled={busy || !video.brief.trim()} onClick={onGenerate}>
            {uiText('润色展开')}
          </Button>
        </div>
      </details>
      <details className="creative-step" open={step === 'content'}>
        <summary
          onClick={(e) => {
            e.preventDefault();
            setStep(step === 'content' ? '' : 'content');
          }}
        >
          <span className="creative-step-number">02</span>
          <div>
            <h2>{uiText('完整内容')}</h2>
            <p>{c.motionIntent || uiText('将想法展开成连贯的画面、动作与运镜，也可以直接填写')}</p>
          </div>
        </summary>
        <div className="creative-step-body">
          <Field label={uiText('完整视频内容与运镜')}>
            <Textarea
              rows={10}
              value={c.motionIntent}
              onChange={(e) => patch({ motionIntent: e.target.value })}
              placeholder={uiText('描述整条视频的内容、动作进展与连续运镜。确认后在这里拆分段落。')}
            />
          </Field>
          <Field label={uiText('目标视频时长（秒，可选）')}>
            <Input
              type="number"
              min={1}
              value={c.targetSeconds ?? ''}
              onChange={(e) =>
                patch({ targetSeconds: e.target.value ? Number(e.target.value) : undefined })
              }
            />
          </Field>
          <p className="muted">{uiText('未填写时，由完整内容决定计划时长。')}</p>
          {planBlocked && (
            <p role="status" className="context-hint">
              {planBlocked}
            </p>
          )}
          <Button
            primary
            disabled={busy || !!planBlocked || !c.motionIntent.trim()}
            onClick={requestPlan}
          >
            {hasPlan ? uiText('重新规划') : uiText('拆分段落')}
          </Button>
        </div>
      </details>
      <details className="creative-step" open={step === 'segments'}>
        <summary
          onClick={(e) => {
            e.preventDefault();
            setStep(step === 'segments' ? '' : 'segments');
          }}
        >
          <span className="creative-step-number">03</span>
          <div>
            <h2>{uiText('段落规划')}</h2>
            <p>
              {hasPlan
                ? uiText(
                    '{0}{1} 段 · 预计 {2} 秒',
                    stale ? uiText('内容已修改，需核对 · ') : '',
                    planned.length,
                    planned.reduce((sum, s) => sum + s.plannedSeconds, 0).toFixed(1),
                  )
                : uiText('确认完整内容后，拆分为连续的生成段落')}
            </p>
          </div>
        </summary>
        <div className="creative-step-body">
          {!hasPlan ? (
            <p className="muted">{uiText('请先在“完整内容”中完成段落拆分。')}</p>
          ) : (
            <>
              {stale && (
                <p className="context-hint">
                  {uiText(
                    '完整内容已修改，段落规划需要更新。可调整段落，或根据最新完整内容重新规划。',
                  )}
                </p>
              )}
              <div className="row">
                <Button
                  disabled={busy || !!planBlocked || !c.motionIntent.trim()}
                  onClick={requestPlan}
                >
                  {uiText('重新规划')}
                </Button>
                <Button disabled={busy} onClick={() => setStep('content')}>
                  {uiText('修改完整内容')}
                </Button>
              </div>
              {planBlocked && (
                <p role="status" className="context-hint">
                  {planBlocked}
                </p>
              )}
              <div className="creative-segments">
                {planned.map((s) => (
                  <div className="creative-segment" key={s.id}>
                    <button
                      className="creative-segment-summary"
                      onClick={async () => {
                        if (
                          segmentDirty &&
                          draft?.id !== s.id &&
                          !(await confirmAction(uiText('放弃当前段落未保存修改？')))
                        )
                          return;
                        onSelectSegment(s);
                        setEditingSegment(editingSegment === s.id ? undefined : s.id);
                      }}
                    >
                      <span>{String(s.order + 1).padStart(2, '0')}</span>
                      <div>
                        <strong>{s.title}</strong>
                        <p>{s.description}</p>
                      </div>
                      <span>{uiText('{0} 秒', s.plannedSeconds)}</span>
                    </button>
                    {editingSegment === s.id && draft?.id === s.id && (
                      <div className="creative-segment-editor">
                        <Field label={uiText('段落名称')}>
                          <Input
                            value={draft.title}
                            onChange={(e) => onSegmentChange({ ...draft, title: e.target.value })}
                          />
                        </Field>
                        <Field label={uiText('段落内容')}>
                          <Textarea
                            rows={3}
                            value={draft.description}
                            onChange={(e) =>
                              onSegmentChange({ ...draft, description: e.target.value })
                            }
                          />
                        </Field>
                        <Field label={uiText('段落时长（秒）')}>
                          <Input
                            type="number"
                            min={0.1}
                            step={0.1}
                            value={draft.plannedSeconds}
                            onChange={(e) =>
                              onSegmentChange({ ...draft, plannedSeconds: Number(e.target.value) })
                            }
                          />
                        </Field>
                        <Button disabled={busy || !segmentDirty} onClick={onSaveSegment}>
                          {uiText('保存段落')}
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <p className="muted">{uiText('点击段落可调整内容与时长。')}</p>
            </>
          )}
        </div>
      </details>
      <details className="creative-optional">
        <summary>
          {uiText('添加起始图（可选）')}
          {frame ? uiText(' · 已选择') : ''}
        </summary>
        <label className="check-row">
          <input
            type="checkbox"
            checked={c.firstMode === 'I2VA'}
            onChange={(e) =>
              patch({
                firstMode: e.target.checked ? 'I2VA' : 'T2VA',
                firstFrameVersionId: e.target.checked ? c.firstFrameVersionId : undefined,
              })
            }
          />
          {uiText('使用起始图（可选）')}
        </label>
        <p className="muted">{uiText('不使用起始图时，从文字直接生成首段视频。')}</p>
        {c.firstMode === 'I2VA' && (
          <Card>
            <CardHeader>
              <CardTitle>{uiText('起始画面')}</CardTitle>
              <CardDescription>
                {uiText('选择已有图片，或生成一张作为首段起始帧。')}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="row">
                <Button onClick={onPick}>{uiText('使用已有图片')}</Button>
                <Button onClick={onImport}>{uiText('导入起始图')}</Button>
                <Button
                  disabled={busy && !imagePromptPending}
                  loading={imagePromptPending}
                  cancelable
                  onClick={onWriteImagePrompt}
                >
                  {imagePromptPending ? uiText('取消编写') : uiText('编写起始图提示词')}
                </Button>
              </div>
              {asset && (
                <>
                  <Field label={uiText('起始图最终提示词')}>
                    <Textarea
                      rows={5}
                      value={imagePrompt}
                      onChange={(e) => onImagePromptChange(e.target.value)}
                    />
                  </Field>
                  <ImageGenerationHint
                    project={w.project}
                    settings={imageGeneration.settings}
                    spec={video.spec}
                  />
                  <Button
                    loading={imageActive && !recoveryAvailable}
                    disabled={
                      busy || (!recoveryAvailable && (!asset.prompt || !imageGeneration.available))
                    }
                    onClick={() => onGenerateImage(recoveryAvailable ? 'recover' : 'generate')}
                  >
                    {recoveryAvailable ? uiText('重新下载图片') : uiText('生成起始图')}
                  </Button>
                </>
              )}
              {imageJobs
                .filter((j) => j.error)
                .map((j) => (
                  <p className="inline-error" key={j.id}>
                    {j.error}
                  </p>
                ))}
              <div className="continuous-images">
                {versions.map((v) => (
                  <button
                    key={v.id}
                    className={'image-choice ' + (c.firstFrameVersionId === v.id ? 'active' : '')}
                    onClick={() => patch({ firstFrameVersionId: v.id })}
                  >
                    <img src={mediaUrl(v.fileId)} alt={uiText('起始图候选')} />
                    <span>
                      {c.firstFrameVersionId === v.id ? uiText('当前起始图') : uiText('采用这张图')}
                    </span>
                  </button>
                ))}
              </div>
              {frame && (
                <MediaImage
                  fileId={frame.fileId}
                  alt={uiText('已选择的起始图')}
                  className="continuous-start-frame"
                />
              )}
            </CardContent>
          </Card>
        )}
      </details>
      <div className="creative-next">
        <Button
          primary
          disabled={
            busy ||
            !hasPlan ||
            (stale && !started) ||
            !video.brief.trim() ||
            (c.firstMode === 'I2VA' && !c.firstFrameVersionId)
          }
          onClick={onSave}
        >
          {uiText('确认并进入生成')}
        </Button>
      </div>
    </div>
  );
}
