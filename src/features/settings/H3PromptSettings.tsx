import { uiText } from '../../renderer/i18n/text';
import { unwrap, type ViewProps } from '../../renderer/ui';
import type { Settings } from '../../shared/domain';
import {
  PROMPT_LANGUAGES,
  PROMPT_LANGUAGE_LABELS,
  type PromptLanguage,
} from '../../shared/prompt-language';
import { SettingsSectionHeading } from './SettingsSectionHeading';

const LANGUAGE_HINTS: Record<PromptLanguage, string> = {
  bilingual: '同时写中文和英文两版，按每段选择的语言提交。',
  zh: '只写中文并提交中文；原有英文保留，标为需要重新翻译，需要时用翻译按钮转换。',
  en: '只写英文并提交英文；原有中文保留，标为需要重新翻译，需要时用翻译按钮转换。',
};

/**
 * H3 写法的最终提示词：由 LLM 改写还是按固定规则排成 H3 格式，以及 LLM 写哪种语言；切换后立即保存。
 * 其他写法和分镜图提示词始终写双语，不受这里的语言影响。
 */
export function H3PromptSettings({
  settings,
  onNotice,
  ...view
}: ViewProps & { settings: Settings; onNotice: (message: string) => void }) {
  function changeUseLlm(enabled: boolean) {
    return view.run(async () => {
      await unwrap(window.studio.settings.setH3UseLlm({ enabled }));
      await view.refresh();
      onNotice(
        enabled ? uiText('H3 提示词改为由 LLM 编写。') : uiText('H3 提示词改为按分镜固定转换。'),
      );
    });
  }

  function changeLanguage(language: PromptLanguage) {
    return view.run(async () => {
      await unwrap(window.studio.settings.setPromptLanguage({ language }));
      await view.refresh();
      onNotice(uiText('H3 提示词改为{0}编写。', uiText(PROMPT_LANGUAGE_LABELS[language])));
    });
  }

  return (
    <>
      <SettingsSectionHeading
        title={uiText('H3 提示词')}
        description={uiText('工作流使用 MiniMax H3 写法时，最终提示词的编写方式。')}
      />
      <section className="panel settings-h3-prompt">
        <label className="check-row">
          <input
            type="checkbox"
            checked={settings.h3UseLlm}
            disabled={view.busy}
            onChange={(event) => void changeUseLlm(event.target.checked)}
          />
          {uiText('使用 LLM 编写 H3 提示词')}
        </label>
        <p className="muted">
          {uiText(
            '关闭后不调用 LLM：画面描述成为第一个镜头，镜头时间线每行成为一个镜头，音效行汇总为环境声， 写什么就提交什么。结果为中文，需要英文时用翻译按钮转换。',
          )}
        </p>
        <div className="settings-h3-language">
          <span>{uiText('提示词语言')}</span>
          <div role="radiogroup" aria-label={uiText('H3 提示词语言')}>
            {PROMPT_LANGUAGES.map((language) => (
              <label key={language} className="check-row">
                <input
                  type="radio"
                  name="h3-prompt-language"
                  value={language}
                  checked={settings.promptLanguage === language}
                  disabled={view.busy || !settings.h3UseLlm}
                  onChange={() => void changeLanguage(language)}
                />
                {uiText(PROMPT_LANGUAGE_LABELS[language])}
              </label>
            ))}
          </div>
        </div>
        <p className="muted">
          {settings.h3UseLlm
            ? uiText(LANGUAGE_HINTS[settings.promptLanguage])
            : uiText('使用 LLM 编写时才能选择语言。')}
        </p>
      </section>
    </>
  );
}
