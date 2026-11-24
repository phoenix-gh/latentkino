import { useState } from 'react';
import { NativeSelect } from '../../components/ui/native-select';
import { uiText } from '../../renderer/i18n/text';
import { Button, Field, Modal } from '../../renderer/ui';
import { SUBTITLE_TRANSLATION_LANGUAGES } from './subtitles';

export function GenerateSubtitlesDialog({
  existingLanguage,
  hasSubtitles,
  onClose,
  onGenerate,
}: {
  existingLanguage?: string;
  hasSubtitles: boolean;
  onClose: () => void;
  onGenerate: (secondLanguage: string) => void;
}) {
  const [language, setLanguage] = useState(existingLanguage ?? 'zh-Hans');
  return (
    <Modal title={uiText('双语字幕')} onClose={onClose}>
      <Field label="第二行语言" hint="第一行保留原声语言，第二行由项目使用的文本模型翻译。">
        <NativeSelect value={language} onChange={(event) => setLanguage(event.target.value)}>
          {SUBTITLE_TRANSLATION_LANGUAGES.map(({ code, label }) => (
            <option key={code} value={code}>
              {uiText(label)}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {hasSubtitles && (
        <p className="muted">{uiText('生成后将替换字幕轨上的现有字幕，可撤销。')}</p>
      )}
      <div className="modal-actions">
        <Button onClick={onClose}>{uiText('取消')}</Button>
        <Button primary onClick={() => onGenerate(language)}>
          {hasSubtitles ? uiText('替换并生成') : uiText('开始生成')}
        </Button>
      </div>
    </Modal>
  );
}
