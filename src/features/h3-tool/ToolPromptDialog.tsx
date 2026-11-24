import { uiText } from '../../renderer/i18n/text';
import { Modal } from '../../renderer/ui';
import { replaceMentions } from '../assets/reference-description';
import { PromptTextEditor } from '../storyboard/PromptTextEditor';
import type { ToolHistoryItem } from './types';

export function ToolPromptDialog({
  item,
  onClose,
}: {
  item: ToolHistoryItem;
  onClose: () => void;
}) {
  const input = item.snapshot.tool!.input;
  // 从历史快照读取原始输入，包含当时的镜头及停用标记，不受当前编辑内容影响。
  const original = [
    input.prompt,
    ...(input.shots ?? []).map(
      (shot, index) =>
        `镜头 ${index + 1} · ${(shot.end - shot.start).toFixed(2)}s${shot.enabled === false ? ' · 已停用' : ''}\n${shot.text}`,
    ),
  ]
    .filter(Boolean)
    .join('\n\n');
  return (
    <Modal title={uiText('生成提示词')} wide onClose={onClose}>
      <div className="h3-prompt-comparison">
        <section>
          <h3>{uiText('原始提示词')}</h3>
          <pre>{replaceMentions(original, (label) => `@${label}`) || uiText('未填写提示词')}</pre>
        </section>
        <section>
          <h3>{uiText('H3 提示词（实际提交）')}</h3>
          <PromptTextEditor
            value={item.snapshot.prompt}
            disabled
            onChange={() => {}}
            aria-label={uiText('H3 提示词（实际提交）')}
          />
        </section>
      </div>
      {!input.autoRewrite && (
        <p className="muted">{uiText('本次未启用自动 H3 整理，右侧展示实际提交内容。')}</p>
      )}
      {item.error && (
        <p role="alert" className="inline-error">
          {item.error}
        </p>
      )}
    </Modal>
  );
}
