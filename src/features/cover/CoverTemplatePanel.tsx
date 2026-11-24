/**
 * 封面系列模板：整个项目共用的画面风格、参考封面、简介要求和新建文字的默认字体。
 * 系列元素（品牌标题、Logo 等）直接在画布上编辑，不在这里。
 * 在弹窗里编辑草稿，点“保存模板”才写入项目；已采用的各集封面图片不受影响。
 */
import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { Sparkles, Upload, X } from 'lucide-react';
import { toast } from 'sonner';
import type { Project } from '../../shared/domain';
import type { CoverTemplate } from '../../shared/cover';
import { installedGraphicFonts } from '../editing/graphics-fonts';
import { Button, Field, MediaImage, Modal, unwrap } from '../../renderer/ui';
import { Textarea } from '../../components/ui/textarea';
import { NativeSelect } from '../../components/ui/native-select';

function errorText(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

export function CoverTemplatePanel({
  project,
  template,
  onSaved,
  onClose,
}: {
  project: Project;
  /** 迁移后的模板：保存时连同系列元素一起写入。 */
  template: CoverTemplate;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(template);
  const [pending, setPending] = useState('');

  function change(patch: Partial<CoverTemplate>) {
    setDraft((current) => ({ ...current, ...patch }));
  }

  async function addSample() {
    setPending('sample');
    try {
      const sample = await unwrap(window.studio.covers.importSample({ projectId: project.id }));
      if (sample) change({ sampleFileIds: [...draft.sampleFileIds, sample.fileId] });
    } catch (reason) {
      toast.error(uiText('添加参考封面失败：{0}', errorText(reason)));
    } finally {
      setPending('');
    }
  }

  /** AI 总结风格读的是已保存的参考封面，先保存当前草稿。 */
  async function analyzeStyle() {
    setPending('style');
    try {
      await saveDraft();
      const result = await unwrap(window.studio.covers.analyzeStyle({ projectId: project.id }));
      change({ imageStyle: result.imageStyle });
      toast.success(uiText('已总结画面风格，确认后保存模板。'));
    } catch (reason) {
      toast.error(uiText('总结风格失败：{0}', errorText(reason)));
    } finally {
      setPending('');
    }
  }

  async function saveDraft() {
    const latest = await unwrap(window.studio.projects.list());
    const current = latest.find((item) => item.id === project.id) ?? project;
    await unwrap(
      window.studio.covers.saveTemplate({
        projectId: project.id,
        expectedRevision: current.revision,
        template: draft,
      }),
    );
    await onSaved();
  }

  async function save() {
    setPending('save');
    try {
      await saveDraft();
      toast.success(uiText('已保存封面系列模板。'));
      onClose();
    } catch (reason) {
      toast.error(uiText('保存模板失败：{0}', errorText(reason)));
    } finally {
      setPending('');
    }
  }

  return (
    <Modal title={uiText('封面系列模板')} onClose={onClose} wide>
      <Field label={uiText('画面风格')} hint={uiText('生成每集画面时放在提示词最前面')}>
        <Textarea
          rows={3}
          value={draft.imageStyle}
          onChange={(event) => change({ imageStyle: event.target.value })}
        />
      </Field>

      <div className="cover-samples" aria-label={uiText('参考封面')}>
        {draft.sampleFileIds.map((fileId) => (
          <span className="cover-sample" key={fileId}>
            <MediaImage fileId={fileId} alt={uiText('参考封面')} />
            <button
              type="button"
              aria-label={uiText('移除参考封面')}
              onClick={() =>
                change({ sampleFileIds: draft.sampleFileIds.filter((id) => id !== fileId) })
              }
            >
              <X size={13} />
            </button>
          </span>
        ))}
        <Button
          small
          loading={pending === 'sample'}
          disabled={!!pending}
          onClick={() => void addSample()}
        >
          <Upload size={14} />
          {uiText('添加参考封面')}
        </Button>
        <Button
          small
          title={uiText('让 AI 看参考封面，总结共同的画面风格')}
          loading={pending === 'style'}
          disabled={!!pending || !draft.sampleFileIds.length}
          onClick={() => void analyzeStyle()}
        >
          <Sparkles size={14} />
          {uiText('AI 总结风格')}
        </Button>
      </div>

      <Field
        label={uiText('简介要求')}
        hint={uiText(
          '写视频简介时遵循：频道名、标题格式、固定结尾等；也可以直接贴一段以前的简介作范例',
        )}
      >
        <Textarea
          rows={4}
          value={draft.descriptionGuide ?? ''}
          placeholder={uiText(
            '例如：频道名 Grace Daily English；标题以“| Slow English (A2)”结尾。',
          )}
          onChange={(event) => change({ descriptionGuide: event.target.value })}
        />
      </Field>

      <Field label={uiText('新建文字的字体')}>
        <NativeSelect
          value={draft.defaultFont ?? 'Arial Black'}
          onChange={(event) => change({ defaultFont: event.target.value })}
        >
          {installedGraphicFonts().map((font) => (
            <option key={font.family} value={font.family}>
              {uiText(font.label)}
            </option>
          ))}
        </NativeSelect>
      </Field>

      <div className="modal-actions">
        <Button onClick={onClose} disabled={pending === 'save'}>
          {uiText('取消')}
        </Button>
        <Button
          primary
          loading={pending === 'save'}
          disabled={!!pending}
          onClick={() => void save()}
        >
          {uiText('保存模板')}
        </Button>
      </div>
    </Modal>
  );
}
