import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { AudioLines, Sparkles } from 'lucide-react';
import { Button, Status, mediaUrl, unwrap } from '../../renderer/ui';
import type { Settings } from '../../shared/domain';
import { NativeSelect } from '../../components/ui/native-select';
import { NoticeToast } from '../../renderer/NoticeToast';
import { useToolHistory } from './useToolHistory';
import { Textarea } from '../../components/ui/textarea';
import { FavoriteButton } from '../favorites/FavoriteButton';
import { isSpeechWorkflow } from '../workflows/audio-capabilities';

const DRAFT_KEY = 'speech-tool-text-v1';
function readText() {
  try {
    return localStorage.getItem(DRAFT_KEY) ?? '';
  } catch {
    return '';
  }
}

/** 独立语音合成入口，工作流快照与成功结果沿用后台任务持久化。 */
export function SpeechToolPage({ settings }: { settings: Settings }) {
  const [text, setText] = useState(readText);
  const [workflowId, setWorkflowId] = useState('');
  const [pending, setPending] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [offset, setOffset] = useState(0);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const workflows = settings.workflows.filter(isSpeechWorkflow);
  const effectiveWorkflowId = workflowId || settings.speechWorkflowId || '';
  const history = useToolHistory('speech', offset, { successfulOnly: true, selectedId });
  const current =
    history.items.find((item) => item.id === selectedId) ??
    (history.selected?.id === selectedId ? history.selected : undefined) ??
    history.items[0];
  const fileId = current?.results[0]?.fileId;
  useEffect(() => {
    if (history.error) showNotice(history.error);
  }, [history.error]);
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, text);
    } catch {}
  }, [text]);

  function showNotice(message: string) {
    setNotice((current) => ({ message, sequence: current.sequence + 1 }));
  }
  async function generate() {
    if (pending) return;
    setPending(true);
    try {
      const job = await unwrap(
        window.studio.h3Tool.generateSpeech({ text, workflowId: effectiveWorkflowId || undefined }),
      );
      setSelectedId(job.id);
      setOffset(0);
      showNotice(uiText('语音任务已加入队列。'));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }
  async function save() {
    if (!fileId) return;
    try {
      await unwrap(window.studio.media.saveAs({ fileId }));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    }
  }
  return (
    <section className="h3-tool-page speech-tool-page">
      <div className="page-heading">
        <h1>{uiText('语音生成')}</h1>
      </div>
      <div className="h3-tool-layout">
        <section className="h3-tool-controls" aria-label={uiText('语音生成输入')}>
          <div className="h3-mode-cards">
            <strong>{uiText('文字转语音')}</strong>
          </div>
          <div className="image-tool-editor">
            <div className="image-tool-prompt">
              <div className="image-tool-composer">
                <label className="image-tool-composer-label" htmlFor="speech-tool-text">
                  {uiText('配音文本')}
                </label>
                <Textarea
                  id="speech-tool-text"
                  className="rounded-none border-0 bg-transparent px-4 shadow-none focus-visible:ring-0 dark:bg-transparent"
                  aria-label={uiText('配音文本')}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  placeholder={uiText('输入需要朗读的台词、旁白或解说内容')}
                />
                <div className="image-tool-composer-toolbar">
                  <div className="image-tool-options">
                    <NativeSelect
                      className="border-0 bg-transparent shadow-none dark:bg-transparent"
                      aria-label={uiText('语音工作流')}
                      value={effectiveWorkflowId}
                      onChange={(event) => setWorkflowId(event.target.value)}
                    >
                      <option value="">{uiText('请选择语音工作流')}</option>
                      {workflows.map((workflow) => (
                        <option key={workflow.id} value={workflow.id}>
                          {workflow.name}
                          {settings.speechWorkflowId === workflow.id ? uiText('（默认）') : ''}
                        </option>
                      ))}
                    </NativeSelect>
                    <span className="muted">{uiText('{0} 字', text.length)}</span>
                  </div>
                  <Button
                    primary
                    disabled={
                      pending || !workflows.some((workflow) => workflow.id === effectiveWorkflowId)
                    }
                    loading={pending}
                    onClick={generate}
                    title={!effectiveWorkflowId ? uiText('请先配置并选择语音工作流') : undefined}
                  >
                    <Sparkles size={16} />
                    {uiText('生成语音')}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </section>
        <aside className="h3-tool-output" aria-label={uiText('语音试听与生成历史')}>
          <section className="h3-preview-panel">
            <div className="h3-section-heading">
              <h2>{uiText('语音试听')}</h2>
            </div>
            <div className="h3-video-preview">
              <div className="h3-preview-empty">
                <AudioLines size={36} />
                {fileId ? (
                  <audio
                    key={fileId}
                    src={mediaUrl(fileId)}
                    controls
                    preload="metadata"
                    aria-label={uiText('生成语音试听')}
                  />
                ) : (
                  <strong>
                    {current ? uiText('等待语音生成完成') : uiText('在这里试听生成的语音')}
                  </strong>
                )}
                {!workflows.length && (
                  <span>{uiText('请在「ComfyUI 工作流」中添加语音工作流')}</span>
                )}
              </div>
            </div>
            {current && (
              <div className="h3-preview-toolbar">
                <Status value={current.status} />
                <div className="h3-preview-actions">
                  {current.status === 'succeeded' && current.results[0] && (
                    <FavoriteButton
                      key={current.results[0].id}
                      resultId={current.results[0].id}
                      onNotice={showNotice}
                    />
                  )}
                  <Button
                    small
                    onClick={() => {
                      setText(current.snapshot.prompt);
                      setWorkflowId(current.snapshot.workflow?.id ?? '');
                    }}
                  >
                    {uiText('恢复输入')}
                  </Button>
                  {fileId && (
                    <Button small onClick={save}>
                      {uiText('保存语音')}
                    </Button>
                  )}
                </div>
              </div>
            )}
            {current?.error && (
              <details>
                <summary>{uiText('查看任务详情')}</summary>
                {current.error}
              </details>
            )}
          </section>
          <section className="h3-history-panel" aria-label={uiText('语音生成历史')}>
            <div className="h3-section-heading">
              <h2>{uiText('生成历史')}</h2>
              <small className="muted">{uiText('{0} 次生成', history.total)}</small>
            </div>
            <div className="h3-history-list">
              {history.items.map((item) => (
                <button
                  key={item.id}
                  className={`h3-history-item${current?.id === item.id ? ' selected' : ''}`}
                  onClick={() => setSelectedId(item.id)}
                  aria-pressed={current?.id === item.id}
                >
                  <div className="h3-history-caption">
                    <AudioLines size={18} />
                    <strong>{item.snapshot.workflow?.name}</strong>
                    <small>{item.results[0]?.info?.durationSeconds.toFixed(2)}s</small>
                    <p>{item.snapshot.prompt}</p>
                    <small>{new Date(item.createdAt).toLocaleString(getInterfaceLanguage())}</small>
                  </div>
                </button>
              ))}
            </div>
            {!history.total && <p className="muted">{uiText('生成的语音会保存在这里。')}</p>}
            {history.total > 20 && (
              <div className="h3-history-paging">
                <Button small disabled={!offset} onClick={() => setOffset(offset - 20)}>
                  {uiText('上一页')}
                </Button>
                <Button
                  small
                  disabled={offset + 20 >= history.total}
                  onClick={() => setOffset(offset + 20)}
                >
                  {uiText('下一页')}
                </Button>
              </div>
            )}
          </section>
        </aside>
      </div>
      <NoticeToast key={notice.sequence} message={notice.message} />
    </section>
  );
}
