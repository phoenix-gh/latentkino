/**
 * 角色默认音色：从共享音色中选择，或直接新建一个并关联。
 * Reference 段落引用该角色时会自动带入这段音色；不影响出图，选择后直接保存，不走草稿。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import type { Asset } from '../../shared/domain';
import { isVoiceAsset } from '../../shared/asset-content';
import { Button, Field, unwrap } from '../../renderer/ui';
import { NativeSelect } from '../../components/ui/native-select';
import './voice-assets.css';

const VOICE_HINT =
  'Reference 方式生成视频时，把这段参考音频交给视频模型作为该角色的音色。在「共享素材」中导入或截取参考音频。';

export function CharacterVoiceField({
  asset,
  disabled,
  onSaved,
}: {
  asset: Asset;
  disabled?: boolean;
  onSaved: () => Promise<void> | void;
}) {
  const [voices, setVoices] = useState<Asset[]>([]);
  const [saving, setSaving] = useState(false);

  async function loadVoices() {
    const library = await unwrap(window.studio.assets.list({ projectId: asset.projectId }));
    setVoices(library.assets.filter(isVoiceAsset));
  }

  useEffect(() => {
    void loadVoices().catch(() => {});
    return window.studio.subscribe(() => void loadVoices().catch(() => {}));
  }, [asset.projectId]);

  /** 保存关联；失败时已提示错误，返回 false 供调用方决定后续提示。 */
  async function link(voiceAssetId: string | undefined): Promise<boolean> {
    setSaving(true);
    try {
      await unwrap(
        window.studio.assets.setDefaultVoice({
          assetId: asset.id,
          expectedRevision: asset.revision,
          voiceAssetId,
        }),
      );
      await onSaved();
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error), { duration: 3500 });
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function createAndLink() {
    setSaving(true);
    try {
      const voice = await unwrap(
        window.studio.assets.create({
          projectId: asset.projectId,
          type: 'voice',
          name: `${asset.name}的声音`,
        }),
      );
      const linked = await link(voice.id);
      if (linked)
        toast.success(uiText('已新建并关联音色，请在「共享素材」中导入参考音频。'), {
          duration: 3500,
        });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error), { duration: 3500 });
    } finally {
      setSaving(false);
    }
  }

  const linkedMissing =
    asset.defaultVoiceAssetId && !voices.some((voice) => voice.id === asset.defaultVoiceAssetId);
  return (
    <Field label={saving ? uiText('默认音色（保存中…）') : uiText('默认音色')}>
      <div className="character-voice-field" title={VOICE_HINT}>
        <NativeSelect
          aria-label={uiText('默认音色')}
          disabled={disabled || saving}
          value={asset.defaultVoiceAssetId ?? ''}
          onChange={(event) => void link(event.target.value || undefined)}
        >
          <option value="">{uiText('不使用音色')}</option>
          {linkedMissing && (
            <option value={asset.defaultVoiceAssetId}>{uiText('（音色已删除）')}</option>
          )}
          {voices.map((voice) => (
            <option key={voice.id} value={voice.id}>
              {voice.name}
            </option>
          ))}
        </NativeSelect>
        <Button disabled={disabled || saving} onClick={() => void createAndLink()}>
          <Plus size={16} />
          {uiText('新建音色')}
        </Button>
      </div>
    </Field>
  );
}
