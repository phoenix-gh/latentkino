/**
 * 分镜段内容编辑：生成视频前必须确定的部分。一个分镜段可含多个快切镜头，对应一次视频生成。
 *
 * 依次为参考素材、画面与动作文字、视频生成方式。文字可 @ 引用本段的参考素材，
 * 参考素材的顺序即参考生视频提交的图片顺序。
 */
import { uiText, uiError } from '../../renderer/i18n/text';
import { useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Plus,
  Trash2,
  TriangleAlert,
  WandSparkles,
  X,
} from 'lucide-react';
import type { Segment, Workspace } from '../../shared/domain';
import {
  CharacterVoiceBadge,
  segmentVoiceStates,
  withVoiceOverride,
} from '../../renderer/workbench/CharacterVoiceBadge';
import { Button, MediaImage, unwrap } from '../../renderer/ui';
import { toast } from 'sonner';
import type { ShotAction } from './ShotTermPicker';
import { Input } from '../../components/ui/input';
import { ReferenceDescriptionEditor } from '../assets/ReferenceDescriptionEditor';
import { LAST_FRAME_ID, type BoardRoll, type BoardShot } from './types';
import {
  boardReferences,
  missingReferenceNames,
  referenceMentionChoices,
  shotWithReferences,
} from './board-view';
import {
  adoptedKeyframes,
  adoptsGrid,
  autoShotMode,
  SHOT_MODE_LABELS,
  shotModeIssue,
  shotModesFor,
  type ShotMode,
} from './shot-mode';
import { panelsFromBeats } from './panels';
import { ReferenceRetentionDialog } from './ReferenceRetentionDialog';
import { ActionMenu } from '../../components/action-menu/ActionMenu';
import {
  RETENTION_LABELS,
  RETENTION_LEVELS,
  defaultRetentionLevel,
  resolveReferenceRetention,
  type ReferenceRetention,
} from '../../shared/reference-retention';
import { beatsSeconds, withTotalSeconds } from './shot-beats';
import {
  ShotTimelineEditor,
  type KeyframeAction,
  type KeyframeThumbnail,
} from './ShotTimelineEditor';
import type { ShotBeat } from './types';

type ShotContentPanelProps = {
  workspace: Workspace;
  shot: BoardShot;
  index: number;
  count: number;
  busy: boolean;
  structuralBusy: boolean;
  supportsReference: boolean;
  /** 时长不符合当前视频工作流限制的原因。 */
  durationHint?: string;
  onChange: (patch: Partial<BoardShot>) => void;
  onMove: (order: number) => void;
  onRemove: () => void;
  /** 打开“复制分镜段”对话框，可复制到同一项目的其他视频。 */
  onCopy: () => void;
  onPickReferences: () => void;
  /** 点参考素材缩略图查看大图。 */
  onZoomReference: (fileId: string, name: string) => void;
  /** 本分镜段对应的视频段落；角色音色覆盖保存在段落上，尚未保存的新分镜段为空。 */
  voiceSegment?: Segment;
  /** 当前视频方案是否接收参考音频（ComfyUI 工作流有音频列表绑定）。 */
  acceptsAudio: boolean;
  /** 修改本段对角色默认音色的覆盖，直接保存到段落。 */
  onVoiceOverridesChange: (segment: Segment, voiceOverrides: Segment['voiceOverrides']) => void;
  onSupplement: () => void;
  /** 右侧分镜图栏正在编辑的关键帧所属镜头。 */
  selectedBeatId?: string;
  keyframeThumbnail: (beat: ShotBeat) => KeyframeThumbnail | undefined;
  onSelectKeyframe: (beatId: string) => void;
  onKeyframeAction: (beatId: string, action: KeyframeAction) => void;
  /** 本段已有视频可以预览。 */
  canPlayBeats: boolean;
  /** 正在按简述重写本段镜头；此时按钮变为取消。 */
  rewriting: boolean;
  onRewriteShots: () => void;
  onPlayBeat: (beat: ShotBeat) => void;
};

export function ShotContentPanel({
  workspace,
  shot,
  index,
  count,
  busy,
  structuralBusy,
  supportsReference,
  durationHint,
  onChange,
  onMove,
  onRemove,
  onCopy,
  onPickReferences,
  onZoomReference,
  voiceSegment,
  acceptsAudio,
  onVoiceOverridesChange,
  onSupplement,
  selectedBeatId,
  keyframeThumbnail,
  onSelectKeyframe,
  onKeyframeAction,
  canPlayBeats,
  onPlayBeat,
  rewriting,
  onRewriteShots,
}: ShotContentPanelProps) {
  const references = boardReferences(workspace, shot);
  const mentionChoices = referenceMentionChoices(references);

  /** 双击文字里的素材标签：按版本 id 找到参考素材的图片，和点缩略图一样查看大图。 */
  function openMention(versionId: string) {
    const reference = references.find((item) => item.versionId === versionId);
    const fileId = reference?.version?.fileId;
    if (fileId) onZoomReference(fileId, reference.asset?.name ?? uiText('素材'));
  }
  const missing = missingReferenceNames(workspace, shot);

  return (
    <section className="board-content" aria-label={uiText('分镜段内容编辑')}>
      <header className="board-content-heading">
        <span className="board-content-index">{String(index + 1).padStart(2, '0')}</span>
        <Input
          aria-label={uiText('分镜段名称')}
          className="board-title-input"
          disabled={busy}
          value={shot.title}
          onChange={(event) => onChange({ title: event.target.value })}
        />
        <label
          className={`board-seconds${durationHint ? ' is-warning' : ''}`}
          title={durationHint && uiError(durationHint)}
        >
          <DurationInput
            seconds={shot.seconds}
            disabled={busy}
            onCommit={(seconds) => {
              const shots = withTotalSeconds(shot.shots, seconds);
              onChange({ shots, seconds: beatsSeconds(shots) });
            }}
          />
          {uiText('秒')}
          {durationHint && <TriangleAlert size={15} aria-label={uiError(durationHint)} />}
        </label>
        <RollSwitch roll={shot.roll} disabled={busy} onChange={(roll) => onChange({ roll })} />
        <div className="board-tools">
          <Button
            small
            disabled={busy || structuralBusy || index === 0}
            aria-label={uiText('分镜段前移')}
            onClick={() => onMove(index - 1)}
          >
            <ArrowUp size={15} />
          </Button>
          <Button
            small
            disabled={busy || structuralBusy || index === count - 1}
            aria-label={uiText('分镜段后移')}
            onClick={() => onMove(index + 1)}
          >
            <ArrowDown size={15} />
          </Button>
          <Button
            small
            disabled={busy || structuralBusy}
            aria-label={uiText('复制分镜段')}
            title={uiText('复制到本视频或同一项目的其他视频')}
            onClick={onCopy}
          >
            <Copy size={15} />
          </Button>
          <Button
            small
            disabled={busy || structuralBusy}
            aria-label={uiText('移除当前分镜段')}
            onClick={onRemove}
          >
            <Trash2 size={15} />
          </Button>
        </div>
      </header>

      {shot.roll === 'b-roll' && (
        <label className="board-insert-point">
          <span title={uiText('剪辑时“按标注插入”会把这一段插在这句台词说完的地方')}>
            {uiText('插入点（原句）')}
          </span>
          <Input
            aria-label={uiText('插入点（原句）')}
            disabled={busy}
            value={shot.sourceLine ?? ''}
            placeholder={uiText('主线里的一句台词，剪辑时插在它说完处；空着表示手动放')}
            onChange={(event) => onChange({ sourceLine: event.target.value })}
          />
        </label>
      )}

      <BoardBlock
        step={1}
        title={uiText('参考素材')}
        purpose={uiText('保持角色、场景和产品外观一致；顺序即提交给视频模型的图1、图2…')}
        action={
          <Button small disabled={busy} onClick={onPickReferences}>
            <Plus size={15} />
            {uiText('选择素材')}
          </Button>
        }
      >
        <ReferenceStrip
          shot={shot}
          workspace={workspace}
          busy={busy}
          onChange={onChange}
          onPick={onPickReferences}
          onZoom={onZoomReference}
          voiceSegment={voiceSegment}
          acceptsAudio={acceptsAudio}
          onVoiceOverridesChange={onVoiceOverridesChange}
        />
        {missing.length > 0 && (
          <div className="board-missing" aria-label={uiText('待补充素材')}>
            <span>{uiText('规划中提到但还没有图片：')}</span>
            {missing.map((name) => (
              <span className="board-missing-name" key={name}>
                {name}
                <button
                  type="button"
                  disabled={busy}
                  aria-label={uiText('移除缺失引用 {0}', name)}
                  title={uiText('不再需要这个素材')}
                  onClick={() =>
                    onChange({
                      assetNames: shot.assetNames?.filter((item) => item !== name),
                      missingAssetNames: shot.missingAssetNames?.filter((item) => item !== name),
                    })
                  }
                >
                  <X size={12} />
                </button>
              </span>
            ))}
            <Button small disabled={busy} onClick={onSupplement}>
              {uiText('补充素材')}
            </Button>
          </div>
        )}
      </BoardBlock>

      <BoardBlock
        step={2}
        title={uiText('分镜段内容')}
        purpose={uiText(
          '生成本段视频提示词的依据：先写本段故事，再逐个镜头写表演；输入 @ 引用参考素材',
        )}
      >
        <div className="board-text-field">
          <div className="board-text-editor is-description">
            <div className="board-text-editor-header">
              <span className="board-text-label">{uiText('本段简述')}</span>
              <button
                type="button"
                className="board-text-inline-action"
                title={
                  rewriting
                    ? uiText('取消按简述重写镜头')
                    : uiText('按本段简述重新生成下面的镜头，本段时长不变')
                }
                disabled={(busy && !rewriting) || !shot.description.trim()}
                onClick={onRewriteShots}
              >
                {rewriting ? <X size={12} /> : <WandSparkles size={12} />}
                {rewriting ? uiText('取消重写') : uiText('按简述重写镜头')}
              </button>
            </div>
            <ReferenceDescriptionEditor
              label={uiText('本段简述')}
              placeholder={uiText('一两句话讲清本段故事：从什么状态开始、发生了什么、结果是什么')}
              emptyHint={uiText('先选择参考素材，再输入 @ 引用')}
              menuLabel={uiText('选择引用素材')}
              value={shot.description}
              onChange={(description) => onChange({ description })}
              choices={mentionChoices}
              onMentionOpen={openMention}
              disabled={busy}
            />
          </div>
        </div>
        <div className="board-text-field">
          <div className="board-text-label-row">
            <span className="board-text-label">{uiText('镜头')}</span>
            <PanelBadge shot={shot} />
          </div>
          <ShotTimelineEditor
            beats={shot.shots}
            transition={shot.transition}
            ambience={shot.ambience}
            choices={mentionChoices}
            disabled={busy}
            aspectRatio={workspace.video.spec.aspectRatio}
            selectedBeatId={selectedBeatId}
            keyframeThumbnail={keyframeThumbnail}
            onChange={onChange}
            onSelectKeyframe={onSelectKeyframe}
            onKeyframeAction={onKeyframeAction}
            canPlay={canPlayBeats}
            onMentionOpen={openMention}
            onPlay={onPlayBeat}
          />
          {shot.generationMode === 'FL2VA' && (
            <LastFrameSlot
              shot={shot}
              busy={busy}
              aspectRatio={workspace.video.spec.aspectRatio}
              selected={selectedBeatId === LAST_FRAME_ID}
              thumbnail={keyframeThumbnail}
              onSelect={() => onSelectKeyframe(LAST_FRAME_ID)}
              onAction={(action) => onKeyframeAction(LAST_FRAME_ID, action)}
            />
          )}
        </div>
      </BoardBlock>

      <BoardBlock
        step={3}
        title={uiText('视频生成方式')}
        purpose={uiText('决定下一步生成视频时提交哪些图片')}
      >
        <ShotModePicker
          shot={shot}
          busy={busy}
          modes={shotModesFor(workspace.video.productionMode)}
          supportsReference={supportsReference}
          onChange={(generationMode) => onChange({ generationMode })}
        />
      </BoardBlock>
    </section>
  );
}

const ROLL_OPTIONS: { value: BoardRoll; label: string; hint: string }[] = [
  { value: 'a-roll', label: 'A-roll', hint: '主线：进入成片剪辑时铺进视频轨' },
  {
    value: 'b-roll',
    label: 'B-roll',
    hint: '补充镜头（如讲解）：不自动铺进视频轨，剪辑时按标注插入或手动拖入',
  },
];

/** 分镜段的剪辑用途：A-roll 主线或 B-roll 补充镜头，缺省 A-roll。 */
function RollSwitch({
  roll,
  disabled,
  onChange,
}: {
  roll: BoardShot['roll'];
  disabled: boolean;
  onChange: (roll: BoardRoll) => void;
}) {
  const current = roll ?? 'a-roll';
  return (
    <div className="board-roll-switch" role="group" aria-label={uiText('剪辑用途')}>
      {ROLL_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          disabled={disabled}
          title={uiText(option.hint)}
          aria-pressed={current === option.value}
          onClick={() => {
            if (current !== option.value) onChange(option.value);
          }}
        >
          {uiText(option.label)}
        </button>
      ))}
    </div>
  );
}

function BoardBlock({
  step,
  title,
  purpose,
  action,
  children,
}: {
  step: number;
  title: string;
  purpose: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="board-block" aria-label={title}>
      <div className="board-block-heading">
        <span className="board-block-step">{step}</span>
        <h3>{title}</h3>
        <span className="board-block-purpose">{purpose}</span>
        {action}
      </div>
      {children}
    </section>
  );
}

/** 参考素材条：拖动调整顺序，序号随顺序变化，文字中的引用按素材绑定不受影响。 */
function ReferenceStrip({
  workspace,
  shot,
  busy,
  onChange,
  onPick,
  onZoom,
  voiceSegment,
  acceptsAudio,
  onVoiceOverridesChange,
}: {
  workspace: Workspace;
  shot: BoardShot;
  busy: boolean;
  onChange: (patch: Partial<BoardShot>) => void;
  onPick: () => void;
  onZoom: (fileId: string, name: string) => void;
  voiceSegment?: Segment;
  acceptsAudio: boolean;
  onVoiceOverridesChange: (segment: Segment, voiceOverrides: Segment['voiceOverrides']) => void;
}) {
  const draggingId = useRef('');
  const [retentionVersionId, setRetentionVersionId] = useState('');
  // 卡片右键菜单的位置，以及缩略图中心（“复制图片”按这个位置复制，和系统菜单一样）。
  const [cardMenu, setCardMenu] = useState<{
    versionId: string;
    left: number;
    top: number;
    image?: { x: number; y: number };
  }>();
  const references = boardReferences(workspace, shot);
  const editingRetention = references.find(
    (reference) => reference.versionId === retentionVersionId,
  );
  const menuReference = references.find((reference) => reference.versionId === cardMenu?.versionId);
  // 角色音色按中栏当前的参考素材推导（含未保存的增删），生成方式和覆盖取自已保存的段落。
  const voiceStates = voiceSegment
    ? segmentVoiceStates({
        workspace,
        mode: voiceSegment.generationMode ?? 'T2VA',
        references: shot.referenceVersionIds.map((assetVersionId, slot) => ({
          assetVersionId,
          role: '',
          slot,
        })),
        voiceOverrides: voiceSegment.voiceOverrides,
        acceptsAudio,
      })
    : undefined;

  function moveReference(versionId: string, to: number) {
    const ids = [...shot.referenceVersionIds];
    const from = ids.indexOf(versionId);
    if (from < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    onChange({ referenceVersionIds: ids });
  }

  function removeReference(versionId: string) {
    const { [versionId]: _removed, ...retention } = shot.referenceRetention ?? {};
    onChange({
      ...shotWithReferences(
        workspace,
        shot,
        shot.referenceVersionIds.filter((id) => id !== versionId),
      ),
      referenceRetention: retention,
    });
  }

  /**
   * 卡片右键菜单：复制图片（替代被接管的系统右键菜单），以及“参考方式”二级菜单。
   * 参考方式里直接选方式时用这个方式的默认说明，原来为别的方式写的说明不再适用；
   * 要改说明从“编辑保留说明…”进入。生成或编写进行中只能复制图片。
   */
  function cardActions(
    reference: (typeof references)[number],
    image?: { x: number; y: number },
  ): ShotAction[] {
    const actions: ShotAction[] = [];
    if (image && reference.version?.fileId)
      actions.push({ label: uiText('复制图片'), onSelect: () => void copyImage(image) });
    if (busy || !reference.asset) return actions;
    const assetDefault = reference.asset.defaultReferenceRetention;
    const effectiveDefault = resolveReferenceRetention(
      undefined,
      reference.asset.type,
      assetDefault,
    );
    const current = resolveReferenceRetention(
      shot.referenceRetention?.[reference.versionId],
      reference.asset.type,
      assetDefault,
    ).level;
    const levels = RETENTION_LEVELS.map((level) => ({
      label: RETENTION_LABELS[level],
      checked: level === current,
      onSelect: () => {
        if (level === current) return;
        const next = level === effectiveDefault.level ? undefined : { level };
        saveRetention(reference.versionId, next);
      },
    }));
    actions.push({
      label: uiText('参考方式'),
      onSelect: () => {},
      children: [
        ...levels,
        {
          label: uiText('编辑保留说明…'),
          onSelect: () => setRetentionVersionId(reference.versionId),
        },
      ],
    });
    return actions;
  }

  async function copyImage(image: { x: number; y: number }) {
    try {
      await unwrap(window.studio.desktop.copyImageAt(image));
      toast.success(uiText('已复制图片。'));
    } catch (reason) {
      toast.error(
        uiText('复制图片失败：{0}', reason instanceof Error ? reason.message : String(reason)),
      );
    }
  }

  /** 保存一张参考图的参考方式；undefined 表示恢复默认的完整保留。 */
  function saveRetention(versionId: string, retention: ReferenceRetention | undefined) {
    const { [versionId]: _previous, ...others } = shot.referenceRetention ?? {};
    onChange({ referenceRetention: retention ? { ...others, [versionId]: retention } : others });
  }

  if (!references.length)
    return (
      <button type="button" className="board-reference-empty" disabled={busy} onClick={onPick}>
        {uiText('还没有参考素材。纯文字生成可以留空；需要固定角色、场景或产品外观时请选择素材。')}
      </button>
    );

  return (
    <>
      <ol className="board-reference-strip" aria-label={uiText('参考素材顺序')}>
        {references.map((reference, index) => {
          const name = reference.asset?.name ?? uiText('素材已不可用');
          const fileId = reference.version?.fileId;
          const retention = resolveReferenceRetention(
            shot.referenceRetention?.[reference.versionId],
            reference.asset?.type ?? '',
            reference.asset?.defaultReferenceRetention,
          );
          // 音色覆盖按参考图版本的所属素材记录，与段落音色推导一致。
          const voiceOwnerId = reference.version?.assetId;
          const voiceState = voiceOwnerId ? voiceStates?.byCharacter.get(voiceOwnerId) : undefined;
          return (
            <li
              key={reference.versionId}
              className="board-reference-item"
              draggable={!busy}
              onDragStart={() => {
                draggingId.current = reference.versionId;
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                moveReference(draggingId.current, index);
              }}
              title={uiText('拖动调整顺序，右键复制图片或设置参考方式')}
              onContextMenu={(event) => {
                event.preventDefault();
                const preview = event.currentTarget
                  .querySelector('.board-reference-preview img')
                  ?.getBoundingClientRect();
                const image = preview
                  ? { x: preview.left + preview.width / 2, y: preview.top + preview.height / 2 }
                  : undefined;
                if (!cardActions(reference, image).length) return;
                setCardMenu({
                  versionId: reference.versionId,
                  left: event.clientX,
                  top: event.clientY,
                  image,
                });
              }}
            >
              <button
                type="button"
                className="board-reference-preview"
                aria-label={uiText('查看大图 {0}', name)}
                title={uiText('点击查看大图，拖动调整顺序')}
                disabled={!fileId}
                onClick={() => fileId && onZoom(fileId, name)}
              >
                <MediaImage fileId={fileId} alt={name} />
              </button>
              <span className="board-reference-order">{uiText('图{0}', index + 1)}</span>
              <span className="board-reference-name">
                {name}
                {reference.versionNumber > 0 && <small> v{reference.versionNumber}</small>}
              </span>
              {(retention.level !== 'fully_preserved' ||
                retention.level !== defaultRetentionLevel(reference.asset?.type ?? '')) && (
                <span
                  className="board-reference-retention"
                  aria-label={uiText(
                    '参考方式 {0}：{1}',
                    name,
                    uiText(RETENTION_LABELS[retention.level]),
                  )}
                  title={uiText('参考生视频时：{0}', retention.note)}
                >
                  {uiText(RETENTION_LABELS[retention.level])}
                </span>
              )}
              <button
                type="button"
                className="board-reference-remove"
                disabled={busy}
                aria-label={uiText('移除参考素材 {0}', name)}
                onClick={() => removeReference(reference.versionId)}
              >
                <X size={13} />
              </button>
              {voiceSegment && voiceStates && voiceState && (
                <CharacterVoiceBadge
                  className="board-reference-voice"
                  state={voiceState}
                  voiceAssets={voiceStates.voiceAssets}
                  disabled={busy}
                  onChange={(value) =>
                    onVoiceOverridesChange(
                      voiceSegment,
                      withVoiceOverride(
                        voiceSegment.voiceOverrides,
                        voiceState.character.id,
                        value,
                      ),
                    )
                  }
                />
              )}
            </li>
          );
        })}
      </ol>
      {cardMenu && menuReference && (
        <ActionMenu
          left={cardMenu.left}
          top={cardMenu.top}
          label={uiText('参考素材：{0}', menuReference.asset?.name ?? uiText('素材已不可用'))}
          actions={cardActions(menuReference, cardMenu.image)}
          onClose={() => setCardMenu(undefined)}
        />
      )}
      {editingRetention?.asset && (
        <ReferenceRetentionDialog
          name={editingRetention.asset.name}
          assetType={editingRetention.asset.type}
          value={shot.referenceRetention?.[editingRetention.versionId]}
          defaultRetention={editingRetention.asset.defaultReferenceRetention}
          onSave={(retention) => saveRetention(editingRetention.versionId, retention)}
          onClose={() => setRetentionVersionId('')}
        />
      )}
    </>
  );
}

/** 镜头能否排成宫格：固定位置的徽标，失败原因放在悬浮说明里，不改变编辑区布局。 */
function PanelBadge({ shot }: { shot: BoardShot }) {
  const parsed = panelsFromBeats(shot.shots, shot.seconds);
  const text = parsed.ok
    ? uiText('{0} 格 · {1}×{2}', parsed.panels.length, parsed.rows, parsed.cols)
    : uiText('无法排成宫格');
  const title = parsed.ok
    ? uiText('宫格故事板一个镜头一格')
    : uiText('{0}宫格故事板要求每个镜头至少 2 秒。', parsed.reason);
  return (
    <span
      className={`board-panel-badge${parsed.ok ? '' : ' is-warning'}`}
      data-testid="board-panel-badge"
      title={title}
    >
      {text}
    </span>
  );
}

/**
 * 首尾帧方式下的段尾帧：显示在最后一个镜头下方，添加后在右侧分镜图栏生成或选择图片。
 * 缩略图沿用镜头关键帧的取法，传入一个以保留 id 挂着段尾帧的镜头。
 */
function LastFrameSlot({
  shot,
  busy,
  aspectRatio,
  selected,
  thumbnail,
  onSelect,
  onAction,
}: {
  shot: BoardShot;
  busy: boolean;
  aspectRatio: string;
  selected: boolean;
  thumbnail: ShotContentPanelProps['keyframeThumbnail'];
  onSelect: () => void;
  onAction: (action: 'add' | 'remove') => void;
}) {
  const lastBeat = shot.shots.at(-1);
  if (!shot.lastFrame || !lastBeat)
    return (
      <div className="board-last-frame">
        <span>{uiText('尾帧')}</span>
        <Button small disabled={busy || !lastBeat} onClick={() => onAction('add')}>
          <Plus size={14} />
          {uiText('添加尾帧')}
        </Button>
      </div>
    );
  const image = thumbnail({ ...lastBeat, id: LAST_FRAME_ID, keyframe: shot.lastFrame });
  return (
    <div className="board-last-frame">
      <span>{uiText('尾帧')}</span>
      <button
        type="button"
        className="shot-timeline-keyframe"
        style={{ aspectRatio: aspectRatio.replace(':', '/') }}
        aria-label={uiText('编辑尾帧')}
        aria-pressed={selected}
        title={uiText('在右侧分镜图栏编辑段尾帧')}
        disabled={busy}
        onClick={onSelect}
      >
        <MediaImage fileId={image?.fileId} alt={uiText('尾帧')} />
        {image && (
          <span className="shot-timeline-keyframe-badges">
            <span>{uiText(image.status)}</span>
          </span>
        )}
      </button>
      <Button
        small
        disabled={busy}
        aria-label={uiText('移除尾帧')}
        onClick={() => onAction('remove')}
      >
        <X size={14} />
      </Button>
    </div>
  );
}

const MODE_EXPLANATIONS: Record<ShotMode, (shot: BoardShot) => string> = {
  T2VA: () => uiText('只根据文字生成视频，不提交图片。'),
  I2VA: () => uiText('以 Shot 1 的首帧作为视频开头的画面；参考素材保留在段落中，之后可切换使用。'),
  FL2VA: () => uiText('以 Shot 1 的首帧开头、段尾帧收尾，生成两帧之间的过程；参考素材不提交。'),
  Reference: (shot) => {
    const keyframes = adoptedKeyframes(shot).length;
    const parts = [
      shot.referenceVersionIds.length
        ? uiText(
            '按顺序提交 {0} 张参考素材（图1…图{1}），保持外观一致',
            shot.referenceVersionIds.length,
            shot.referenceVersionIds.length,
          )
        : '',
      keyframes ? uiText('{0} 张关键帧各自锚定所属镜头', keyframes) : '',
      adoptsGrid(shot) ? uiText('宫格故事板仅参考镜头设计') : '',
    ].filter(Boolean);
    return `${parts.join('；')}。`;
  },
};

/** 生成方式：默认自动判断，也可手动指定；缺少必需素材的方式不可选。 */
function ShotModePicker({
  shot,
  busy,
  modes,
  supportsReference,
  onChange,
}: {
  shot: BoardShot;
  busy: boolean;
  /** 当前制作方式可选的方式（首尾帧只对自由创作开放）。 */
  modes: ShotMode[];
  supportsReference: boolean;
  onChange: (mode: ShotMode | undefined) => void;
}) {
  const autoMode = autoShotMode(shot, supportsReference);
  const mode = shot.generationMode ?? autoMode;
  const issue = shotModeIssue(mode, shot, supportsReference);
  const grid = adoptsGrid(shot);
  const unavailable: Partial<Record<ShotMode, string>> = {
    I2VA: grid
      ? uiText('宫格故事板不能作为首帧')
      : adoptedKeyframes(shot)[0]?.isFirstFrame
        ? undefined
        : uiText('需要在 Shot 1 采用关键帧并设为首帧'),
    Reference:
      shot.referenceVersionIds.length || grid || adoptedKeyframes(shot).length
        ? undefined
        : uiText('需要先选择参考素材或添加关键帧'),
  };
  const referenceIgnored =
    !shot.generationMode && autoMode === 'T2VA' && shot.referenceVersionIds.length > 0;
  const explanation = issue
    ? uiText(issue)
    : referenceIgnored
      ? uiText(
          '当前视频工作流不支持参考生视频，参考素材不会提交；可在视频设置中更换工作流，或手动指定。',
        )
      : MODE_EXPLANATIONS[mode](shot);

  return (
    <div className="board-mode">
      <div className="board-mode-options" role="radiogroup" aria-label={uiText('视频生成方式')}>
        <label className={!shot.generationMode ? 'is-checked' : ''}>
          <input
            type="radio"
            name="board-shot-mode"
            disabled={busy}
            checked={!shot.generationMode}
            onChange={() => onChange(undefined)}
          />
          {uiText('自动（{0}）', uiText(SHOT_MODE_LABELS[autoMode]))}
        </label>
        {modes.map((option) => (
          <label
            key={option}
            className={shot.generationMode === option ? 'is-checked' : ''}
            title={unavailable[option]}
          >
            <input
              type="radio"
              name="board-shot-mode"
              disabled={busy || (!!unavailable[option] && shot.generationMode !== option)}
              checked={shot.generationMode === option}
              onChange={() => onChange(option)}
            />
            {uiText(SHOT_MODE_LABELS[option])}
          </label>
        ))}
      </div>
      <p className={`board-mode-explanation${issue || referenceIgnored ? ' is-warning' : ''}`}>
        {explanation}
      </p>
    </div>
  );
}

/**
 * 分镜段总时长：改动落在最后一个镜头的结束时间上，与镜头列表保持一致。
 * 输入时只改草稿，失焦或回车才提交，避免输入“1”到“12”之间的中间值改动镜头。
 */
function DurationInput({
  seconds,
  disabled,
  onCommit,
}: {
  seconds: number;
  disabled: boolean;
  onCommit: (seconds: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  function commit() {
    if (draft === null) return;
    const parsed = Number(draft);
    setDraft(null);
    if (draft.trim() && Number.isFinite(parsed) && parsed > 0) onCommit(Math.min(parsed, 600));
  }

  return (
    <Input
      aria-label={uiText('时长（秒）')}
      type="number"
      min={1}
      max={600}
      title={uiText('改总时长会移动最后一个镜头的结束时间')}
      disabled={disabled}
      value={draft ?? seconds}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        } else if (event.key === 'Escape') setDraft(null);
      }}
    />
  );
}
