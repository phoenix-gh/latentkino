import { confirmAction } from '../../renderer/dialogs';
import React, { useState } from 'react';
import type { StylePreset } from '../../shared/visual-style';
import { Button, Empty, unwrap, type ViewProps } from '../../renderer/ui';
import { StylePresetEditor } from './StylePresetEditor';

export function StylePresets({
  presets,
  onDirtyChange,
  ...view
}: ViewProps & { presets: StylePreset[]; onDirtyChange: (dirty: boolean) => void }) {
  const [editor, setEditor] = useState<{
    preset?: StylePreset;
    initial?: { name: string; prompt: string };
  }>();
  return (
    <section aria-label="视频风格预设">
      <div className="section-heading">
        <div>
          <h2>视频风格</h2>
          <p className="muted">创建可复用的视觉风格，在视频设置中选择，再为当前视频微调。</p>
        </div>
        <Button primary onClick={() => setEditor({})}>
          新增风格
        </Button>
      </div>
      {!presets.length ? (
        <Empty
          title="还没有风格预设"
          description="用具体的材质、色彩和光线描述，建立自己的风格库。"
        />
      ) : (
        <div className="settings-list">
          {presets.map((p) => (
            <section className="panel" key={p.id} aria-label={`风格：${p.name}`}>
              <div className="section-heading">
                <h3>{p.name}</h3>
                <div className="row">
                  <Button small onClick={() => setEditor({ preset: p })}>
                    编辑
                  </Button>
                  <Button
                    small
                    onClick={() =>
                      setEditor({
                        initial: { name: `${p.name} 副本`.slice(0, 100), prompt: p.prompt },
                      })
                    }
                  >
                    复制
                  </Button>
                  <Button
                    small
                    disabled={view.busy}
                    onClick={() =>
                      view.run(async () => {
                        if (
                          !(await confirmAction(`删除风格“${p.name}”？已应用到视频的风格会保留。`))
                        )
                          return;
                        await unwrap(
                          window.studio.styles.remove({ id: p.id, expectedRevision: p.revision }),
                        );
                        await view.refresh();
                      })
                    }
                  >
                    删除
                  </Button>
                </div>
              </div>
              <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{p.prompt}</p>
            </section>
          ))}
        </div>
      )}
      {editor && (
        <StylePresetEditor
          {...editor}
          onDirtyChange={onDirtyChange}
          onClose={() => setEditor(undefined)}
          onSaved={async () => {
            await view.refresh();
            setEditor(undefined);
          }}
        />
      )}
    </section>
  );
}
