import { uiText } from '../../renderer/i18n/text';
import type { ReactNode } from 'react';
import './images.css';

/** 两种创作模式共用参数与结果布局，内容状态仍由各自入口负责。 */
export function ImageCreationLayout({
  controls,
  children,
}: {
  controls: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="image-studio">
      <section className="image-controls" aria-label={uiText('创作参数')}>
        {controls}
      </section>
      <section className="image-output" aria-label={uiText('生成结果')}>
        {children}
      </section>
    </div>
  );
}
