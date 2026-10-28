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
import { Plus, Trash2 } from 'lucide-react';
import { Button, Field } from '../../renderer/ui';
import type { Stage, Video } from '../../shared/domain';
export function StageEditor({
  stage,
  text,
  onChange,
  video,
  onVideoChange,
}: {
  stage: Stage;
  text: string;
  onChange: (text: string) => void;
  video: Video;
  onVideoChange: (video: Video) => void;
}) {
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
  const resize = (width: number) => {
    const [rw, rh] = video.spec.aspectRatio.split(':').map(Number);
    onVideoChange({
      ...video,
      spec: { ...video.spec, width, height: Math.round((width * rh) / rw / 2) * 2 },
    });
  };
  if (stage === 'script')
    return (
      // 创意与脚本同页编辑：宽屏左右并排，窄屏上下排列。
      <div className="creative-script">
        <section className="panel stage-editor creative-brief" aria-label="创意">
          <h2>创意</h2>
          <Field label="视频名称">
            <Input
              value={video.title}
              onChange={(e) => onVideoChange({ ...video, title: e.target.value })}
            />
          </Field>
          <Field label="创意描述">
            <Textarea
              className="creative-input"
              value={video.brief}
              onChange={(e) => onVideoChange({ ...video, brief: e.target.value })}
              placeholder="描述想讲述的故事、情绪或画面，例如：一个女孩推开木门，发现门后是一片发光的森林。"
            />
          </Field>
          <div className="form-grid">
            <Field label="目标时长（秒）" hint="允许浮动，分镜完成后会展示预计时长。">
              <Input
                type="number"
                min={1}
                max={3600}
                value={video.spec.targetSeconds}
                onChange={(e) =>
                  onVideoChange({
                    ...video,
                    spec: { ...video.spec, targetSeconds: Number(e.target.value) },
                  })
                }
              />
            </Field>
            <Field label="视频宽度（像素）" hint="高度按视频比例自动计算，适用于整个视频。">
              <Input
                type="number"
                min={64}
                max={8192}
                step={2}
                value={video.spec.width}
                onChange={(e) => resize(Number(e.target.value))}
              />
            </Field>
            <Field label="视频高度（像素）">
              <Input type="number" readOnly value={video.spec.height} />
            </Field>
            <Field label="帧率">
              <Input
                type="number"
                min={1}
                max={120}
                value={video.spec.fps}
                onChange={(e) =>
                  onVideoChange({ ...video, spec: { ...video.spec, fps: Number(e.target.value) } })
                }
              />
            </Field>
          </div>
        </section>
        <section className="panel stage-editor flex flex-col">
          <h2>故事脚本</h2>
          <p className="muted">
            编辑故事内容、节奏和需要由模型生成的声音描述，确认后进入素材准备。
          </p>
          <Textarea
            aria-label="故事脚本"
            className="script-input min-h-[max(450px,55dvh)] flex-1 resize-y text-base leading-loose md:text-base"
            value={text}
            onChange={(e) => onChange(e.target.value)}
            placeholder="可以直接编写脚本，也可以点击右上角「LLM 生成」。"
          />
        </section>
      </div>
    );
  if (stage === 'storyboard')
    return (
      <section className="panel stage-editor">
        <div className="section-heading">
          <h2>分镜设计</h2>
          <Button
            small
            onClick={() =>
              onChange(
                JSON.stringify(
                  [...data, { title: `镜头 ${data.length + 1}`, description: '', seconds: 5 }],
                  null,
                  2,
                ),
              )
            }
          >
            <Plus size={15} />
            添加镜头
          </Button>
        </div>
        {!data.length && <p className="muted">点击「LLM 生成」规划分镜，或手动添加镜头。</p>}
        {data.map((shot, i) => (
          <article className="shot-editor" key={i}>
            <div className="shot-editor-heading">
              <span className="step-number">{i + 1}</span>
              <Input
                aria-label={`镜头 ${i + 1} 名称`}
                value={shot.title ?? ''}
                onChange={(e) => change(i, { title: e.target.value })}
              />
              <label>
                时长{' '}
                <Input
                  aria-label={`镜头 ${i + 1} 时长`}
                  type="number"
                  min={1}
                  value={shot.seconds ?? 5}
                  onChange={(e) => change(i, { seconds: Number(e.target.value) })}
                />{' '}
                秒
              </label>
              <button
                className="icon-button"
                aria-label={`移除镜头 ${i + 1}`}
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
              aria-label={`镜头 ${i + 1} 描述`}
              rows={3}
              value={shot.description ?? ''}
              onChange={(e) => change(i, { description: e.target.value })}
            />
          </article>
        ))}
        <p className="muted">
          预计 {data.reduce((sum, row) => sum + Number(row.seconds ?? 0), 0)}{' '}
          秒。超过工作流单次上限的镜头会在生成方案中拆分。
        </p>
      </section>
    );
  return (
    <section className="panel stage-editor">
      <div className="section-heading">
        <h2>素材方案</h2>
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
          添加素材
        </Button>
      </div>
      {!data.length && (
        <p className="muted">可根据分镜生成素材方案，也可以直接使用下方已有项目素材。</p>
      )}
      {data.map((asset, i) => (
        <article className="shot-editor" key={i}>
          <div className="form-grid">
            <Field label="素材名称">
              <Input
                value={asset.name ?? ''}
                onChange={(e) => change(i, { name: e.target.value })}
              />
            </Field>
            <Field label="素材类型">
              <NativeSelect
                value={asset.type ?? 'character'}
                onChange={(e) => change(i, changeAssetType(asset, e.target.value))}
              >
                <option value="character">角色</option>
                <option value="scene">场景</option>
                <option value="prop">道具</option>
              </NativeSelect>
            </Field>
          </div>
          <Field label="视觉描述">
            <Textarea
              rows={2}
              value={assetSummary(asset)}
              onChange={(e) => change(i, assetSummaryFields(asset.type, e.target.value))}
            />
          </Field>
          <Field label="参考图提示词">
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
            移除此项
          </button>
        </article>
      ))}
    </section>
  );
}
