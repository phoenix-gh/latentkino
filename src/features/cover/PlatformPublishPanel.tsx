/**
 * 平台发布文案区：
 * - 按当前发布平台显示对应的标题与简介标签、平台规范提示和实时字数校验（红/黄/绿状态）。
 * - YouTube 保留“多语言翻译”切换，兼容原有英语/简体中文/多语种翻译工作流。
 */
import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { Copy, Globe, WandSparkles } from 'lucide-react';
import { Button } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import {
  checkPublishLimit,
  COVER_PLATFORMS,
  type CoverPlatformId,
  type CoverPlatformPlan,
  type CoverPlatformTextLimit,
  type PublishLimitStatus,
  type PublishText,
  type VideoCover,
} from '../../shared/cover';
import { PublishPanel } from './PublishPanel';

function formatRuleSummary(platform: CoverPlatformId): string {
  const spec = COVER_PLATFORMS[platform];
  const titleUnit = uiText(spec.titleLimit.unit);
  const descUnit = uiText(spec.descriptionLimit.unit);
  const titleRange = spec.titleLimit.min
    ? `${spec.titleLimit.min}–${spec.titleLimit.max} ${titleUnit}`
    : `≤ ${spec.titleLimit.max} ${titleUnit}`;
  const descRange = `≤ ${spec.descriptionLimit.max} ${descUnit}`;
  const hashtagNote = spec.includeHashtags ? uiText(' · 含 #话题') : '';
  return `${uiText(spec.titleLabel)} ${titleRange} · ${uiText(spec.descriptionLabel)} ${descRange}${hashtagNote}`;
}

function formatLimitMessage(
  status: PublishLimitStatus,
  limit: CoverPlatformTextLimit,
): string | undefined {
  const unit = uiText(status.unit);
  if (status.state === 'over') {
    return uiText('超出上限 {0} {1}', status.length - status.max, unit);
  }
  if (status.state === 'short' && status.min) {
    return uiText('建议不少于 {0} {1}', status.min, unit);
  }
  if (status.state === 'warn' && limit.recommendedMax) {
    return uiText('建议控制在 {0} {1}内避免截断', limit.recommendedMax, unit);
  }
  return undefined;
}

export function PlatformPublishPanel(props: {
  platform: CoverPlatformId;
  plan: CoverPlatformPlan;
  cover: VideoCover;
  language: string;
  busy: boolean;
  pending: string;
  onChangePlatformText: (patch: { publishTitle?: string; publishDescription?: string }) => void;
  onGeneratePlatformPublish: () => void;
  onCopy: (text: string, label: string) => void;
  // YouTube 多语言面板回调
  onPickLanguage: (code: string) => void;
  onChangeMultiLanguageText: (code: string, patch: Partial<PublishText>) => void;
  onWriteDescription: () => void;
  onTranslate: (code: string) => void;
}) {
  const [multiLanguage, setMultiLanguage] = useState(false);
  const spec = COVER_PLATFORMS[props.platform];
  const showMultiLanguage = props.platform === 'youtube' && multiLanguage;
  const titleLabel = uiText(spec.titleLabel);
  const descriptionLabel = uiText(spec.descriptionLabel);
  const titleStatus = checkPublishLimit(props.plan.publishTitle, spec.titleLimit);
  const descriptionStatus = checkPublishLimit(props.plan.publishDescription, spec.descriptionLimit);
  const titleMessage = formatLimitMessage(titleStatus, spec.titleLimit);
  const descriptionMessage = formatLimitMessage(descriptionStatus, spec.descriptionLimit);

  if (showMultiLanguage) {
    return (
      <>
        <div className="cover-publish-toolbar">
          <span className="cover-platform-pill">{uiText('YouTube · 多语言标题与简介')}</span>
          <button type="button" className="cover-link-chip" onClick={() => setMultiLanguage(false)}>
            {uiText('返回平台规范视图')}
          </button>
        </div>
        <PublishPanel
          cover={props.cover}
          language={props.language}
          busy={props.busy}
          pending={props.pending}
          onPickLanguage={props.onPickLanguage}
          onChangeText={props.onChangeMultiLanguageText}
          onWriteDescription={props.onWriteDescription}
          onTranslate={props.onTranslate}
          onCopy={props.onCopy}
        />
      </>
    );
  }

  return (
    <div className="cover-publish-language">
      <div className="cover-publish-head">
        <h2>{uiText('{0} · {1}与{2}', uiText(spec.label), titleLabel, descriptionLabel)}</h2>
        <span className="cover-platform-rule">{formatRuleSummary(props.platform)}</span>
        {props.platform === 'youtube' && (
          <button
            type="button"
            className="cover-link-chip"
            title={uiText('切换到多语言翻译视图')}
            onClick={() => setMultiLanguage(true)}
          >
            <Globe size={12} />
            {uiText('多语言翻译')}
          </button>
        )}
      </div>

      <div className="cover-copy-row">
        <Input
          aria-label={titleLabel}
          value={props.plan.publishTitle}
          placeholder={uiText('输入{0}，或点“AI 生成本平台文案”', titleLabel)}
          onChange={(event) => props.onChangePlatformText({ publishTitle: event.target.value })}
        />
        <span
          className={`cover-char-counter state-${titleStatus.state}`}
          title={titleMessage}
          aria-label={uiText('标题字数')}
        >
          {titleStatus.length}/{titleStatus.max}
          {titleMessage ? ` · ${titleMessage}` : ''}
        </span>
        <Button
          small
          aria-label={uiText('复制{0}', titleLabel)}
          title={uiText('复制{0}', titleLabel)}
          disabled={!props.plan.publishTitle.trim()}
          onClick={() => props.onCopy(props.plan.publishTitle, titleLabel)}
        >
          <Copy size={14} />
        </Button>
      </div>

      <Textarea
        aria-label={descriptionLabel}
        rows={5}
        value={props.plan.publishDescription}
        placeholder={
          spec.includeHashtags
            ? uiText(
                '{0}：点“AI 生成本平台文案”，自动按平台字数生成并附带 #话题。',
                descriptionLabel,
              )
            : uiText('{0}：点“AI 生成本平台文案”，或直接编辑。', descriptionLabel)
        }
        onChange={(event) => props.onChangePlatformText({ publishDescription: event.target.value })}
      />

      <div className="cover-description-actions">
        <span
          className={`cover-char-counter state-${descriptionStatus.state}`}
          title={descriptionMessage}
          aria-label={uiText('简介字数')}
        >
          {descriptionStatus.length}/{descriptionStatus.max} {uiText(descriptionStatus.unit)}
          {descriptionMessage ? ` · ${descriptionMessage}` : ''}
        </span>
        <Button
          small
          loading={props.pending === 'design-publish'}
          disabled={props.busy}
          title={uiText('按当前平台的字数与风格要求，由 AI 重新生成标题和简介')}
          onClick={props.onGeneratePlatformPublish}
        >
          <WandSparkles size={14} />
          {uiText('AI 生成本平台文案')}
        </Button>
        <Button
          small
          aria-label={uiText('复制{0}', descriptionLabel)}
          disabled={!props.plan.publishDescription.trim()}
          onClick={() => props.onCopy(props.plan.publishDescription, descriptionLabel)}
        >
          <Copy size={14} />
          {uiText('复制{0}', descriptionLabel)}
        </Button>
      </div>
    </div>
  );
}
