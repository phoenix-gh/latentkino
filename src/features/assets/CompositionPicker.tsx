import { uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { Settings } from 'lucide-react';
import { toast } from 'sonner';
import type { Asset, Project } from '../../shared/domain';
import { NO_COMPOSITION, type AssetTemplateAssetType } from '../../shared/asset-template';
import { Button, unwrap } from '../../renderer/ui';
import { NativeSelect } from '../../components/ui/native-select';
import type { CompositionOption } from './compositions';
import { CompositionManager } from './CompositionManager';
import './composition.css';

type CompositionChoices = {
  options: CompositionOption[];
  defaultId?: string;
  templateUsesComposition: boolean;
  scheme: { name: string; source: 'video' | 'project' | 'fallback' };
};

/** 悬浮说明：图片提示词模板与默认构图来自哪个方案，共享素材未设置项目方案时提示去项目设置。 */
function schemeHint(scheme: CompositionChoices['scheme']) {
  if (scheme.source === 'video') return uiText('方案：{0}（本集视频的方案）', scheme.name);
  if (scheme.source === 'project') return uiText('方案：{0}（项目默认创作方案）', scheme.name);
  return uiText('方案：{0}（项目未设置默认创作方案，可在项目设置中选择）', scheme.name);
}

type CompositionPickerProps = {
  project: Project;
  assetType: AssetTemplateAssetType;
  asset?: Pick<Asset, 'id' | 'videoId'>;
  /** 素材记录的构图选择：不填为方案默认，'none' 为无。 */
  selection?: string;
  onChange: (selection: string | undefined) => void;
  disabled?: boolean;
};

const DEFAULT_VALUE = '';

/**
 * 标题栏中的构图下拉框与管理按钮（ADR-0005）。
 * 选项依次为无、内置构图、我的构图；方案默认的那一项标注“（默认）”，选择它即跟随方案，
 * 记录为不填。方案没有默认构图时“无”即为默认。引用的构图已被删除时按“无”显示。
 */
export function CompositionPicker({
  project,
  assetType,
  asset,
  selection,
  onChange,
  disabled,
}: CompositionPickerProps) {
  const [choices, setChoices] = useState<CompositionChoices>();
  const [managerOpen, setManagerOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const builtinOptions = choices?.options.filter((option) => option.builtin) ?? [];
  const customOptions = choices?.options.filter((option) => !option.builtin) ?? [];
  const defaultId = choices?.defaultId ?? NO_COMPOSITION;
  const selectionMissing =
    !!choices &&
    selection !== undefined &&
    selection !== NO_COMPOSITION &&
    !choices.options.some((option) => option.id === selection);
  const effectiveSelection = selectionMissing ? NO_COMPOSITION : (selection ?? defaultId);
  const value = optionValue(effectiveSelection);
  const unusedHint = choices && !choices.templateUsesComposition;

  useEffect(() => {
    let live = true;
    void unwrap(
      window.studio.assetTemplates.compositionChoices({
        projectId: project.id,
        assetId: asset?.id,
        videoId: asset?.videoId,
        assetType,
      }),
    )
      .then((result) => {
        if (live) setChoices(result);
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
    return () => {
      live = false;
    };
  }, [project.id, asset?.id, asset?.videoId, assetType, reloadKey]);

  useEffect(() => {
    // 管理窗口中删除了当前选择的构图时，草稿同步改为“无”，与数据库中的素材一致。
    if (selectionMissing) onChange(NO_COMPOSITION);
  }, [selectionMissing]);

  /** 方案默认的那一项在下拉框中用空值表示，选择它即记录为“跟随方案”。 */
  function optionValue(id: string) {
    return id === defaultId ? DEFAULT_VALUE : id;
  }

  function optionLabel(id: string, name: string) {
    return id === defaultId ? uiText('构图：{0}（默认）', name) : uiText('构图：{0}', name);
  }

  function changeSelection(next: string) {
    onChange(next === DEFAULT_VALUE ? undefined : next);
  }

  function closeManager() {
    setManagerOpen(false);
    setReloadKey((key) => key + 1);
  }

  return (
    <div className="composition-picker">
      <NativeSelect
        size="sm"
        aria-label={uiText('构图')}
        className="composition-picker-select"
        value={value}
        disabled={disabled || !choices}
        title={
          choices
            ? [schemeHint(choices.scheme), unusedHint ? uiText('当前图片提示词模板未使用构图') : '']
                .filter(Boolean)
                .join('\n')
            : undefined
        }
        onChange={(event) => changeSelection(event.target.value)}
      >
        <option value={optionValue(NO_COMPOSITION)}>
          {uiText(optionLabel(NO_COMPOSITION, uiText('无')))}
        </option>
        <optgroup label={uiText('内置')}>
          {builtinOptions.map((option) => (
            <option key={option.id} value={optionValue(option.id)}>
              {uiText(optionLabel(option.id, option.name))}
            </option>
          ))}
        </optgroup>
        {customOptions.length > 0 && (
          <optgroup label={uiText('我的构图')}>
            {customOptions.map((option) => (
              <option key={option.id} value={optionValue(option.id)}>
                {uiText(optionLabel(option.id, option.name))}
              </option>
            ))}
          </optgroup>
        )}
      </NativeSelect>
      <Button
        small
        className="composition-picker-manage"
        aria-label={uiText('管理构图')}
        title={uiText('管理构图')}
        disabled={disabled}
        onClick={() => setManagerOpen(true)}
      >
        <Settings size={16} />
      </Button>
      {managerOpen && <CompositionManager assetType={assetType} onClose={closeManager} />}
    </div>
  );
}
