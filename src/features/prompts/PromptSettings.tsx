import { confirmAction } from '../../renderer/dialogs';
import { Textarea } from '../../components/ui/textarea';
import React, { useEffect, useState } from 'react';
import { AssetTemplateLibrary } from './AssetTemplateLibrary';
import { PromptFragmentLibrary } from './PromptFragmentLibrary';
import { PromptAdapterLibrary } from './PromptAdapterLibrary';
import { Button, unwrap, type ViewProps } from '../../renderer/ui';
import type { PromptPresetService } from './preset-service';
export function PromptSettings({
  onDirtyChange,
  ...view
}: ViewProps & { onDirtyChange: (dirty: boolean) => void }) {
  const [tab, setTab] = useState<'presets' | 'adapters' | 'assets' | 'fragments'>('presets');
  const [dirty, setDirty] = useState(false);
  const [presets, setPresets] = useState<ReturnType<PromptPresetService['list']>>([]);
  const [detail, setDetail] = useState('');
  useEffect(() => {
    void unwrap(window.studio.promptPresets.list()).then(setPresets);
  }, []);
  const change = async (next: typeof tab) => {
    if (dirty && !(await confirmAction('有未保存的模板修改，放弃并切换？'))) return;
    setTab(next);
    setDirty(false);
    onDirtyChange(false);
  };
  return (
    <>
      <div className="row prompt-settings-nav">
        {(
          [
            ['assets', '资产模板库'],
            ['fragments', '提示词片段'],
            ['presets', '创作方案'],
            ['adapters', '模型适配'],
          ] as const
        ).map(([key, label]) => (
          <Button key={key} primary={tab === key} onClick={() => change(key)}>
            {label}
          </Button>
        ))}
      </div>
      {tab === 'assets' ? (
        <AssetTemplateLibrary
          onDirtyChange={(value) => {
            setDirty(value);
            onDirtyChange(value);
          }}
        />
      ) : tab === 'fragments' ? (
        <PromptFragmentLibrary
          onDirtyChange={(value) => {
            setDirty(value);
            onDirtyChange(value);
          }}
        />
      ) : tab === 'adapters' ? (
        <PromptAdapterLibrary
          onDirtyChange={(value) => {
            setDirty(value);
            onDirtyChange(value);
          }}
        />
      ) : (
        <section className="panel">
          <h2>创作方案</h2>
          <p className="muted">
            一个创作方案包含脚本、分镜、资产与段落描述等各环节的模板。新建视频时选择方案（默认使用项目设置），视频固定使用所选版本；在视频内编辑的是当前视频副本，可另存为新方案。内置方案直接修改项目中的
            Markdown 文件。
          </p>
          {presets.map((p) => (
            <article className="preset-row" key={p.id}>
              <div>
                <strong>{p.name}</strong>
                <p className="muted">
                  {p.productionMode === 'continuous'
                    ? '持续镜头'
                    : p.productionMode
                      ? '分镜制作'
                      : '全部制作方式'}{' '}
                  · {p.builtin ? '内置' : '自定义'} · {p.description}
                </p>
                {p.sourceDirectory && (
                  <p className="muted">
                    修改位置：<code>src/prompts/builtin/{p.sourceDirectory}</code>
                  </p>
                )}
              </div>
              <Button
                small
                onClick={async () =>
                  setDetail(
                    JSON.stringify(
                      (
                        await unwrap(
                          window.studio.promptPresets.get({ versionId: p.versions.at(-1)!.id }),
                        )
                      ).bundle,
                      null,
                      2,
                    ),
                  )
                }
              >
                查看各环节模板
              </Button>
            </article>
          ))}
          {detail && (
            <Textarea
              aria-label="创作方案内容"
              className="code-input"
              rows={16}
              readOnly
              value={detail}
            />
          )}
        </section>
      )}
    </>
  );
}
