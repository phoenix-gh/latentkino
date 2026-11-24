import { uiText } from '../../renderer/i18n/text';
import {
  assetSummary,
  assetSummaryFields,
  changeAssetType,
  normalizeAssetContent,
} from '../../shared/asset-content';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Textarea } from '../../components/ui/textarea';
import React from 'react';
import { Plus, Sparkles, Trash2 } from 'lucide-react';
import { Button, Field } from '../../renderer/ui';
import type { Stage, Video, VideoResolution } from '../../shared/domain';
import {
  COMMON_VIDEO_ASPECT_RATIOS,
  videoSpecWithAspectRatio,
} from '../../shared/video-aspect-ratio';
import { VIDEO_RESOLUTIONS, videoResolution } from '../../shared/video-resolution';
import './creative-composer.css';

/** 生成时只能选直接出片的档位；1080p 及以上由放大工作流从原始视频得到。 */
const GENERATION_RESOLUTIONS = VIDEO_RESOLUTIONS.filter((item) => item.generation);
export function StageEditor({
  stage,
  text,
  onChange,
  video,
  onVideoChange,
  ratioLocked = false,
  onGenerate,
  generateDisabled = false,
  streaming = false,
  streamingRef,
  onCancelGenerate,
}: {
  stage: Stage;
  text: string;
  onChange: (text: string) => void;
  video: Video;
  onVideoChange: (video: Video) => void;
  ratioLocked?: boolean;
  /** 创意与脚本页：在创意描述框右下角生成故事脚本。 */
  onGenerate?: () => void;
  generateDisabled?: boolean;
  /** 正在流式生成脚本；生成期间的输出框交给 streamingRef，由它直接追加文字。 */
  streaming?: boolean;
  streamingRef?: React.Ref<HTMLTextAreaElement>;
  onCancelGenerate?: () => void;
}) {
  const briefId = React.useId();
  let data: any[] = [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) data = parsed;
  } catch {}
  const change = (index: number, patch: any) =>
    onChange(
      JSON.stringify(
        data.map((row, indexInList) => {
          const updated = indexInList === index ? { ...row, ...patch } : row;
          return stage === 'assets' ? normalizeAssetContent(updated) : updated;
        }),
        null,
        2,
      ),
    );
  /** 时长留空即“自动”：不固定目标时长，由剧本按剧情需要决定。 */
  function changeTargetSeconds(value: string) {
    const targetSeconds = value.trim() ? Number(value) : 'auto';
    onVideoChange({ ...video, spec: { ...video.spec, targetSeconds } });
  }
  if (stage === 'script')
    return (
      // 创意与脚本同页编辑：宽屏左右并排，窄屏上下排列。
      <div className="creative-script">
        <section className="panel stage-editor creative-brief" aria-label={uiText('创意')}>
          <h2>{uiText('创意')}</h2>
          <Field label={uiText('视频名称')}>
            <Input
              value={video.title}
              onChange={(e) => onVideoChange({ ...video, title: e.target.value })}
            />
          </Field>
          {/* 创意描述与时长、比例、帧率、生成脚本放在同一个输入区，与其他提示词输入框一致。 */}
          <fieldset className="creative-composer">
            <label className="creative-composer-label" htmlFor={briefId}>
              {uiText('创意描述')}
            </label>
            <Textarea
              id={briefId}
              className="creative-input"
              value={video.brief}
              onChange={(e) => onVideoChange({ ...video, brief: e.target.value })}
              placeholder={uiText(
                '描述想讲述的故事、情绪或画面，例如：一个女孩推开木门，发现门后是一片发光的森林。',
              )}
            />
            <div className="creative-composer-toolbar">
              <div className="creative-spec-fields">
                <Field label={uiText('时长')}>
                  <Input
                    aria-label={uiText('时长（秒）')}
                    title={uiText('留空为自动：不固定时长，由 AI 按剧情需要决定')}
                    type="number"
                    min={1}
                    max={3600}
                    placeholder={uiText('自动')}
                    value={video.spec.targetSeconds === 'auto' ? '' : video.spec.targetSeconds}
                    onChange={(e) => changeTargetSeconds(e.target.value)}
                  />
                </Field>
                <Field label={uiText('比例')}>
                  <NativeSelect
                    aria-label={uiText('视频比例')}
                    value={video.spec.aspectRatio}
                    selectedLabel={video.spec.aspectRatio}
                    disabled={ratioLocked}
                    title={ratioLocked ? uiText('项目已锁定画面比例。') : undefined}
                    onChange={(event) =>
                      onVideoChange({
                        ...video,
                        spec: videoSpecWithAspectRatio(video.spec, event.target.value),
                      })
                    }
                  >
                    {[...new Set([video.spec.aspectRatio, ...COMMON_VIDEO_ASPECT_RATIOS])].map(
                      (ratio) => (
                        <option key={ratio} value={ratio}>
                          {ratio}
                          {ratio === '16:9'
                            ? uiText(' 横屏')
                            : ratio === '9:16'
                              ? uiText(' 竖屏')
                              : ratio === '1:1'
                                ? uiText(' 方形')
                                : ''}
                        </option>
                      ),
                    )}
                  </NativeSelect>
                </Field>
                <Field label={uiText('分辨率')}>
                  <NativeSelect
                    aria-label={uiText('生成分辨率')}
                    title={uiText(
                      '生成视频时提交给工作流的分辨率档位；1080p 及以上需要从生成的视频放大得到',
                    )}
                    value={videoResolution(video.spec)}
                    onChange={(event) =>
                      onVideoChange({
                        ...video,
                        spec: { ...video.spec, resolution: event.target.value as VideoResolution },
                      })
                    }
                  >
                    {GENERATION_RESOLUTIONS.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
                <Field label={uiText('帧率')}>
                  <Input
                    type="number"
                    min={1}
                    max={120}
                    value={video.spec.fps}
                    onChange={(e) =>
                      onVideoChange({
                        ...video,
                        spec: { ...video.spec, fps: Number(e.target.value) },
                      })
                    }
                  />
                </Field>
              </div>
              {onGenerate && (
                <Button
                  primary
                  small
                  className="creative-composer-generate"
                  loading={streaming}
                  cancelable={streaming}
                  disabled={!streaming && generateDisabled}
                  title={
                    streaming
                      ? uiText('停止生成，脚本保持生成前的内容')
                      : uiText('根据创意描述生成故事脚本')
                  }
                  onClick={streaming ? onCancelGenerate : onGenerate}
                >
                  {!streaming && <Sparkles size={15} />}
                  {streaming ? uiText('取消生成') : uiText('LLM 生成')}
                </Button>
              )}
            </div>
          </fieldset>
        </section>
        <section className="panel stage-editor creative-story flex flex-col">
          <div className="creative-story-heading">
            <h2>{uiText('故事脚本')}</h2>
            <p
              className="muted"
              title={uiText('编辑故事内容、节奏和需要由模型生成的声音描述，确认后进入素材准备。')}
            >
              {uiText('编辑故事内容、节奏和需要由模型生成的声音描述，确认后进入素材准备。')}
            </p>
          </div>
          {/* 生成期间换成只读输出框，新文字直接追加到末尾，不由 React 整段赋值；
              取消后回到原来的脚本，完成后显示保存的完整脚本。 */}
          {streaming ? (
            <Textarea
              key="streaming"
              ref={streamingRef}
              aria-label={uiText('故事脚本')}
              className="script-input flex-1 text-base leading-loose md:text-base"
              defaultValue=""
              readOnly
              aria-busy
              placeholder={uiText('正在生成脚本…')}
            />
          ) : (
            <Textarea
              key="script"
              aria-label={uiText('故事脚本')}
              className="script-input flex-1 text-base leading-loose md:text-base"
              value={text}
              onChange={(e) => onChange(e.target.value)}
              placeholder={uiText('可以直接编写脚本，也可以点击左侧创意描述框里的「LLM 生成」。')}
            />
          )}
        </section>
      </div>
    );
  if (stage === 'storyboard')
    return (
      <section className="panel stage-editor">
        <div className="section-heading">
          <h2>{uiText('分镜设计')}</h2>
          <Button
            small
            onClick={() =>
              onChange(
                JSON.stringify(
                  [
                    ...data,
                    { title: uiText('镜头 {0}', data.length + 1), description: '', seconds: 5 },
                  ],
                  null,
                  2,
                ),
              )
            }
          >
            <Plus size={15} />
            {uiText('添加镜头')}
          </Button>
        </div>
        {!data.length && (
          <p className="muted">{uiText('点击「LLM 生成」规划分镜，或手动添加镜头。')}</p>
        )}
        {data.map((shot, i) => (
          <article className="shot-editor" key={i}>
            <div className="shot-editor-heading">
              <span className="step-number">{i + 1}</span>
              <Input
                aria-label={uiText('镜头 {0} 名称', i + 1)}
                value={shot.title ?? ''}
                onChange={(e) => change(i, { title: e.target.value })}
              />
              <label>
                {uiText('时长')}{' '}
                <Input
                  aria-label={uiText('镜头 {0} 时长', i + 1)}
                  type="number"
                  min={1}
                  value={shot.seconds ?? 5}
                  onChange={(e) => change(i, { seconds: Number(e.target.value) })}
                />{' '}
                {uiText('秒')}
              </label>
              <button
                className="icon-button"
                aria-label={uiText('移除镜头 {0}', i + 1)}
                onClick={() =>
                  onChange(
                    JSON.stringify(
                      data.filter((_, j) => i !== j),
                      null,
                      2,
                    ),
                  )
                }
              >
                <Trash2 size={16} />
              </button>
            </div>
            <Textarea
              aria-label={uiText('镜头 {0} 描述', i + 1)}
              rows={3}
              value={shot.description ?? ''}
              onChange={(e) => change(i, { description: e.target.value })}
            />
          </article>
        ))}
        <p className="muted">
          {uiText(
            '预计 {0} 秒。超过工作流单次上限的镜头会在生成方案中拆分。',
            data.reduce((sum, row) => sum + Number(row.seconds ?? 0), 0),
          )}
        </p>
      </section>
    );
  return (
    <section className="panel stage-editor">
      <div className="section-heading">
        <h2>{uiText('素材方案')}</h2>
        <Button
          small
          onClick={() =>
            onChange(
              JSON.stringify(
                [...data, { name: '', type: 'character', brief: '', prompt: '' }],
                null,
                2,
              ),
            )
          }
        >
          <Plus size={15} />
          {uiText('添加素材')}
        </Button>
      </div>
      {!data.length && (
        <p className="muted">
          {uiText('可根据分镜生成素材方案，也可以直接使用下方已有项目素材。')}
        </p>
      )}
      {data.map((asset, i) => (
        <article className="shot-editor" key={i}>
          <div className="form-grid">
            <Field label={uiText('素材名称')}>
              <Input
                value={asset.name ?? ''}
                onChange={(e) => change(i, { name: e.target.value })}
              />
            </Field>
            <Field label={uiText('素材类型')}>
              <NativeSelect
                value={asset.type ?? 'character'}
                onChange={(e) => change(i, changeAssetType(asset, e.target.value))}
              >
                <option value="character">{uiText('角色')}</option>
                <option value="scene">{uiText('场景')}</option>
                <option value="prop">{uiText('道具')}</option>
              </NativeSelect>
            </Field>
          </div>
          <Field label={uiText('视觉描述')}>
            <Textarea
              rows={2}
              value={assetSummary(asset)}
              onChange={(e) => change(i, assetSummaryFields(asset.type, e.target.value))}
            />
          </Field>
          <Field label={uiText('参考图提示词')}>
            <Textarea
              rows={3}
              value={asset.prompt ?? ''}
              onChange={(e) => change(i, { prompt: e.target.value })}
            />
          </Field>
          <button
            className="text-button danger"
            onClick={() =>
              onChange(
                JSON.stringify(
                  data.filter((_, j) => i !== j),
                  null,
                  2,
                ),
              )
            }
          >
            {uiText('移除此项')}
          </button>
        </article>
      ))}
    </section>
  );
}
