import { uiText } from '../../renderer/i18n/text';
import React, { useEffect, useState } from 'react';
import { Input } from '../../components/ui/input';

/** 百分比输入在离开或回车时提交一次，保留输入中间态和单步撤销。 */
export function PercentField({
  label,
  value,
  min,
  max,
  disabled,
  onChange,
  onClear,
}: {
  label: string;
  value: number | undefined;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
  onClear?: () => void;
}) {
  const formatted = value === undefined ? '' : String(Math.round(value * 100));
  const [draft, setDraft] = useState(formatted);
  useEffect(() => setDraft(formatted), [formatted]);
  function commit() {
    const percent = Number(draft);
    if (!draft.trim() || !Number.isInteger(percent) || percent < min || percent > max) {
      setDraft(formatted);
      if (!draft.trim()) onClear?.();
      return;
    }
    setDraft(String(percent));
    if (!formatted || percent !== Number(formatted)) onChange(percent / 100);
  }
  return (
    <label className="edit-property-field">
      <span>{label}</span>
      <Input
        type="number"
        min={min}
        max={max}
        step={1}
        placeholder={onClear ? uiText('自动') : undefined}
        disabled={disabled}
        aria-label={label}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') setDraft(formatted);
        }}
      />
    </label>
  );
}

/** 属性面板里的一组设置：小标题 + 内容，组与组之间用细线分开。 */
export function PropertySection({ title, children }: React.PropsWithChildren<{ title: string }>) {
  return (
    <section className="edit-property-section" aria-label={title}>
      <h4>{title}</h4>
      {children}
    </section>
  );
}

/**
 * 以秒为单位的时间输入：显示到小数点后 2 位。输入过程中不提交，按回车或离开输入框时提交，
 * 一次修改只占一步撤销；数值无效或被调用方拒绝时恢复原值。
 */
export function SecondsField({
  label,
  ariaLabel,
  valueUs,
  disabled,
  onCommit,
  className = 'edit-property-field',
  prefix,
  suffix,
  digits = 2,
}: {
  label: string;
  ariaLabel: string;
  valueUs: number;
  disabled?: boolean;
  /** 外层样式；紧凑场景（图文的出现时刻、显示时间）换成各自的样式。 */
  className?: string;
  /** 输入框前后的小字，如“+”“秒”。 */
  prefix?: string;
  suffix?: string;
  /** 显示的小数位数。 */
  digits?: number;
  /** 返回 false 表示数值不可用（如超出素材范围），输入框恢复原值。 */
  onCommit: (valueUs: number) => boolean | void;
}) {
  const formatted = (valueUs / 1e6).toFixed(digits);
  // 默认用带统一外观的输入框；自定义外层样式时用原生输入框，外观完全交给那里的 CSS
  // （Input 自带的工具类在 utilities 层，优先级高于剪辑页 components 层的样式，盖不过）。
  const Field = className === 'edit-property-field' ? Input : 'input';
  const [draft, setDraft] = useState(formatted);
  useEffect(() => setDraft(formatted), [formatted]);

  function commit() {
    const seconds = Number(draft);
    if (draft.trim() === '' || !Number.isFinite(seconds) || seconds < 0) {
      setDraft(formatted);
      return;
    }
    const nextUs = Math.round(seconds * 1e6);
    if (nextUs === valueUs) {
      setDraft(formatted);
      return;
    }
    if (onCommit(nextUs) === false) setDraft(formatted);
  }

  return (
    <label className={className}>
      {label && <span>{uiText(label)}</span>}
      {prefix && <i aria-hidden="true">{prefix}</i>}
      <Field
        aria-label={ariaLabel}
        type="number"
        min={0}
        step={digits >= 2 ? 0.01 : 0.1}
        disabled={disabled}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          // Esc 放弃输入；不在这里让输入框失焦，否则失焦提交会读到放弃前的草稿。
          if (event.key === 'Escape') setDraft(formatted);
        }}
      />
      {suffix && <i aria-hidden="true">{suffix}</i>}
    </label>
  );
}

/** 只读的一行说明，如“时长 4.63 秒”。 */
export function PropertyFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="edit-property-fact">
      <span>{uiText(label)}</span>
      <strong>{value}</strong>
    </div>
  );
}
