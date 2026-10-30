/**
 * 分镜段内容编辑：生成视频前必须确定的部分。一个分镜段可含多个快切镜头，对应一次视频生成。
 *
 * 依次为参考素材、画面与动作文字、视频生成方式。文字可 @ 引用本段的参考素材，
 * 参考素材的顺序即参考生视频提交的图片顺序。
 */
import { useRef, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2, TriangleAlert, X } from 'lucide-react';
import type { Workspace } from '../../shared/domain';
import { Button, MediaImage } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { ReferenceDescriptionEditor } from '../assets/ReferenceDescriptionEditor';
import type { BoardShot } from './types';
import {
  boardReferences,
  missingReferenceNames,
  referenceMentionChoices,
  shotWithReferences,
} from './board-view';
import {
  adoptsGrid,
  autoShotMode,
  SHOT_MODE_LABELS,
  SHOT_MODES,
  shotModeIssue,
  type ShotMode,
} from './shot-mode';
import { parseStoryboardPanels } from './panels';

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
  onPickReferences: () => void;
  onSupplement: () => void;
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
  onPickReferences,
  onSupplement,
}: ShotContentPanelProps) {
  const references = boardReferences(workspace, shot);
  const mentionChoices = referenceMentionChoices(references);
  const missing = missingReferenceNames(workspace, shot);

  return (
    <section className="board-content" aria-label="分镜段内容编辑">
      <header className="board-content-heading">
        <span className="board-content-index">{String(index + 1).padStart(2, '0')}</span>
        <Input
          aria-label="分镜段名称"
          className="board-title-input"
          disabled={busy}
          value={shot.title}
          onChange={(event) => onChange({ title: event.target.value })}
        />
        <label className={`board-seconds${durationHint ? ' is-warning' : ''}`} title={durationHint}>
          <Input
            aria-label="时长（秒）"
            type="number"
            min={1}
            max={600}
            disabled={busy}
            value={shot.seconds}
            onChange={(event) => onChange({ seconds: Number(event.target.value) })}
          />
          秒{durationHint && <TriangleAlert size={15} aria-label={durationHint} />}
        </label>
        <div className="board-tools">
          <Button
            small
            disabled={busy || structuralBusy || index === 0}
            aria-label="分镜段前移"
            onClick={() => onMove(index - 1)}
          >
            <ArrowUp size={15} />
          </Button>
          <Button
            small
            disabled={busy || structuralBusy || index === count - 1}
            aria-label="分镜段后移"
            onClick={() => onMove(index + 1)}
          >
            <ArrowDown size={15} />
          </Button>
          <Button
            small
            disabled={busy || structuralBusy}
            aria-label="移除当前分镜段"
            onClick={onRemove}
          >
            <Trash2 size={15} />
          </Button>
        </div>
      </header>

      <BoardBlock
        step={1}
        title="参考素材"
        purpose="保持角色、场景和产品外观一致；顺序即提交给视频模型的图1、图2…"
        action={
          <Button small disabled={busy} onClick={onPickReferences}>
            <Plus size={15} />
            选择素材
          </Button>
        }
      >
        <ReferenceStrip
          shot={shot}
          workspace={workspace}
          busy={busy}
          onChange={onChange}
          onPick={onPickReferences}
        />
        {missing.length > 0 && (
          <div className="board-missing" aria-label="待补充素材">
            <span>规划中提到但还没有图片：</span>
            {missing.map((name) => (
              <span className="board-missing-name" key={name}>
                {name}
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`移除缺失引用 ${name}`}
                  title="不再需要这个素材"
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
              补充素材
            </Button>
          </div>
        )}
      </BoardBlock>

      <BoardBlock
        step={2}
        title="分镜段内容"
        purpose="生成本段视频提示词的依据；段内可写多个快切镜头，输入 @ 引用参考素材"
      >
        <div className="board-text-field">
          <span className="board-text-label">画面</span>
          <div className="board-text-editor is-description">
            <ReferenceDescriptionEditor
              label="画面描述"
              placeholder="本段第一个镜头开始时的画面：主体、景别、构图、环境与光线…"
              emptyHint="先选择参考素材，再输入 @ 引用"
              menuLabel="选择引用素材"
              value={shot.description}
              onChange={(description) => onChange({ description })}
              choices={mentionChoices}
              disabled={busy}
            />
          </div>
        </div>
        <div className="board-text-field">
          <div className="board-text-label-row">
            <span className="board-text-label">动作、运镜与声音</span>
            <PanelBadge shot={shot} />
          </div>
          <div className="board-text-editor">
            <ReferenceDescriptionEditor
              label="动作、运镜与声音"
              placeholder="每个镜头一行，例如“00-02s：……”，可在下一行写“音效：……”，最后一行写“衔接：……”"
              emptyHint="先选择参考素材，再输入 @ 引用"
              menuLabel="选择引用素材"
              value={shot.motionIntent}
              onChange={(motionIntent) => onChange({ motionIntent })}
              choices={mentionChoices}
              disabled={busy}
            />
          </div>
        </div>
      </BoardBlock>

      <BoardBlock step={3} title="视频生成方式" purpose="决定下一步生成视频时提交哪些图片">
        <ShotModePicker
          shot={shot}
          busy={busy}
          supportsReference={supportsReference}
          onChange={(generationMode) => onChange({ generationMode })}
        />
      </BoardBlock>
    </section>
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
}: {
  workspace: Workspace;
  shot: BoardShot;
  busy: boolean;
  onChange: (patch: Partial<BoardShot>) => void;
  onPick: () => void;
}) {
  const draggingId = useRef('');
  const references = boardReferences(workspace, shot);

  function moveReference(versionId: string, to: number) {
    const ids = [...shot.referenceVersionIds];
    const from = ids.indexOf(versionId);
    if (from < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    onChange({ referenceVersionIds: ids });
  }

  function removeReference(versionId: string) {
    onChange(
      shotWithReferences(
        workspace,
        shot,
        shot.referenceVersionIds.filter((id) => id !== versionId),
      ),
    );
  }

  if (!references.length)
    return (
      <button type="button" className="board-reference-empty" disabled={busy} onClick={onPick}>
        还没有参考素材。纯文字生成可以留空；需要固定角色、场景或产品外观时请选择素材。
      </button>
    );

  return (
    <ol className="board-reference-strip" aria-label="参考素材顺序">
      {references.map((reference, index) => {
        const name = reference.asset?.name ?? '素材已不可用';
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
            title="拖动调整顺序"
          >
            <MediaImage fileId={reference.version?.fileId} alt={name} />
            <span className="board-reference-order">图{index + 1}</span>
            <span className="board-reference-name">
              {name}
              {reference.versionNumber > 0 && <small> v{reference.versionNumber}</small>}
            </span>
            <button
              type="button"
              disabled={busy}
              aria-label={`移除参考素材 ${name}`}
              onClick={() => removeReference(reference.versionId)}
            >
              <X size={13} />
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** 时间线能否排成宫格：固定位置的徽标，失败原因放在悬浮说明里，不改变编辑区布局。 */
function PanelBadge({ shot }: { shot: BoardShot }) {
  const parsed = parseStoryboardPanels(shot.motionIntent, shot.seconds);
  const text = parsed.ok
    ? `${parsed.panels.length} 格 · ${parsed.rows}×${parsed.cols}`
    : '无法排成宫格';
  const title = parsed.ok
    ? '宫格故事板按时间线每行一格排版'
    : `${parsed.reason}宫格故事板需要按“00-02s：画面”逐行书写。`;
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

const MODE_EXPLANATIONS: Record<ShotMode, (shot: BoardShot) => string> = {
  T2VA: () => '只根据文字生成视频，不提交图片。',
  I2VA: () => '以采用的分镜图作为视频首帧；参考素材保留在段落中，之后可切换使用。',
  Reference: (shot) =>
    adoptsGrid(shot)
      ? '以宫格故事板和参考素材生成，故事板仅参考镜头设计。'
      : `按顺序提交 ${shot.referenceVersionIds.length} 张参考素材（图1…图${shot.referenceVersionIds.length}），保持外观一致。`,
};

/** 生成方式：默认自动判断，也可手动指定；缺少必需素材的方式不可选。 */
function ShotModePicker({
  shot,
  busy,
  supportsReference,
  onChange,
}: {
  shot: BoardShot;
  busy: boolean;
  supportsReference: boolean;
  onChange: (mode: ShotMode | undefined) => void;
}) {
  const autoMode = autoShotMode(shot, supportsReference);
  const mode = shot.generationMode ?? autoMode;
  const issue = shotModeIssue(mode, shot, supportsReference);
  const grid = adoptsGrid(shot);
  const unavailable: Partial<Record<ShotMode, string>> = {
    I2VA: grid
      ? '宫格故事板不能作为首帧'
      : shot.adoptedVersionId
        ? undefined
        : '需要先在右侧采用一张分镜图',
    Reference: shot.referenceVersionIds.length || grid ? undefined : '需要先选择参考素材',
  };
  const referenceIgnored =
    !shot.generationMode && autoMode === 'T2VA' && shot.referenceVersionIds.length > 0;
  const explanation = issue
    ? issue
    : referenceIgnored
      ? '当前视频工作流不支持参考生视频，参考素材不会提交；可在视频设置中更换工作流，或手动指定。'
      : MODE_EXPLANATIONS[mode](shot);

  return (
    <div className="board-mode">
      <div className="board-mode-options" role="radiogroup" aria-label="视频生成方式">
        <label className={!shot.generationMode ? 'is-checked' : ''}>
          <input
            type="radio"
            name="board-shot-mode"
            disabled={busy}
            checked={!shot.generationMode}
            onChange={() => onChange(undefined)}
          />
          自动（{SHOT_MODE_LABELS[autoMode]}）
        </label>
        {SHOT_MODES.map((option) => (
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
            {SHOT_MODE_LABELS[option]}
          </label>
        ))}
      </div>
      <p className={`board-mode-explanation${issue || referenceIgnored ? ' is-warning' : ''}`}>
        {explanation}
      </p>
    </div>
  );
}
