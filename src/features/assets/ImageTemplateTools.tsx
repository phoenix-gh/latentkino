import { useEffect, useState } from 'react';
import { Settings2, BookOpen } from 'lucide-react';
import { toast } from 'sonner';
import type { Asset, Project } from '../../shared/domain';
import type { AssetTemplateListItem, AssetTemplateStage } from '../../shared/asset-template';
import { ASSET_TEMPLATE_STAGE_LABELS } from '../../shared/asset-template';
import { Button, Field, Modal, unwrap } from '../../renderer/ui';
import { confirmAction } from '../../renderer/dialogs';
import { NativeSelect } from '../../components/ui/native-select';
import { AssetTemplateLibrary } from '../prompts/AssetTemplateLibrary';

type ImageTemplateToolsProps = {
  project: Project;
  assetType: Asset['type'];
  selections?: Asset['templateSelections'];
  onChange: (selections: Asset['templateSelections']) => void;
  asset?: Asset;
  disabled?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
};

/** 两种创作入口共用模板工具，切换模板不改写已输入的简单描述及画面描述。 */
export function ImageTemplateTools({
  project,
  assetType,
  selections,
  onChange,
  asset,
  disabled,
  onDirtyChange,
}: ImageTemplateToolsProps) {
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<AssetTemplateListItem[]>([]);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryDirty, setLibraryDirty] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void unwrap(window.studio.assetTemplates.list({ includeArchived: true }))
      .then((rows) => {
        if (live) setTemplates(rows);
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
    return () => {
      live = false;
    };
  }, [open, libraryOpen]);

  useEffect(() => {
    onDirtyChange?.(libraryDirty);
    return () => onDirtyChange?.(false);
  }, [libraryDirty, onDirtyChange]);

  async function closeTools() {
    if (libraryDirty && !(await confirmAction('模板有未保存修改，放弃并关闭？'))) return;
    setOpen(false);
  }

  async function closeLibrary() {
    if (libraryDirty && !(await confirmAction('模板有未保存修改，放弃并关闭？'))) return;
    setLibraryOpen(false);
    setLibraryDirty(false);
  }

  function renderTemplateSelection(stage: AssetTemplateStage) {
    const choices = templates.filter(
      (template) => template.assetType === assetType && template.stage === stage,
    );
    const selectedId = selections?.[stage] ?? '';
    return (
      <Field label={`${ASSET_TEMPLATE_STAGE_LABELS[stage]}模板`} key={stage}>
        <NativeSelect
          value={selectedId}
          onChange={(event) =>
            onChange({ ...selections, [stage]: event.target.value || undefined })
          }
        >
          <option value="">跟随项目默认</option>
          {choices.flatMap((template) =>
            template.versions
              .filter((version) => !template.archived || version.id === selectedId)
              .map((version) => (
                <option key={version.id} value={version.id}>
                  {template.name} · v{version.version}
                  {template.archived ? '（已归档）' : ''}
                </option>
              )),
          )}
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
        <Modal title="图片创作模板" onClose={() => void closeTools()}>
          {renderTemplateSelection('design')}
          {renderTemplateSelection('imagePrompt')}
          <div className="modal-actions">
            <Button onClick={() => setLibraryOpen(true)}>
              <BookOpen size={16} />
              管理模板库
            </Button>
            <Button onClick={() => void closeTools()}>完成</Button>
          </div>
        </Modal>
      )}
      {libraryOpen && assetType !== 'frame' && (
        <Modal title="资产模板库" wide onClose={() => void closeLibrary()}>
          <AssetTemplateLibrary
            project={project}
            asset={asset}
            initialAssetType={assetType}
            initialStage="design"
            onDirtyChange={setLibraryDirty}
          />
        </Modal>
      )}
    </>
  );
}
