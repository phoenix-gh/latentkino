/**
 * 段落音色推导：根据段落引用的角色、角色默认音色和段落覆盖，算出本段实际带入的参考音频。
 *
 * 只在显示和提交时实时推导，不写回段落；界面标签、提示词适配和任务提交共用这一份规则，
 * 保证 <Audio N>、说话人编号 Sx 与实际上传的音频顺序一致。
 * 只有 Reference 模式能接收参考音频；其他模式只给出警示。
 */
import type { Asset, AssetRef, AssetVersion, Id, Mode, Segment, Workflow } from './domain';

/** MiniMax H3 Reference 节点 ref_audios 的槽位上限（ComfyUI object_info：max 3）。 */
export const MAX_REFERENCE_AUDIOS = 3;

export interface SegmentVoice {
  /** 说话的角色素材。 */
  speakerAssetId: Id;
  voiceAssetId: Id;
  /** 该音色当前采用的版本。 */
  voiceVersionId: Id;
  /** 说话人编号，例如 S1、S2。 */
  speaker: string;
  /** 提示词中的 <Audio N>，从 1 开始。 */
  audioNumber: number;
  source: 'character-default' | 'segment-override';
}

export type SegmentVoiceWarning =
  | { kind: 'mode-unsupported'; speakerAssetIds: Id[] }
  | { kind: 'voice-deleted'; speakerAssetId: Id }
  | { kind: 'voice-not-adopted'; speakerAssetId: Id }
  | { kind: 'over-limit'; droppedSpeakerAssetIds: Id[] };

export interface SegmentVoiceInput {
  mode: Mode;
  references: AssetRef[];
  voiceOverrides?: Segment['voiceOverrides'];
  assets: Asset[];
  versions: AssetVersion[];
  maxAudios?: number;
}

/** 按引用数组顺序列出本段出场的角色（与图片编号、上传顺序一致），同一角色多张图片只算一次。 */
export function referencedCharacters(
  input: Pick<SegmentVoiceInput, 'references' | 'assets' | 'versions'>,
): Asset[] {
  const versionsById = new Map(input.versions.map((version) => [version.id, version]));
  const assetsById = new Map(input.assets.map((asset) => [asset.id, asset]));
  const characters: Asset[] = [];
  for (const reference of input.references) {
    const version = versionsById.get(reference.assetVersionId);
    const owner = version ? assetsById.get(version.assetId) : undefined;
    if (owner?.type !== 'character') continue;
    if (characters.some((character) => character.id === owner.id)) continue;
    characters.push(owner);
  }
  return characters;
}

/**
 * 角色的默认音色。共享角色选用到本集时会生成本集副本（sourceAssetVersionId 指向共享版本），
 * 用户可能在任一处设置音色：先看本集副本，再看角色本身，最后看副本的共享来源。
 */
export function characterDefaultVoice(
  character: Asset,
  input: Pick<SegmentVoiceInput, 'assets' | 'versions'>,
): Id | undefined {
  const ownerOf = (versionId: Id | undefined) =>
    input.versions.find((version) => version.id === versionId)?.assetId;
  const episodeCopy = input.assets.find(
    (asset) =>
      asset.type === 'character' &&
      !asset.deletedAt &&
      asset.id !== character.id &&
      asset.defaultVoiceAssetId &&
      ownerOf(asset.sourceAssetVersionId) === character.id,
  );
  const sourceOwner = input.assets.find(
    (asset) => asset.id === ownerOf(character.sourceAssetVersionId),
  );
  return (
    episodeCopy?.defaultVoiceAssetId ??
    character.defaultVoiceAssetId ??
    sourceOwner?.defaultVoiceAssetId
  );
}

/** 角色在本段应使用的音色素材 id；undefined 表示不带音色。 */
function chosenVoice(character: Asset, input: SegmentVoiceInput) {
  const override = input.voiceOverrides?.[character.id];
  if (override === 'none') return undefined;
  if (override) return { voiceAssetId: override, source: 'segment-override' as const };
  const defaultVoice = characterDefaultVoice(character, input);
  if (defaultVoice) return { voiceAssetId: defaultVoice, source: 'character-default' as const };
  return undefined;
}

export function resolveSegmentVoices(input: SegmentVoiceInput): {
  voices: SegmentVoice[];
  warnings: SegmentVoiceWarning[];
} {
  const characters = referencedCharacters(input);
  const voiced = characters
    .map((character) => ({ character, choice: chosenVoice(character, input) }))
    .filter((item) => item.choice);
  if (input.mode !== 'Reference') {
    const warnings: SegmentVoiceWarning[] = voiced.length
      ? [{ kind: 'mode-unsupported', speakerAssetIds: voiced.map((item) => item.character.id) }]
      : [];
    return { voices: [], warnings };
  }
  const assetsById = new Map(input.assets.map((asset) => [asset.id, asset]));
  const versionIds = new Set(input.versions.map((version) => version.id));
  const maxAudios = input.maxAudios ?? MAX_REFERENCE_AUDIOS;
  const voices: SegmentVoice[] = [];
  const warnings: SegmentVoiceWarning[] = [];
  const dropped: Id[] = [];
  for (const { character, choice } of voiced) {
    const voiceAsset = assetsById.get(choice!.voiceAssetId);
    if (!voiceAsset || voiceAsset.deletedAt || voiceAsset.type !== 'voice') {
      warnings.push({ kind: 'voice-deleted', speakerAssetId: character.id });
      continue;
    }
    const adopted = voiceAsset.adoptedVersionId;
    if (!adopted || !versionIds.has(adopted)) {
      warnings.push({ kind: 'voice-not-adopted', speakerAssetId: character.id });
      continue;
    }
    if (voices.length >= maxAudios) {
      dropped.push(character.id);
      continue;
    }
    const number = voices.length + 1;
    voices.push({
      speakerAssetId: character.id,
      voiceAssetId: voiceAsset.id,
      voiceVersionId: adopted,
      speaker: `S${number}`,
      audioNumber: number,
      source: choice!.source,
    });
  }
  if (dropped.length) warnings.push({ kind: 'over-limit', droppedSpeakerAssetIds: dropped });
  return { voices, warnings };
}

/** 比较提示词适配时与当前的音色带入是否一致。 */
export function voiceSignature(voices: SegmentVoice[]): string {
  return voices.map((voice) => `${voice.speakerAssetId}:${voice.voiceVersionId}`).join('|');
}

/** 视频工作流是否接收参考音频：有音频类列表绑定（如 H3 的 ref_audios）。API 视频模型不接收。 */
export function workflowAcceptsAudio(
  workflow: Pick<Workflow, 'listBindings'> | undefined,
): boolean {
  return !!workflow?.listBindings?.some((binding) => binding.mediaKind === 'audio');
}

/**
 * 已写好的提示词是否基于另一套音色：比较适配时记录的签名与当前推导。
 * 旧提示词没有签名时按“无音色”处理；没有提示词时不提示。
 */
export function promptVoicesChanged(input: {
  segment: Pick<
    Segment,
    'generationMode' | 'references' | 'voiceOverrides' | 'prompts' | 'promptsVoiceSignature'
  >;
  acceptsAudio: boolean;
  assets: Asset[];
  versions: AssetVersion[];
}): boolean {
  const { segment } = input;
  if (!segment.prompts.zh.trim() && !segment.prompts.en.trim()) return false;
  const current = input.acceptsAudio
    ? voiceSignature(
        resolveSegmentVoices({
          mode: segment.generationMode ?? 'T2VA',
          references: segment.references,
          voiceOverrides: segment.voiceOverrides,
          assets: input.assets,
          versions: input.versions,
        }).voices,
      )
    : '';
  return (segment.promptsVoiceSignature ?? '') !== current;
}

/**
 * 恢复历史参数时，按任务快照反推本段音色覆盖：快照里带了音色的角色改用当时的音色素材，
 * 其余出场角色本段不带音色。覆盖只能指向音色素材，若该音色之后换了采用版本，
 * 恢复后会用新版本，并由提示词签名提示重新编写。
 */
export function voiceOverridesFromSnapshot(input: {
  references: AssetRef[];
  voices: SegmentVoice[];
  assets: Asset[];
  versions: AssetVersion[];
}): NonNullable<Segment['voiceOverrides']> {
  const overrides: NonNullable<Segment['voiceOverrides']> = {};
  for (const character of referencedCharacters(input)) {
    const voice = input.voices.find((item) => item.speakerAssetId === character.id);
    overrides[character.id] = voice ? voice.voiceAssetId : 'none';
  }
  return overrides;
}
