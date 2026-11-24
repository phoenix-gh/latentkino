/**
 * 角色特点输入框：参考图表达不了的身份年龄、身高参照、性格、声音和习惯动作。
 * 它不影响出图，所以不进草稿、不等采纳，停止输入片刻或离开输入框时直接保存到正式素材。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { Asset } from '../../shared/domain';
import { Field, unwrap } from '../../renderer/ui';
import { Textarea } from '../../components/ui/textarea';

const SAVE_DELAY_MS = 800;

const TRAITS_HINT =
  '生成视频时交给视频模型，代替外貌描述（外貌由参考图提供）；写剧本和分镜时也会参考。不影响出图，修改后自动保存，不需要重新生成图片。';

const TRAITS_PLACEHOLDER =
  '身份年龄：35 岁，两个孩子的爸爸\n身高：比 Emma 高半个头\n性格：耐心、爱开玩笑\n声音：温和的成年男声，语速慢';

export function CharacterTraitsField({
  asset,
  disabled,
  onSaved,
}: {
  asset: Asset;
  disabled?: boolean;
  onSaved: () => Promise<void> | void;
}) {
  const [value, setValue] = useState(asset.traits ?? '');
  const [saving, setSaving] = useState(false);
  // 已保存到素材的内容和版本；版本随每次保存更新，避免连续保存时用旧版本号。
  const saved = useRef({ traits: asset.traits ?? '', revision: asset.revision });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const queue = useRef<Promise<void>>(Promise.resolve());

  // 外部更新了素材（例如采纳图片）时同步版本号；输入框里未保存的内容不被覆盖。
  useEffect(() => {
    if (asset.revision <= saved.current.revision) return;
    const unchanged = value === saved.current.traits;
    saved.current = { traits: asset.traits ?? '', revision: asset.revision };
    if (unchanged) setValue(asset.traits ?? '');
    // 只跟随素材版本变化同步，输入中的 value 不触发。
  }, [asset.revision, asset.traits]);

  useEffect(() => () => clearTimeout(timer.current), []);

  /** 保存请求串行执行，每次都用上一次保存后的版本号。 */
  function save(traits: string) {
    clearTimeout(timer.current);
    queue.current = queue.current.then(async () => {
      if (traits === saved.current.traits) return;
      setSaving(true);
      try {
        const result = await unwrap(
          window.studio.assets.updateTraits({
            assetId: asset.id,
            expectedRevision: saved.current.revision,
            traits,
          }),
        );
        saved.current = { traits: result.traits ?? '', revision: result.revision };
        await onSaved();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error), { duration: 3500 });
      } finally {
        setSaving(false);
      }
    });
  }

  function changeTraits(traits: string) {
    setValue(traits);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => save(traits), SAVE_DELAY_MS);
  }

  return (
    <Field label={saving ? uiText('角色特点（保存中…）') : uiText('角色特点')}>
      <Textarea
        aria-label={uiText('角色特点')}
        title={TRAITS_HINT}
        rows={5}
        disabled={disabled}
        placeholder={TRAITS_PLACEHOLDER}
        value={value}
        onChange={(event) => changeTraits(event.target.value)}
        onBlur={() => save(value)}
      />
    </Field>
  );
}
