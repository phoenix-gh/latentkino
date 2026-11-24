/**
 * 画布下方“标题与简介”：一次只显示一种语言。
 * 语言标签只列主语言（简体中文）和已有内容的语言；主语言按剧本生成，
 * 其他语言从“更多语言”里选，按主语言的标题和简介翻译。
 */
import { uiText } from '../../renderer/i18n/text';
import {
  coverPublishTexts,
  MAIN_PUBLISH_LANGUAGE,
  PUBLISH_LANGUAGES,
  publishLanguageLabel,
  type PublishText,
  type VideoCover,
} from '../../shared/cover';
import { PublishTextFields } from './PublishTextFields';

const EMPTY_PUBLISH_TEXT: PublishText = { title: '', description: '' };
const MAIN_LABEL = publishLanguageLabel(MAIN_PUBLISH_LANGUAGE);

function hasContent(text: PublishText | undefined) {
  return !!(text?.title.trim() || text?.description.trim());
}

export function PublishPanel(props: {
  cover: VideoCover;
  language: string;
  busy: boolean;
  pending: string;
  onPickLanguage: (code: string) => void;
  onChangeText: (code: string, patch: Partial<PublishText>) => void;
  onWriteDescription: () => void;
  onTranslate: (code: string) => void;
  onCopy: (text: string, label: string) => void;
}) {
  const texts = coverPublishTexts(props.cover);
  const shown = PUBLISH_LANGUAGES.filter(
    (item) =>
      item.code === MAIN_PUBLISH_LANGUAGE ||
      item.code === props.language ||
      hasContent(texts[item.code]),
  );
  // 主语言排第一，其余按语言表顺序。
  const tabs = [
    ...shown.filter((item) => item.code === MAIN_PUBLISH_LANGUAGE),
    ...shown.filter((item) => item.code !== MAIN_PUBLISH_LANGUAGE),
  ];
  const others = PUBLISH_LANGUAGES.filter((item) => !shown.includes(item));
  const mainReady = !!(
    texts[MAIN_PUBLISH_LANGUAGE]?.title.trim() && texts[MAIN_PUBLISH_LANGUAGE]?.description.trim()
  );
  const language = props.language;
  const label = publishLanguageLabel(language);
  const isMain = language === MAIN_PUBLISH_LANGUAGE;
  return (
    <>
      <div className="cover-publish-head">
        <h2>{uiText('标题与简介')}</h2>
        <div className="cover-chips" role="group" aria-label={uiText('简介语言')}>
          {tabs.map((item) => (
            <button
              type="button"
              key={item.code}
              aria-pressed={item.code === language}
              title={item.code === MAIN_PUBLISH_LANGUAGE ? uiText('主语言：按剧本写') : undefined}
              onClick={() => props.onPickLanguage(item.code)}
            >
              {uiText(item.label)}
            </button>
          ))}
        </div>
        {others.length > 0 && (
          <select
            className="cover-publish-more"
            aria-label={uiText('翻译成其他语言')}
            title={
              mainReady
                ? uiText('按{0}的标题和简介翻译', MAIN_LABEL)
                : uiText('请先写好{0}的标题和简介', MAIN_LABEL)
            }
            value=""
            disabled={props.busy || !mainReady}
            onChange={(event) => {
              if (event.target.value) props.onTranslate(event.target.value);
            }}
          >
            <option value="">{uiText('更多语言…')}</option>
            {others.map((item) => (
              <option key={item.code} value={item.code}>
                {uiText(item.label)}
              </option>
            ))}
          </select>
        )}
      </div>
      <PublishTextFields
        key={language}
        languageLabel={label}
        text={texts[language] ?? EMPTY_PUBLISH_TEXT}
        generating={props.pending === 'description'}
        busy={props.busy}
        generateText={isMain ? undefined : uiText('从{0}重新翻译', MAIN_LABEL)}
        generateDisabled={!isMain && !mainReady}
        onChange={(patch) => props.onChangeText(language, patch)}
        onGenerate={() => (isMain ? props.onWriteDescription() : props.onTranslate(language))}
        onCopy={(value, what) => props.onCopy(value, `${label}${what}`)}
      />
    </>
  );
}
