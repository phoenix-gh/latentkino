import { useEffect, useState } from 'react';
import { Settings2 } from 'lucide-react';
import { toast } from 'sonner';
import type { Asset, Project } from '../../shared/domain';
import type { AssetTemplateStage } from '../../shared/asset-template';
import { ASSET_TEMPLATE_STAGE_LABELS, ASSET_TEMPLATE_STAGES } from '../../shared/asset-template';
import { Button, Field, Modal, unwrap } from '../../renderer/ui';
import { NativeSelect } from '../../components/ui/native-select';
import type { AssetTemplateOption } from '../prompts/scheme-templates';

type ImageTemplateToolsProps = {
  project: Project;
  assetType: Asset['type'];
  selections?: Asset['templateSelections'];
  onChange: (selections: Asset['templateSelections']) => void;
  asset?: Asset;
  disabled?: boolean;
};

/**
 * 图片创作的模板选择：只选择内置的展示方式（如角色全身、头像），默认跟随创作方案。
 * 模板文字在“设置 → 提示词模板”中修改（ADR-0003）；切换选择不改写已输入的描述。
 */
export function ImageTemplateTools({
  project,
  assetType,
  selections,
  onChange,
  asset,
  disabled,
}: ImageTemplateToolsProps) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<
    Partial<Record<AssetTemplateStage, AssetTemplateOption[]>>
  >({});

  useEffect(() => {
    if (!open || assetType === 'frame') return;
    let live = true;
    void Promise.all(
      ASSET_TEMPLATE_STAGES.map((stage) =>
        unwrap(
          window.studio.assetTemplates.options({
            projectId: project.id,
            assetId: asset?.id,
            videoId: asset?.videoId,
            assetType,
            stage,
          }),
        ).then((rows) => [stage, rows] as const),
      ),
    )
      .then((entries) => {
        if (live) setOptions(Object.fromEntries(entries));
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
    return () => {
      live = false;
    };
  }, [open, project.id, asset?.id, asset?.videoId, assetType]);

  function renderSelection(stage: AssetTemplateStage) {
    const choices = options[stage] ?? [];
    const selectedId = selections?.[stage] ?? '';
    return (
      <Field label={`${ASSET_TEMPLATE_STAGE_LABELS[stage]}模板`} key={stage}>
        <NativeSelect
          value={choices.some((choice) => choice.templateId === selectedId) ? selectedId : ''}
          onChange={(event) =>
            onChange({ ...selections, [stage]: event.target.value || undefined })
          }
        >
          <option value="">默认（跟随创作方案）</option>
          {choices
            .filter((choice) => !choice.base)
            .map((choice) => (
              <option key={choice.templateId} value={choice.templateId}>
                {choice.name}
              </option>
            ))}
        </NativeSelect>
      </Field>
    );
  }

  return (
    <>
      <Button small disabled={disabled} aria-label="模板工具" onClick={() => setOpen(true)}>
        <Settings2 size={16} />
        模板
      </Button>
      {open && (
        <Modal title="图片创作模板" onClose={() => setOpen(false)}>
          {ASSET_TEMPLATE_STAGES.map(renderSelection)}
          <p className="muted">模板文字可在“设置 → 提示词模板”中修改，修改后对所有素材生效。</p>
          <div className="modal-actions">
            <Button onClick={() => setOpen(false)}>完成</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
