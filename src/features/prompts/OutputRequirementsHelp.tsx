import { uiText } from '../../renderer/i18n/text';
import React, { useState } from 'react';
import { CircleHelp } from 'lucide-react';
import { Button, Modal, Field } from '../../renderer/ui';
import { Textarea } from '../../components/ui/textarea';

export function OutputRequirementsHelp({ requirements }: { requirements: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        small
        onClick={() => setOpen(true)}
        title={uiText('查看 {{output_requirements}} 实际替换的内容')}
      >
        <CircleHelp size={15} />
        {uiText('输出格式说明')}
      </Button>
      {open && (
        <Modal title={uiText('输出格式说明')} wide onClose={() => setOpen(false)}>
          <p>
            <code>{'{{output_requirements}}'}</code>{' '}
            {uiText(
              '是当前环节的输出格式约定。发送给 AI 时，程序会把这个占位符替换成下面的完整内容。',
            )}
          </p>
          <Field label={uiText('当前环节输出要求')}>
            <Textarea rows={8} readOnly value={requirements} />
          </Field>
          <p className="muted">
            {uiText(
              '不同环节的要求不同，可能是纯文本、JSON 对象或 JSON 数组。这里显示的是实际使用的要求；修改其他提示词不会改变程序的解析格式。',
            )}
          </p>
          {requirements.includes('zh、en') && (
            <>
              <h3>{uiText('JSON 结构示例')}</h3>
              <pre>
                {JSON.stringify({ zh: '中文提示词内容', en: 'English prompt content' }, null, 2)}
              </pre>
              <p className="muted">
                {uiText('zh 和 en 都需要非空字符串；其中的具体内容还需满足上方要求。')}
              </p>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
