import { useRef, useState } from 'react';
import { Button, Field, Modal } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';

/** 将模型的 -1 约定留在参数层，用户通过随机/固定选择生成方式。 */
export function ToolSeedControl({
  seed,
  disabled,
  onChange,
}: {
  seed: number;
  disabled: boolean;
  onChange: (seed: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('0');
  const lastFixedSeed = useRef(0);
  const fixed = seed !== -1;
  const value = Number(draft);
  const valid = draft.trim() !== '' && Number.isInteger(value) && value >= 0 && value <= 2147483647;

  function chooseMode(mode: string) {
    if (mode === 'random') {
      if (fixed) lastFixedSeed.current = seed;
      onChange(-1);
      return;
    }
    setDraft(String(fixed ? seed : lastFixedSeed.current));
    setOpen(true);
  }
  function useFixedSeed() {
    if (!valid || disabled) return;
    lastFixedSeed.current = value;
    onChange(value);
    setOpen(false);
  }

  return (
    <>
      <label className="h3-inline-setting">
        <span>种子</span>
        <NativeSelect
          aria-label="种子模式"
          size="sm"
          value={fixed ? 'fixed' : 'random'}
          selectedLabel={fixed ? '固定' : '随机'}
          disabled={disabled}
          title={
            fixed
              ? `固定种子：${seed}。重复使用同一数值，便于对比和复用。`
              : '随机：每次生成使用不同种子，探索新的效果。'
          }
          onChange={(event) => chooseMode(event.target.value)}
        >
          <option value="random">随机 · 每次生成新变化</option>
          <option value="fixed">固定 · 指定数值，便于复用</option>
          {fixed && <option value="edit">修改固定数值</option>}
        </NativeSelect>
      </label>
      {open && (
        <Modal title="固定种子" onClose={() => setOpen(false)}>
          <p className="muted">固定使用同一种子，便于对比提示词调整，也可填写历史记录中的种子。</p>
          <Field label="种子数值" hint="填写 0～2147483647 之间的整数。">
            <Input
              type="number"
              min={0}
              max={2147483647}
              step={1}
              value={draft}
              aria-invalid={!valid || undefined}
              disabled={disabled}
              onChange={(event) => setDraft(event.target.value)}
            />
          </Field>
          <Button primary disabled={!valid || disabled} onClick={useFixedSeed}>
            使用固定种子
          </Button>
        </Modal>
      )}
    </>
  );
}
