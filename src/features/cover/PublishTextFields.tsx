/**
 * 一种语言的发布标题和简介：可编辑，各自一键复制；简介下方是字符数、生成和复制。
 * 主语言：没有内容时按钮叫“生成”，有内容时叫“重新生成”（会先确认）；其他语言是“从主语言重新翻译”。
 */
import { Copy, WandSparkles } from 'lucide-react';
import { Button } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import type { PublishText } from '../../shared/cover';

export function PublishTextFields({
  languageLabel,
  text,
  generating,
  busy,
  generateText,
  generateDisabled,
  onChange,
  onGenerate,
  onCopy,
}: {
  languageLabel: string;
  text: PublishText;
  generating: boolean;
  busy: boolean;
  /** 其他语言的按钮文字（如“从简体中文重新翻译”）；不传时为主语言的生成/重新生成。 */
  generateText?: string;
  generateDisabled?: boolean;
  onChange: (patch: Partial<PublishText>) => void;
  onGenerate: () => void;
  onCopy: (value: string, what: '标题' | '简介') => void;
}) {
  const titleLabel = `发布标题（${languageLabel}）`;
  const descriptionLabel = `视频简介（${languageLabel}）`;
  const filled = !!(text.title.trim() || text.description.trim());
  const generateLabel = generateText
    ? `${generateText}${languageLabel}`
    : `${filled ? '重新生成' : '生成'}${languageLabel}标题和简介`;
  return (
    <div className="cover-publish-language">
      <div className="cover-copy-row">
        <Input
          aria-label={titleLabel}
          value={text.title}
          placeholder="发布标题"
          onChange={(event) => onChange({ title: event.target.value })}
        />
        <Button
          small
          aria-label={`复制标题（${languageLabel}）`}
          title="复制标题"
          disabled={!text.title.trim()}
          onClick={() => onCopy(text.title, '标题')}
        >
          <Copy size={14} />
        </Button>
      </div>
      <Textarea
        aria-label={descriptionLabel}
        rows={6}
        value={text.description}
        placeholder="视频简介：点“生成”，或直接粘贴、编辑。"
        onChange={(event) => onChange({ description: event.target.value })}
      />
      <div className="cover-description-actions">
        <span>{text.description.length} 字符</span>
        <Button
          small
          aria-label={generateLabel}
          title={
            generateText
              ? '按主语言的标题和简介翻译成这种语言'
              : 'AI 读本集剧本和封面标题，按系列模板的简介要求写标题和简介'
          }
          loading={generating}
          disabled={busy || generateDisabled}
          onClick={onGenerate}
        >
          <WandSparkles size={14} />
          {generateText ?? (filled ? '重新生成' : '生成')}
        </Button>
        <Button
          small
          aria-label={`复制简介（${languageLabel}）`}
          disabled={!text.description.trim()}
          onClick={() => onCopy(text.description, '简介')}
        >
          <Copy size={14} />
          复制简介
        </Button>
      </div>
    </div>
  );
}
