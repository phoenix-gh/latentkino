import { uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { Button, Field, Modal, Status, mediaUrl, unwrap } from '../../renderer/ui';
import { ToolImagePromptInput } from './ToolPromptInputs';
import { useToolHistory } from './useToolHistory';
import type { ToolMedia } from './types';

/** 对话框只生成当前需要的图片，关闭不会取消已创建的任务；再次打开可继续选用结果。 */
export function ToolImageDialog({
  onClose,
  onUse,
  onNotice,
  recordId,
}: {
  onClose: () => void;
  onUse: (media: ToolMedia) => void;
  onNotice: (message: string) => void;
  recordId?: string;
}) {
  const [prompt, setPrompt] = useState('');
  const [pending, setPending] = useState(false);
  const history = useToolHistory('h3-image', 0, { recordId });
  useEffect(() => {
    if (history.error) onNotice(history.error);
  }, [history.error, onNotice]);
  async function generate() {
    if (pending) return;
    setPending(true);
    try {
      await unwrap(window.studio.h3Tool.generateImage({ prompt, recordId }));
      onNotice(uiText('图片任务已加入队列。'));
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <Modal title={uiText('生成图片素材')} wide onClose={onClose}>
      <div className="h3-image-dialog">
        <div>
          <Field label={uiText('图片提示词')}>
            <ToolImagePromptInput
              rows={7}
              value={prompt}
              onValueChange={setPrompt}
              placeholder={uiText('描述想生成的角色、场景或画面')}
            />
          </Field>
          <Button primary disabled={pending} loading={pending} onClick={generate}>
            {uiText('生成图片')}
          </Button>
          <p className="muted">{uiText('使用设置中的默认图片生成配置。')}</p>
        </div>
        <div className="h3-image-results">
          {history.items.map((item) => (
            <div key={item.id} className="h3-image-record">
              <Status value={item.status} />
              <p>{item.snapshot.prompt}</p>
              {item.error && (
                <details>
                  <summary>{uiText('查看详情')}</summary>
                  <p>{item.error}</p>
                </details>
              )}
              {item.results.map((result, index) => (
                <div key={result.id}>
                  <img src={mediaUrl(result.fileId)} alt={uiText('生成图片 {0}', index + 1)} />
                  <Button
                    small
                    onClick={() =>
                      onUse({
                        fileId: result.fileId,
                        name: uiText('生成图片 {0}', index + 1),
                        kind: 'image',
                      })
                    }
                  >
                    {uiText('使用这张图片')}
                  </Button>
                </div>
              ))}
            </div>
          ))}
          {!history.items.length && <p className="muted">{uiText('生成的图片会显示在这里。')}</p>}
        </div>
      </div>
    </Modal>
  );
}
