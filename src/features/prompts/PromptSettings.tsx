import { Textarea } from '../../components/ui/textarea';
import React, { useEffect, useState } from 'react';
import { PromptTemplatesEditor } from './PromptTemplatesEditor';
import { Button, unwrap, type ViewProps } from '../../renderer/ui';
import type { PromptPresetService } from './preset-service';
export function PromptSettings({
  onDirtyChange,
  ...view
}: ViewProps & { onDirtyChange: (dirty: boolean) => void }) {
  const [tab, setTab] = useState<'presets' | 'general' | 'h3'>('presets'),
    [dirty, setDirty] = useState(false),
    [presets, setPresets] = useState<ReturnType<PromptPresetService['list']>>([]),
    [detail, setDetail] = useState('');
  useEffect(() => {
    void unwrap(window.studio.promptPresets.list()).then(setPresets);
  }, []);
  const change = (next: typeof tab) => {
    if (dirty && !confirm('有未保存的模板修改，放弃并切换？')) return;
    setTab(next);
    setDirty(false);
    onDirtyChange(false);
  };
  return (
    <>
      <div className="row prompt-settings-nav">
        {(
          [
            ['presets', '模板套装'],
            ['general', '分镜制作与通用工具'],
            ['h3', 'H3 现有模板'],
          ] as const
        ).map(([key, label]) => (
          <Button key={key} primary={tab === key} onClick={() => change(key)}>
            {label}
          </Button>
        ))}
      </div>
      {tab === 'presets' ? (
        <section className="panel">
          <h2>可复用的提示词模板</h2>
          <p className="muted">
            制作视频时选择套装，各环节可编辑当前视频副本，并另存为新的套装。已有视频使用固定副本，不随模板变化。
          </p>
          {presets.map((p) => (
            <article className="preset-row" key={p.id}>
              <div>
                <strong>{p.name}</strong>
                <p className="muted">
                  {p.productionMode === 'continuous' ? '持续镜头' : '分镜制作'} ·{' '}
                  {p.builtin ? '内置' : '自定义'} · {p.description}
                </p>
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
              aria-label="模板套装内容"
              className="code-input"
              rows={16}
              readOnly
              value={detail}
            />
          )}
        </section>
      ) : (
        <>
          <p className="inline-notice">
            这里保留旧版全局配置。已使用模板套装的视频，请在对应制作环节编辑视频副本，并按需另存为新套装。
          </p>
          <PromptTemplatesEditor
            key={tab}
            scope={tab === 'h3' ? 'h3' : 'general'}
            {...view}
            onDirtyChange={(v) => {
              setDirty(v);
              onDirtyChange(v);
            }}
          />
        </>
      )}
    </>
  );
}
