import React, { useEffect, useState } from 'react';
import type { Project } from '../../shared/domain';
import {
  ASSET_TEMPLATE_STAGE_LABELS,
  ASSET_TEMPLATE_TYPE_LABELS,
  type AssetTemplateListItem,
} from '../../shared/asset-template';
import { Field, unwrap } from '../../renderer/ui';
import { NoticeToast } from '../../renderer/NoticeToast';
import { NativeSelect } from '../../components/ui/native-select';
import './asset-template.css';

export function AssetTemplateDefaults({
  value,
  onChange,
}: {
  value: Project['assetTemplateDefaults'];
  onChange: (value: Project['assetTemplateDefaults']) => void;
}) {
  const [templates, setTemplates] = useState<AssetTemplateListItem[]>([]);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let live = true;
    void unwrap(window.studio.assetTemplates.list({ includeArchived: true }))
      .then((rows) => {
        if (live) setTemplates(rows);
      })
      .catch((error) => {
        if (live) setNotice(error.message);
      });
    return () => {
      live = false;
    };
  }, []);
  return (
    <section className="panel">
      <NoticeToast message={notice} />
      <h2>资产默认模板</h2>
      <p className="muted">
        分别设置角色、场景和道具的两个环节。已选定模板的资产保留原版本，可在资产编辑中恢复跟随。
      </p>
      <div className="asset-template-defaults">
        {(['character', 'scene', 'prop'] as const).flatMap((assetType) =>
          (['design', 'imagePrompt'] as const).map((stage) => (
            <Field
              key={`${assetType}:${stage}`}
              label={`${ASSET_TEMPLATE_TYPE_LABELS[assetType]}${ASSET_TEMPLATE_STAGE_LABELS[stage]}默认模板`}
            >
              <NativeSelect
                value={value?.[assetType]?.[stage] ?? ''}
                onChange={(event) =>
                  onChange({
                    ...value,
                    [assetType]: {
                      ...value?.[assetType],
                      [stage]: event.target.value || undefined,
                    },
                  })
                }
              >
                <option value="">使用内置默认模板</option>
                {templates
                  .filter(
                    (template) => template.assetType === assetType && template.stage === stage,
                  )
                  .flatMap((template) =>
                    template.versions
                      .filter(
                        (version) =>
                          !template.archived || version.id === value?.[assetType]?.[stage],
                      )
                      .map((version) => (
                        <option key={version.id} value={version.id}>
                          {template.name} · v{version.version}
                          {template.archived ? '（已归档）' : ''}
                        </option>
                      )),
                  )}
              </NativeSelect>
            </Field>
          )),
        )}
      </div>
    </section>
  );
}
