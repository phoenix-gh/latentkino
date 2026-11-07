import React, { useEffect, useState } from 'react';
import { Input } from '../../components/ui/input';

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
}: {
  label: string;
  ariaLabel: string;
  valueUs: number;
  disabled?: boolean;
  /** 返回 false 表示数值不可用（如超出素材范围），输入框恢复原值。 */
  onCommit: (valueUs: number) => boolean | void;
}) {
  const formatted = (valueUs / 1e6).toFixed(2);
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
    <label className="edit-property-field">
      <span>{label}</span>
      <Input
        aria-label={ariaLabel}
        type="number"
        min={0}
        step={0.01}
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
    </label>
  );
}

/** 只读的一行说明，如“时长 4.63 秒”。 */
export function PropertyFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="edit-property-fact">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
