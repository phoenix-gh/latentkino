import { uiText } from '../../renderer/i18n/text';
import { assetSummary } from '../../shared/asset-content';
import { isEpisodeAsset } from '../../shared/asset-scope';
import React, { useState } from 'react';
import { Check, ImagePlus, Replace, ShieldCheck } from 'lucide-react';
import type { Asset, AssetVersion } from '../../shared/domain';
import {
  extractionCandidates,
  isSharedPick,
  type ExtractionRow,
  type AssetResolution,
  type AssetConflictAction,
} from '../../shared/asset-extraction';
import { Button, MediaImage, Modal } from '../../renderer/ui';

const actions = [
  { key: 'skip', label: '放弃覆盖', help: '保留已有描述、提示词和图片', Icon: ShieldCheck },
  { key: 'overwrite', label: '覆盖', help: '更新描述和提示词，保留图片', Icon: Replace },
  {
    key: 'new_version',
    label: '作为新版本',
    help: '更新提示词并生成新图，旧图保留',
    Icon: ImagePlus,
  },
] as const;
export function AssetConflictDialog({
  rows,
  assets,
  versions,
  videoId,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  rows: ExtractionRow[];
  assets: Asset[];
  versions: AssetVersion[];
  videoId: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onConfirm: (choices: AssetResolution[]) => void;
}) {
  const conflicts = rows
    .flatMap((row, rowIndex) =>
      // 选用的共享素材直接关联，不参与同名处理；行号保持原清单中的位置。
      isSharedPick(row)
        ? []
        : [{ row, rowIndex, candidates: extractionCandidates(row, assets, videoId) }],
    )
    .filter((c) => c.candidates.length);
  const [targets, setTargets] = useState<Record<number, string>>(() =>
    Object.fromEntries(
      conflicts
        .filter((c) => c.candidates.length === 1)
        .map((c) => [c.rowIndex, c.candidates[0].id]),
    ),
  );
  const [choices, setChoices] = useState<Record<number, AssetConflictAction>>({});
  const complete = conflicts.every((c) => targets[c.rowIndex] && choices[c.rowIndex]);
  return (
    <Modal
      title={uiText('处理同名资产')}
      wide
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <p className="muted">
        {uiText('发现 {0} 个同名条目。请选择处理方式，确认后统一应用。', conflicts.length)}
      </p>
      <div className="ea-conflicts">
        {conflicts.map(({ row, rowIndex, candidates }) => {
          const target = candidates.find((a) => a.id === targets[rowIndex]),
            image =
              versions.find((v) => v.id === target?.adoptedVersionId) ??
              versions.filter((v) => v.assetId === target?.id).at(-1);
          return (
            <article
              className="ea-conflict"
              key={rowIndex}
              aria-label={uiText('同名资产 {0}', row.name)}
            >
              <div className="ea-section-title">
                <h3>{row.name}</h3>
                <span className="muted">
                  {target?.videoId
                    ? uiText('本集资产')
                    : target && isEpisodeAsset(target, videoId)
                      ? uiText('本集使用的共享素材 · 修改同步到共享库')
                      : target
                        ? uiText('共享来源 · 应用于本集副本')
                        : uiText('请选择目标资产')}
                </span>
              </div>
              {candidates.length > 1 && (
                <div className="ea-conflict-targets">
                  {candidates.map((a) => (
                    <Button
                      key={a.id}
                      disabled={busy}
                      aria-pressed={targets[rowIndex] === a.id}
                      onClick={() => {
                        setTargets((s) => ({ ...s, [rowIndex]: a.id }));
                        setChoices((s) => {
                          const next = { ...s };
                          delete next[rowIndex];
                          return next;
                        });
                      }}
                    >
                      {targets[rowIndex] === a.id && <Check size={14} />}{' '}
                      {a.videoId ? uiText('本集') : uiText('共享')} · {a.name} ·{' '}
                      {assetSummary(a).slice(0, 35) || uiText('无描述')}
                    </Button>
                  ))}
                </div>
              )}
              <div className="ea-conflict-compare">
                <section>
                  <h4>{uiText('已有内容')}</h4>
                  {image && (
                    <MediaImage fileId={image.fileId} alt={uiText('{0} 已采用图片', row.name)} />
                  )}
                  <strong>{uiText('描述')}</strong>
                  <p>{(target && assetSummary(target)) || '—'}</p>
                  <strong>{uiText('提示词')}</strong>
                  <p>{target?.prompt || '—'}</p>
                </section>
                <section>
                  <h4>{uiText('本次提取')}</h4>
                  <strong>{uiText('描述')}</strong>
                  <p>{assetSummary(row) || '—'}</p>
                  <strong>{uiText('提示词')}</strong>
                  <p>{row.prompt || '—'}</p>
                </section>
              </div>
              <div className="ea-conflict-actions">
                {actions.map(({ key, label, help, Icon }) => (
                  <button
                    type="button"
                    key={key}
                    disabled={busy || !target}
                    aria-pressed={choices[rowIndex] === key}
                    className={choices[rowIndex] === key ? 'selected' : ''}
                    onClick={() => setChoices((s) => ({ ...s, [rowIndex]: key }))}
                  >
                    <span>
                      <Icon size={16} />
                      {uiText(label)}
                      {choices[rowIndex] === key && <Check size={15} />}
                    </span>
                    <small>{help}</small>
                  </button>
                ))}
              </div>
            </article>
          );
        })}
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <p className="muted">
        {uiText(
          '新图使用项目图片工作流，生成完成后手动采用。其他共享素材创建本集副本；从本集升级的共享素材直接更新，修改同步到共享库。',
        )}
      </p>
      <div className="modal-actions">
        <Button disabled={busy} onClick={onClose}>
          {uiText('返回修改清单')}
        </Button>
        <Button
          primary
          loading={busy}
          disabled={busy || !complete}
          onClick={() =>
            onConfirm(
              conflicts.map((c) => ({
                rowIndex: c.rowIndex,
                assetId: targets[c.rowIndex],
                expectedRevision: c.candidates.find((a) => a.id === targets[c.rowIndex])!.revision,
                action: choices[c.rowIndex],
              })),
            )
          }
        >
          {uiText('应用选择并确认')}
        </Button>
      </div>
    </Modal>
  );
}
