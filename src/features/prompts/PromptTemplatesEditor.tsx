import { NativeSelect } from '../../components/ui/native-select';
import { Textarea } from '../../components/ui/textarea';
import React, { useEffect, useRef, useState } from 'react';
import { Save, RotateCcw, Eye } from 'lucide-react';
import type { PromptTemplateService } from './service';
import type { PromptKey } from './catalog';
import { Button, Field, Modal, unwrap, type ViewProps } from '../../renderer/ui';
type Template = ReturnType<PromptTemplateService['get']>;
export function PromptTemplatesEditor({
  scope = 'general',
  onDirtyChange,
  ...view
}: ViewProps & { scope?: 'general' | 'h3'; onDirtyChange: (dirty: boolean) => void }) {
  const [templates, setTemplates] = useState<Template[]>([]),
    [key, setKey] = useState<PromptKey>(scope === 'h3' ? 'h3:T2VA' : 'script'),
    [system, setSystem] = useState(''),
    [task, setTask] = useState(''),
    [notice, setNotice] = useState(''),
    [error, setError] = useState(''),
    [preview, setPreview] = useState<{ system: string; task: string }>();
  const systemRef = useRef<HTMLTextAreaElement>(null),
    taskRef = useRef<HTMLTextAreaElement>(null),
    active = useRef<'system' | 'task'>('task');
  const current = templates.find((t) => t.key === key),
    dirty = !!current && (system !== current.systemPrompt || task !== current.taskPrompt);
  useEffect(() => {
    let mounted = true;
    void unwrap(window.studio.promptTemplates.list({ scope }))
      .then((result) => {
        if (!mounted) return;
        const rows = result.filter((template) => template.key !== 'translate');
        setTemplates(rows);
        const first = rows[0];
        setKey(first.key);
        setSystem(first.systemPrompt);
        setTask(first.taskPrompt);
      })
      .catch((e) => {
        if (mounted) setError(e.message);
      });
    return () => {
      mounted = false;
    };
  }, [scope]);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty]);
  const edit = (field: 'system' | 'task', value: string) => {
    field === 'system' ? setSystem(value) : setTask(value);
    setNotice('');
  };
  const choose = (next: PromptKey) => {
    if (dirty && !confirm('尚有未保存的提示词修改，放弃并切换环节？')) return;
    const template = templates.find((t) => t.key === next)!;
    setKey(next);
    setSystem(template.systemPrompt);
    setTask(template.taskPrompt);
    setNotice('');
    setError('');
  };
  const insert = (name: string) => {
    const field = active.current,
      element = field === 'system' ? systemRef.current : taskRef.current,
      text = field === 'system' ? system : task,
      start = element?.selectionStart ?? text.length,
      end = element?.selectionEnd ?? start,
      token = `{{${name}}}`;
    edit(field, text.slice(0, start) + token + text.slice(end));
    requestAnimationFrame(() => {
      if (element?.isConnected) {
        element.focus();
        element.setSelectionRange(start + token.length, start + token.length);
      }
    });
  };
  if (error && !current) return <div className="inline-error">{error}</div>;
  if (!current) return <p className="muted">正在读取提示词模板…</p>;
  return (
    <section className="panel prompt-template-editor">
      <div className="section-heading">
        <div>
          <h2>{scope === 'h3' ? 'H3 提示词' : 'LLM 提示词模板'}</h2>
          <p className="muted">
            {scope === 'h3'
              ? '五种 H3 生成类型独立配置。仅发送此处配置的系统提示词和任务提示词，不追加其他消息。需要脚本、分镜和当前段数据时，请在模板中插入 {{context_json}}；需要类型规则时插入 {{mode_requirements}}。H3 中 brief 为当前段描述，video_brief 为全片创意；target_seconds 为当前段时长，video_target_seconds 为全片目标时长。'
              : '分别设置各环节的系统提示词和任务提示词。占位符在执行时替换成当前内容，保存后用于后续任务。'}
          </p>
        </div>
        <div className="row">
          <Button
            disabled={view.busy}
            onClick={() =>
              void view.run(async () =>
                setPreview(
                  await unwrap(
                    window.studio.promptTemplates.preview({
                      key,
                      systemPrompt: system,
                      taskPrompt: task,
                    }),
                  ),
                ),
              )
            }
          >
            <Eye size={16} />
            示例预览
          </Button>
          <Button
            primary
            disabled={view.busy}
            onClick={() =>
              void view.run(async () => {
                const saved = await unwrap(
                  window.studio.promptTemplates.save({
                    key,
                    systemPrompt: system,
                    taskPrompt: task,
                    expectedRevision: current.revision,
                  }),
                );
                setTemplates((rows) => rows.map((t) => (t.key === key ? saved : t)));
                setSystem(saved.systemPrompt);
                setTask(saved.taskPrompt);
                setNotice('模板已保存，将用于后续该环节的 LLM 请求。');
              })
            }
          >
            <Save size={16} />
            保存模板
          </Button>
        </div>
      </div>
      <div className="form-grid">
        <Field label={scope === 'h3' ? 'H3 生成类型' : 'LLM 环节'}>
          <NativeSelect
            value={key}
            disabled={view.busy}
            onChange={(e) => choose(e.target.value as PromptKey)}
          >
            {templates.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <div className="row">
          <span className="badge">
            {dirty ? '有未保存修改' : current.customized ? '自定义模板' : '默认模板'}
          </span>
          <Button
            small
            disabled={view.busy}
            onClick={() => {
              setSystem(current.defaults.systemPrompt);
              setTask(current.defaults.taskPrompt);
              setNotice('已载入本环节默认模板，点击保存后生效。');
            }}
          >
            <RotateCcw size={14} />
            {scope === 'h3' ? '恢复本类型默认' : '恢复本环节默认'}
          </Button>
        </div>
      </div>
      {notice && <p className="inline-notice">{notice}</p>}
      <div className="section-heading">
        <h3>系统提示词</h3>
        <Button
          small
          disabled={view.busy}
          onClick={() => {
            setSystem(current.defaults.systemPrompt);
            setNotice('已载入默认系统提示词，点击保存后生效。');
          }}
        >
          恢复默认系统提示词
        </Button>
      </div>
      <Textarea
        ref={systemRef}
        aria-label="系统提示词模板"
        className="code-input"
        rows={8}
        value={system}
        disabled={view.busy}
        onFocus={() => (active.current = 'system')}
        onChange={(e) => edit('system', e.target.value)}
      />
      <div className="section-heading">
        <h3>任务提示词</h3>
        <Button
          small
          disabled={view.busy}
          onClick={() => {
            setTask(current.defaults.taskPrompt);
            setNotice('已载入默认任务提示词，点击保存后生效。');
          }}
        >
          恢复默认任务提示词
        </Button>
      </div>
      <Textarea
        ref={taskRef}
        aria-label="任务提示词模板"
        className="code-input"
        rows={8}
        value={task}
        disabled={view.busy}
        onFocus={() => (active.current = 'task')}
        onChange={(e) => edit('task', e.target.value)}
      />
      <h3>预设占位符</h3>
      <p className="muted">
        点击可插入到最近编辑的输入框。结构化内容以 JSON
        填入，文字原样填入；不会递归解释任务内容中的占位符。
      </p>
      <div className="template-placeholders">
        {current.placeholders.map((variable) => (
          <button
            type="button"
            className="button small"
            key={variable.key}
            disabled={view.busy}
            title={variable.label}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insert(variable.key)}
          >
            {variable.label} <code>{`{{${variable.key}}}`}</code>
          </button>
        ))}
      </div>
      <details>
        <summary>本环节默认输出要求</summary>
        <p className="muted">{current.outputRequirements}</p>
      </details>
      {preview && (
        <Modal title="提示词示例预览" wide onClose={() => setPreview(undefined)}>
          <p className="muted">
            使用内置示例数据，不调用 LLM。实际执行时使用当前视频或工作流内容。
          </p>
          <Field label="示例系统提示词">
            <Textarea className="code-input" rows={8} readOnly value={preview.system} />
          </Field>
          <Field label="示例任务提示词">
            <Textarea className="code-input" rows={8} readOnly value={preview.task} />
          </Field>
        </Modal>
      )}
    </section>
  );
}
