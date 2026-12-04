import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { Globe, Plus, Search } from 'lucide-react';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { confirmAction } from '../../renderer/dialogs';
import { Button, Field, Modal, unwrap, type ViewProps } from '../../renderer/ui';
import {
  defaultPluginRepos,
  dependencyKey,
  modelCatalog,
  modelCategories,
  modelPresets,
  type CatalogModel,
  type SourceChange,
  type SourceTab,
} from '../../shared/colab-library';
import type { Settings } from '../../shared/domain';
import { SettingsSectionHeading } from '../settings/SettingsSectionHeading';
import { WebSourceBrowserDialog } from './WebHubDialogs';
import './download-sources.css';

type SourceRow = {
  title: string;
  url: string;
  detail: string;
  model?: CatalogModel;
  builtinUrl?: string;
};
const labels = { plugins: '插件源', models: '模型源' };

function sourceRows(tab: SourceTab, settings: Settings): SourceRow[] {
  if (tab === 'plugins')
    return (settings.pluginSources ?? defaultPluginRepos).map((url) => ({
      title: url.replace('https://github.com/', ''),
      url,
      detail: '',
    }));
  return modelCatalog(settings.registeredModels ?? []).map(({ model, size }) => ({
    title: model.name,
    url: model.url,
    model,
    detail: [model.category, size].filter(Boolean).join(' · '),
    builtinUrl: modelPresets.find((entry) => dependencyKey(entry.model) === dependencyKey(model))
      ?.model.url,
  }));
}

export function DownloadSourceSettings({
  tab,
  settings,
  run,
  refresh,
  busy,
  onNotice,
}: ViewProps & {
  tab: SourceTab;
  settings: Settings;
  onNotice: (message: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<SourceRow | 'new'>();
  const [browsingWeb, setBrowsingWeb] = useState(false);
  const rows = sourceRows(tab, settings);
  const label = labels[tab];
  const search = query.trim().toLowerCase();
  const visible = rows.filter((row) =>
    [row.title, row.url, row.detail].some((text) => text.toLowerCase().includes(search)),
  );

  function save(change: SourceChange) {
    return run(async () => {
      await unwrap(window.studio.cloud.colabLibrary(change));
      await refresh();
      setEditing(undefined);
      onNotice(label + uiText('已保存'));
    });
  }
  async function remove(row: SourceRow) {
    const reset = !!row.builtinUrl;
    const action = reset ? uiText('恢复默认地址') : uiText('移除来源');
    if (
      !(await confirmAction(
        reset
          ? uiText('恢复 ') + row.title + uiText(' 的内置下载地址？')
          : uiText('从') + label + uiText('列表移除 ') + row.title + '？',
        { confirmLabel: action },
      ))
    )
      return;
    return run(async () => {
      const change: SourceChange = row.model
        ? { kind: 'removeModelSource', name: row.model.name, category: row.model.category }
        : { kind: 'removePluginSource', repo: row.url };
      await unwrap(window.studio.cloud.colabLibrary(change));
      await refresh();
      onNotice(reset ? uiText('已恢复内置下载地址') : label + uiText('已移除'));
    });
  }
  return (
    <>
      <SettingsSectionHeading
        title={uiText(label)}
        description={
          tab === 'models'
            ? uiText('工作流依赖核对、Colab 与仙宫云自动下载共用这些模型地址。')
            : uiText('管理可在 Colab 与仙宫云安装的 ComfyUI 插件仓库。')
        }
      >
        <div className="row">
          <Button disabled={busy} onClick={() => setBrowsingWeb(true)}>
            <Globe size={16} />
            {uiText('从在线库导入')}
          </Button>
          <Button primary onClick={() => setEditing('new')}>
            <Plus size={16} />
            {uiText('添加')}
            {uiText(label)}
          </Button>
        </div>
      </SettingsSectionHeading>
      <div className="download-source-search">
        <Search size={16} aria-hidden="true" />
        <Input
          aria-label={uiText('搜索') + label}
          placeholder={tab === 'models' ? uiText('搜索模型、分类或地址') : uiText('搜索仓库或地址')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="download-source-list">
        {visible.map((row) => (
          <div
            className="download-source-row"
            key={row.model ? dependencyKey(row.model) : row.url}
            role="group"
            aria-label={row.title}
          >
            <div className="download-source-info">
              <strong>{row.title}</strong>
              {row.detail && <small>{row.detail}</small>}
              <span title={row.url}>{row.url}</span>
            </div>
            <div className="download-source-actions">
              <Button small onClick={() => setEditing(row)}>
                {uiText('编辑')}
              </Button>
              {row.builtinUrl !== row.url && (
                <Button small onClick={() => remove(row)}>
                  {row.builtinUrl ? uiText('恢复默认') : uiText('移除')}
                </Button>
              )}
            </div>
          </div>
        ))}
        {!visible.length && (
          <p className="muted">
            {search ? uiText('没有匹配的') + label : uiText('尚未添加') + label}
          </p>
        )}
      </div>
      {editing && (
        <SourceForm
          tab={tab}
          row={editing === 'new' ? undefined : editing}
          busy={busy}
          save={save}
          close={() => setEditing(undefined)}
        />
      )}
      {browsingWeb && (
        <WebSourceBrowserDialog
          tab={tab}
          settings={settings}
          refresh={refresh}
          onNotice={onNotice}
          onClose={() => setBrowsingWeb(false)}
        />
      )}
    </>
  );
}

function SourceForm({
  tab,
  row,
  busy,
  save,
  close,
}: {
  tab: SourceTab;
  row?: SourceRow;
  busy: boolean;
  save: (change: SourceChange) => Promise<void>;
  close: () => void;
}) {
  const [url, setUrl] = useState(row?.url ?? '');
  const [name, setName] = useState(row?.model?.name ?? '');
  const [category, setCategory] = useState<CatalogModel['category']>(
    row?.model?.category ?? 'checkpoints',
  );
  function submit() {
    if (tab === 'plugins')
      return save({ kind: 'savePluginSource', repo: url.trim(), previousRepo: row?.url });
    let filename = name.trim();
    if (!filename) {
      try {
        filename = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
      } catch {
        /* 保存时统一校验地址与文件名。 */
      }
    }
    return save({
      kind: 'registerModel',
      model: { category, name: filename, url: url.trim() },
      createOnly: !row,
    });
  }
  return (
    <Modal title={(row ? uiText('编辑') : uiText('添加')) + labels[tab]} onClose={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && url.trim()) void submit();
        }}
      >
        <Field label={tab === 'plugins' ? uiText('GitHub 仓库地址') : uiText('HTTPS 下载地址')}>
          <Input
            value={url}
            placeholder={tab === 'plugins' ? uiText('https://github.com/作者/插件') : 'https://…'}
            autoFocus
            onChange={(event) => setUrl(event.target.value)}
          />
        </Field>
        {tab === 'models' && (
          <>
            <Field label={uiText('模型分类')}>
              <NativeSelect
                value={category}
                disabled={!!row}
                onChange={(event) => setCategory(event.target.value as CatalogModel['category'])}
              >
                {modelCategories.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </NativeSelect>
            </Field>
            <Field label={uiText('模型文件名')}>
              <Input
                value={name}
                readOnly={!!row}
                placeholder={uiText('默认使用下载地址中的文件名')}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          </>
        )}
        <div className="modal-actions">
          <Button type="button" onClick={close}>
            {uiText('取消')}
          </Button>
          <Button type="submit" primary disabled={busy || !url.trim()}>
            {uiText('保存{0}', labels[tab])}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
