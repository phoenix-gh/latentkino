import React, { useState } from 'react';
import {
  dependencyKey,
  modelCatalog,
  modelCategories,
  type CatalogModel,
} from '../../../shared/colab-library';
import { Input } from '../../../components/ui/input';
import { NativeSelect } from '../../../components/ui/native-select';
import { Button, Field, Modal, unwrap, type ViewProps } from '../../../renderer/ui';
import { dependencySchema, matchDependency, type ModelDependency } from '../model-dependencies';

type Props = Pick<ViewProps, 'run' | 'refresh'> & {
  registeredModels: CatalogModel[];
  dependencies: ModelDependency[];
  onChange: (items: ModelDependency[]) => void;
};
export function ModelDependencySection({
  dependencies,
  registeredModels,
  onChange,
  run,
  refresh,
}: Props) {
  const [action, setAction] = useState<'add' | ModelDependency>();
  const [name, setName] = useState('');
  const [category, setCategory] = useState<CatalogModel['category']>('diffusion_models');
  const [url, setUrl] = useState('');
  const catalog = modelCatalog(registeredModels);
  const listed = dependencies.filter((item) => matchDependency(item, catalog).entry).length;
  function add(item: ModelDependency) {
    if (!dependencies.some((existing) => dependencyKey(existing) === dependencyKey(item)))
      onChange([
        ...dependencies.filter((existing) => existing.name !== item.name || existing.category),
        item,
      ]);
  }
  function openForm(item?: ModelDependency) {
    setName(item?.name ?? '');
    setCategory(item?.category ?? 'diffusion_models');
    setUrl('');
    setAction(item ?? 'add');
  }
  async function submit() {
    const parsed = dependencySchema.safeParse({ name, category });
    if (!parsed.success) throw Error('请填写有效的模型文件名。');
    const item = { name: parsed.data.name, category };
    if (action === 'add') add(item);
    else if (action) {
      await unwrap(
        window.studio.cloud.colabLibrary({
          kind: 'registerModel',
          model: { ...item, url: url.trim() },
        }),
      );
      await refresh();
      onChange([
        ...dependencies.filter(
          (existing) =>
            dependencyKey(existing) !== dependencyKey(action) &&
            dependencyKey(existing) !== dependencyKey(item),
        ),
        item,
      ]);
    }
    setAction(undefined);
  }
  return (
    <section className="workflow-editor-section" aria-label="依赖模型">
      <div className="workflow-editor-section-heading">
        <h3>依赖模型</h3>
        <small className="muted">
          {listed}/{dependencies.length} 已收录
        </small>
      </div>
      {dependencies.map((item) => {
        const match = matchDependency(item, catalog);
        const status = match.entry ? '已收录' : match.ambiguous ? '同名模型需指定分类' : '未收录';
        return (
          <div
            className="workflow-model-row"
            key={dependencyKey(item)}
            role="group"
            aria-label={item.name}
          >
            <div>
              <strong>{item.name}</strong>
              <small>{item.category ?? match.entry?.model.category ?? '分类待确认'}</small>
            </div>
            <span className={match.entry ? 'muted' : 'workflow-model-missing'}>{status}</span>
            {!match.entry && !match.ambiguous && (
              <Button small title="添加到模型列表，供其他工作流复用" onClick={() => openForm(item)}>
                补录地址
              </Button>
            )}
            <Button
              small
              onClick={() =>
                onChange(
                  dependencies.filter(
                    (existing) => dependencyKey(existing) !== dependencyKey(item),
                  ),
                )
              }
            >
              移除
            </Button>
          </div>
        );
      })}
      <div className="row">
        <NativeSelect
          aria-label="从模型列表添加依赖"
          value=""
          onChange={(event) => {
            const entry = catalog.find(({ model }) => dependencyKey(model) === event.target.value);
            if (entry) add({ name: entry.model.name, category: entry.model.category });
          }}
        >
          <option value="">从模型列表添加…</option>
          {catalog.map(({ model }) => (
            <option
              key={dependencyKey(model)}
              value={dependencyKey(model)}
              disabled={dependencies.some(
                (item) => matchDependency(item, catalog).entry?.model === model,
              )}
            >
              {dependencyKey(model)}
            </option>
          ))}
        </NativeSelect>
        <Button small onClick={() => openForm()}>
          手动添加
        </Button>
      </div>
      {action && (
        <Modal
          title={action === 'add' ? '添加依赖模型' : '补录模型地址'}
          onClose={() => setAction(undefined)}
        >
          <Field label="模型分类">
            <NativeSelect
              value={category}
              onChange={(event) => setCategory(event.target.value as CatalogModel['category'])}
            >
              {modelCategories.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="模型文件名">
            <Input
              value={name}
              readOnly={action !== 'add'}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          {action !== 'add' && (
            <Field label="HTTPS 下载地址">
              <Input value={url} onChange={(event) => setUrl(event.target.value)} />
            </Field>
          )}
          <div className="modal-actions">
            <Button onClick={() => setAction(undefined)}>取消</Button>
            <Button
              primary
              disabled={!name.trim() || (action !== 'add' && !url.trim())}
              onClick={() => run(submit)}
            >
              {action === 'add' ? '添加依赖' : '保存到模型列表'}
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
