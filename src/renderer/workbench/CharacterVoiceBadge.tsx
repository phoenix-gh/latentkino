/**
 * 角色素材卡上的音色小喇叭：本段出场、设置过音色的角色，在参考素材卡片上显示一个喇叭图标，
 * 悬浮看实际带入的音色、说话人编号和来源；点开可试听、改用其他音色、本段不带音色或恢复角色默认。
 * 修改只写入段落的 voiceOverrides。警示（模式不支持、音色已删除、超出上限、工作流不接收音频）
 * 归到受影响角色的喇叭上：图标变为警示色，原因写在悬浮说明里，不改变卡片布局。
 */
import { uiText } from '../i18n/text';
import { useRef } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import type {
  Asset,
  AssetRef,
  AssetVersion,
  Id,
  Mode,
  Segment,
  Workspace,
} from '../../shared/domain';
import { isVoiceAsset } from '../../shared/asset-content';
import {
  characterDefaultVoice,
  referencedCharacters,
  resolveSegmentVoices,
  type SegmentVoice,
  type SegmentVoiceWarning,
} from '../../shared/segment-voices';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { mediaUrl } from '../ui';
import './character-voice-badge.css';

const NO_AUDIO_TARGET_TEXT = '当前视频工作流不接收参考音频，角色音色不会生效。';

/** 某个出场角色在本段的音色情况，供卡片上的喇叭显示。 */
export interface CharacterVoiceState {
  character: Asset;
  voice?: SegmentVoice;
  voiceAsset?: Asset;
  voiceVersion?: AssetVersion;
  /** 本段对该角色的覆盖：音色素材 id、'none' 或未设置。 */
  override?: Id | 'none';
  /** 来源说明：角色默认、本段指定、本段不带音色或未生效。 */
  label: string;
  /** 只与这个角色有关的警示文字。 */
  warnings: string[];
}

export interface SegmentVoiceStates {
  /** 键为角色素材 id（参考图版本的所属素材）。 */
  byCharacter: Map<Id, CharacterVoiceState>;
  /** 可改用的音色：未删除且有采用版本。 */
  voiceAssets: Asset[];
}

function assetName(assets: Asset[], assetId: string) {
  return assets.find((asset) => asset.id === assetId)?.name ?? uiText('角色');
}

/** 把推导警示转成界面文字；acceptsAudio 为 false 且有音色时追加工作流警示。 */
export function segmentVoiceWarningTexts(
  warnings: SegmentVoiceWarning[],
  assets: Asset[],
  options: { hasVoices: boolean; acceptsAudio: boolean },
): string[] {
  const texts = warnings.map((warning) => {
    if (warning.kind === 'mode-unsupported')
      return uiText('当前生成方式不支持参考音频，角色音色不会生效。');
    if (warning.kind === 'voice-deleted')
      return uiText('{0} 的默认音色已删除。', assetName(assets, warning.speakerAssetId));
    if (warning.kind === 'voice-not-adopted')
      return uiText('{0} 的音色还没有采用版本。', assetName(assets, warning.speakerAssetId));
    const names = warning.droppedSpeakerAssetIds.map((id) => assetName(assets, id)).join('、');
    return uiText('参考音频超过上限，{0} 的音色不会提交。', names);
  });
  if (options.hasVoices && !options.acceptsAudio) texts.push(NO_AUDIO_TARGET_TEXT);
  return texts;
}

/** 一条推导警示是否涉及某个角色。 */
function warningConcerns(warning: SegmentVoiceWarning, characterId: Id) {
  if (warning.kind === 'mode-unsupported') return warning.speakerAssetIds.includes(characterId);
  if (warning.kind === 'over-limit') return warning.droppedSpeakerAssetIds.includes(characterId);
  return warning.speakerAssetId === characterId;
}

/**
 * 按段落的引用、生成方式和覆盖，算出每个出场角色的音色情况。
 * 只列出设置过默认音色或本段有覆盖的角色；没有音色的角色卡片不显示喇叭。
 */
export function segmentVoiceStates(input: {
  workspace: Workspace;
  mode: Mode;
  references: AssetRef[];
  voiceOverrides?: Segment['voiceOverrides'];
  acceptsAudio: boolean;
}): SegmentVoiceStates {
  const { workspace } = input;
  const resolveInput = {
    mode: input.mode,
    references: input.references,
    voiceOverrides: input.voiceOverrides,
    assets: workspace.assets,
    versions: workspace.assetVersions,
  };
  const { voices, warnings } = resolveSegmentVoices(resolveInput);
  const byCharacter = new Map<Id, CharacterVoiceState>();
  for (const character of referencedCharacters(resolveInput)) {
    const override = input.voiceOverrides?.[character.id];
    if (!override && !characterDefaultVoice(character, resolveInput)) continue;
    const voice = voices.find((item) => item.speakerAssetId === character.id);
    const label =
      override === 'none'
        ? uiText('本段不带音色')
        : voice?.source === 'segment-override'
          ? uiText('本段指定')
          : voice
            ? uiText('角色默认')
            : uiText('未生效');
    const characterWarnings = segmentVoiceWarningTexts(
      warnings.filter((warning) => warningConcerns(warning, character.id)),
      workspace.assets,
      { hasVoices: !!voice, acceptsAudio: input.acceptsAudio },
    );
    byCharacter.set(character.id, {
      character,
      voice,
      voiceAsset: voice
        ? workspace.assets.find((asset) => asset.id === voice.voiceAssetId)
        : undefined,
      voiceVersion: voice
        ? workspace.assetVersions.find((version) => version.id === voice.voiceVersionId)
        : undefined,
      override,
      label,
      warnings: characterWarnings,
    });
  }
  const voiceAssets = workspace.assets.filter(
    (asset) => isVoiceAsset(asset) && !asset.deletedAt && asset.adoptedVersionId,
  );
  return { byCharacter, voiceAssets };
}

/** 修改一个角色的本段覆盖，返回新的 voiceOverrides；undefined 表示恢复角色默认。 */
export function withVoiceOverride(
  current: Segment['voiceOverrides'],
  characterId: Id,
  value: Id | 'none' | undefined,
): Segment['voiceOverrides'] {
  const next = { ...current };
  if (value === undefined) delete next[characterId];
  else next[characterId] = value;
  return Object.keys(next).length ? next : undefined;
}

/** 卡片上的喇叭按钮与菜单。className 由所在卡片决定摆放位置。 */
export function CharacterVoiceBadge({
  state,
  voiceAssets,
  className,
  disabled,
  onChange,
}: {
  state: CharacterVoiceState;
  voiceAssets: Asset[];
  className?: string;
  disabled?: boolean;
  onChange: (value: Id | 'none' | undefined) => void;
}) {
  const player = useRef<HTMLAudioElement | null>(null);
  const { character, voice, voiceAsset, voiceVersion, override, label, warnings } = state;
  const muted = override === 'none' || !voice;
  const summary = [
    voiceAsset ? `${voiceAsset.name}${voice ? ` · ${voice.speaker}` : ''}` : undefined,
    label,
  ]
    .filter(Boolean)
    .join(' · ');
  const title = [uiText('音色：{0}', summary), ...warnings].join('\n');

  function preview(fileId: string) {
    player.current?.pause();
    const audio = new Audio(mediaUrl(fileId));
    player.current = audio;
    void audio.play();
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <button
            type="button"
            className={[
              'character-voice-badge',
              warnings.length ? 'has-warning' : '',
              muted ? 'is-muted' : '',
              className ?? '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-label={uiText('音色 {0}：{1}', character.name, summary)}
            title={title}
            // 卡片本身可拖动、可右键；点喇叭只打开音色菜单。
            draggable={false}
            onContextMenu={(event) => event.stopPropagation()}
          />
        }
      >
        {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {uiText('{0} 的音色{1}', character.name, summary ? ` · ${summary}` : '')}
          </DropdownMenuLabel>
          {voiceVersion && (
            <DropdownMenuItem onSelect={() => preview(voiceVersion.fileId)}>
              {uiText('试听')}
            </DropdownMenuItem>
          )}
          {voiceAssets
            .filter((asset) => asset.id !== voice?.voiceAssetId)
            .map((asset) => (
              <DropdownMenuItem key={asset.id} onSelect={() => onChange(asset.id)}>
                {uiText('改用 {0}', asset.name)}
              </DropdownMenuItem>
            ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {override !== 'none' && (
            <DropdownMenuItem onSelect={() => onChange('none')}>
              {uiText('本段不带音色')}
            </DropdownMenuItem>
          )}
          {override !== undefined && (
            <DropdownMenuItem onSelect={() => onChange(undefined)}>
              {uiText('恢复角色默认')}
            </DropdownMenuItem>
          )}
        </DropdownMenuGroup>
        {warnings.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {warnings.map((text) => (
                <DropdownMenuLabel key={text} className="character-voice-warning-text">
                  {text}
                </DropdownMenuLabel>
              ))}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
