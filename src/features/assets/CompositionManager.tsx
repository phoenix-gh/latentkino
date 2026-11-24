import { uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { Copy, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  ASSET_TEMPLATE_TYPE_LABELS,
  type AssetTemplateAssetType,
} from '../../shared/asset-template';
import { confirmAction } from '../../renderer/dialogs';
import { Button, Field, Modal, unwrap } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import type { CompositionOption } from './compositions';

type CompositionManagerProps = {
  assetType: AssetTemplateAssetType;
  onClose: () => void;
};

/** 正在编辑的构图：已有的用户构图带编号与修订号，新建的没有编号。 */
type CompositionForm = {
  id?: string;
  revision?: number;
  name: string;
  text: string;
};

const NEW_KEY = 'new';

/**
 * 构图管理窗口：左侧列出当前类型的构图，右侧编辑所选构图。
 * 内置构图只读，可复制为新构图；我的构图可以新增、编辑、删除（ADR-0005）。
 */
export function CompositionManager({ assetType, onClose }: CompositionManagerProps) {
  const [options, setOptions] = useState<CompositionOption[]>([]);
  const [selectedKey, setSelectedKey] = useState('');
  const [form, setForm] = useState<CompositionForm>();
  const [pending, setPending] = useState(false);

  const selectedOption = options.find((option) => option.id === selectedKey);
  const editing = selectedKey === NEW_KEY || (selectedOption && !selectedOption.builtin);
  const dirty =
    !!form &&
    (selectedKey === NEW_KEY
      ? !!form.name.trim() || !!form.text.trim()
      : !!selectedOption &&
        !selectedOption.builtin &&
        (form.name !== selectedOption.name || form.text !== selectedOption.text));
  const typeLabel = ASSET_TEMPLATE_TYPE_LABELS[assetType];

  useEffect(() => {
    void reload();
  }, [assetType]);

  async function reload(nextKey?: string) {
    try {
      const rows = await unwrap(window.studio.assetCompositions.list({ assetType }));
      setOptions(rows);
      const key = nextKey ?? (selectedKey || rows[0]?.id || '');
      showOption(key, rows);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  function showOption(key: string, rows = options) {
    setSelectedKey(key);
    if (key === NEW_KEY) return;
    const option = rows.find((row) => row.id === key);
    setForm(
      option
        ? { id: option.id, revision: option.revision, name: option.name, text: option.text }
        : undefined,
    );
  }

  /** 切换前确认放弃未保存的修改。 */
  async function confirmLeave() {
    return !dirty || (await confirmAction(uiText('构图有未保存修改，放弃修改？')));
  }

  async function selectOption(key: string) {
    if (key === selectedKey || !(await confirmLeave())) return;
    showOption(key);
  }

  async function startNew(source?: CompositionOption) {
    if (!(await confirmLeave())) return;
    setSelectedKey(NEW_KEY);
    setForm({
      name: source ? `${source.name}（副本）` : '',
      text: source?.text ?? '',
    });
  }

  async function save() {
    if (!form) return;
    setPending(true);
    try {
      const saved = await unwrap(
        window.studio.assetCompositions.save({
          id: form.id,
          assetType,
          name: form.name,
          text: form.text,
          expectedRevision: form.revision,
        }),
      );
      toast.success(uiText('已保存构图。'));
      await reload(saved.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (!selectedOption || selectedOption.builtin) return;
    setPending(true);
    try {
      const usage = await unwrap(window.studio.assetCompositions.usage({ id: selectedOption.id }));
      const message = usage.assets
        ? uiText(
            '有 {0} 个素材正在使用“{1}”。删除后这些素材的构图改为“无”。',
            usage.assets,
            selectedOption.name,
          )
        : uiText('删除构图“{0}”？', selectedOption.name);
      if (
        !(await confirmAction(message, { title: uiText('删除构图'), confirmLabel: uiText('删除') }))
      )
        return;
      await unwrap(
        window.studio.assetCompositions.remove({
          id: selectedOption.id,
          expectedRevision: selectedOption.revision ?? 0,
        }),
      );
      toast.success(uiText('已删除构图。'));
      const rest = options.filter((option) => option.id !== selectedOption.id);
      await reload(rest[0]?.id ?? '');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }

  async function close() {
    if (await confirmLeave()) onClose();
  }

  function renderListItem(option: CompositionOption) {
    return (
      <li key={option.id}>
        <button
          type="button"
          className="composition-manager-item"
          aria-pressed={option.id === selectedKey}
          onClick={() => void selectOption(option.id)}
        >
          {option.name}
        </button>
      </li>
    );
  }

  function renderEditor() {
    if (!form) return <p className="muted">{uiText('选择左侧的构图查看内容。')}</p>;
    if (!editing && selectedOption) {
      return (
        <>
          <Field label={uiText('构图名称')}>
            <Input value={form.name} readOnly />
          </Field>
          <Field label={uiText('构图要求')}>
            <Textarea value={form.text} readOnly rows={8} />
          </Field>
          <div className="modal-actions">
            <Button disabled={pending} onClick={() => void startNew(selectedOption)}>
              <Copy size={16} />
              {uiText('复制为新构图')}
            </Button>
          </div>
        </>
      );
    }
    return (
      <>
        <Field label={uiText('构图名称')}>
          <Input
            value={form.name}
            maxLength={40}
            placeholder={uiText('如：{0}定妆图', typeLabel)}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </Field>
        <Field
          label={uiText('构图要求')}
          hint={uiText('原样填入图片提示词模板的 {{composition}}，不展开其中的占位符。')}
        >
          <Textarea
            value={form.text}
            maxLength={2000}
            rows={8}
            placeholder={uiText(
              '写出排版、视角与景别，例如：正面半身，标准光，展示妆容与服装细节。',
            )}
            onChange={(event) => setForm({ ...form, text: event.target.value })}
          />
        </Field>
        <div className="modal-actions">
          {selectedOption && !selectedOption.builtin && (
            <Button disabled={pending} onClick={() => void remove()}>
              <Trash2 size={16} />
              {uiText('删除')}
            </Button>
          )}
          <Button
            primary
            disabled={pending || !form.name.trim() || !form.text.trim()}
            onClick={() => void save()}
          >
            {uiText('保存')}
          </Button>
        </div>
      </>
    );
  }

  const builtinOptions = options.filter((option) => option.builtin);
  const customOptions = options.filter((option) => !option.builtin);

  return (
    <Modal title={uiText('{0}构图', typeLabel)} wide onClose={() => void close()}>
      <div className="composition-manager">
        <nav className="composition-manager-list" aria-label={uiText('构图列表')}>
          <Button small disabled={pending} onClick={() => void startNew()}>
            <Plus size={16} />
            {uiText('新增构图')}
          </Button>
          <p className="composition-manager-group">{uiText('内置')}</p>
          <ul>{builtinOptions.map(renderListItem)}</ul>
          <p className="composition-manager-group">{uiText('我的构图')}</p>
          {customOptions.length ? (
            <ul>{customOptions.map(renderListItem)}</ul>
          ) : (
            <p className="muted">{uiText('还没有自己的构图。')}</p>
          )}
        </nav>
        <section className="composition-manager-editor" aria-label={uiText('构图内容')}>
          {renderEditor()}
        </section>
      </div>
    </Modal>
  );
}
