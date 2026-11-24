/** 宫格与关键帧共用紧凑图片面板；版本来自任务历史，采用关系保存在当前工具草稿。 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { Check, Download, ImagePlus, Upload, WandSparkles, ZoomIn } from 'lucide-react';
import { Button, Modal, Status, mediaUrl, unwrap } from '../../renderer/ui';
import { ImageViewer } from '../../renderer/ImageViewer';
import { NativeSelect } from '../../components/ui/native-select';
import { PromptTextEditor } from '../storyboard/PromptTextEditor';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { panelsFromBeats } from '../storyboard/panels';
import {
  adoptBoardVersion,
  boardSignature,
  boardTargetKey,
  setStoryboardTarget,
  storyboardTarget,
} from './storyboard-state';
import { useToolHistory } from './useToolHistory';
import { FavoritePicker } from '../favorites/FavoritePicker';
import type {
  H3ToolInput,
  ToolBoardDraft,
  ToolBoardTarget,
  ToolBoardVersion,
  ToolMedia,
} from './types';

export function ToolStoryboardPanel({
  input,
  target,
  videoFileId,
  onChange,
  onTargetChange,
  onNotice,
  onBusyChange,
}: {
  input: H3ToolInput;
  target: ToolBoardTarget;
  videoFileId?: string;
  onChange: (input: H3ToolInput) => void;
  onTargetChange: (target: ToolBoardTarget) => void;
  onNotice: (message: string) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [pending, setPending] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [submittedJobId, setSubmittedJobId] = useState('');
  const [offset, setOffset] = useState(0);
  const [zoom, setZoom] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const latest = useRef(input);
  const alive = useRef(true);
  latest.current = input;
  const draft = storyboardTarget(input, target);
  const language = draft.language ?? 'zh';
  const signature = boardSignature(input, target);
  const history = useToolHistory('h3-board', offset, {
    recordId: input.archiveId,
    sessionId: input.storyboard!.sessionId,
    targetKey: boardTargetKey(target),
  });
  const targetName =
    target.kind === 'grid'
      ? uiText('宫格故事板')
      : target.kind === 'last_frame'
        ? uiText('段尾帧')
        : uiText(
            '镜头 {0} 关键帧',
            (input.shots?.findIndex((shot) => shot.id === target.shotId) ?? -1) + 1,
          );
  const availableVersions: ToolBoardVersion[] = [
    ...draft.imports.slice().reverse(),
    ...history.items.flatMap((job) =>
      job.results.map((result) => ({
        id: result.id,
        fileId: result.fileId,
        name: targetName,
        signature: job.snapshot.tool!.board!.signature,
      })),
    ),
    ...(draft.adopted ? [draft.adopted] : []),
  ];
  const versions = availableVersions.filter(
    (item, index) => availableVersions.findIndex((candidate) => candidate.id === item.id) === index,
  );
  const version =
    versions.find((item) => item.id === selectedId) ??
    versions.find((item) => item.id === draft.adopted?.id) ??
    versions[0];
  const activeJob = history.items.find(isJobFollowUpActive);
  const grid =
    target.kind === 'grid' ? panelsFromBeats(input.shots ?? [], input.seconds) : undefined;
  const issue =
    grid && !grid.ok
      ? grid.reason
      : target.kind !== 'grid' && !input.shots?.length
        ? uiText('请先添加镜头。')
        : undefined;
  const adopted = !!version && draft.adopted?.id === version.id;
  const stale = !!version && version.signature !== signature;

  useEffect(() => {
    onBusyChange?.(!!pending || captureOpen || favoritesOpen);
    return () => onBusyChange?.(false);
  }, [pending, captureOpen, favoritesOpen, onBusyChange]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (history.error) onNotice(history.error);
  }, [history.error, onNotice]);
  useEffect(() => {
    const result = history.items.find((job) => job.id === submittedJobId)?.results[0];
    if (result) {
      setSelectedId(result.id);
      setSubmittedJobId('');
    }
  }, [history.items, submittedJobId]);

  function changeDraft(patch: Partial<ToolBoardDraft>) {
    onChange(
      setStoryboardTarget(latest.current, target, {
        ...storyboardTarget(latest.current, target),
        ...patch,
      }),
    );
  }
  async function action(name: string, task: () => Promise<void>) {
    if (pending) return;
    setPending(name);
    try {
      await task();
    } catch (error) {
      if (alive.current) onNotice(error instanceof Error ? error.message : String(error));
    } finally {
      if (alive.current) setPending('');
    }
  }
  async function writePrompt() {
    const source = structuredClone(input);
    const promptBefore = JSON.stringify(draft.prompt);
    await action('prompt', async () => {
      const result = await unwrap(window.studio.h3Tool.writeBoardPrompt({ input: source, target }));
      if (!alive.current) return;
      if (
        latest.current.storyboard?.sessionId !== source.storyboard?.sessionId ||
        boardSignature(latest.current, target) !== result.signature ||
        JSON.stringify(storyboardTarget(latest.current, target).prompt) !== promptBefore
      ) {
        onNotice(uiText('内容已变化，未覆盖当前提示词。'));
        return;
      }
      changeDraft({
        prompt: result.prompt,
        promptSignatures: { zh: result.signature, en: result.signature },
      });
      onNotice(uiText('分镜图提示词已编写。'));
    });
  }
  async function generateImage() {
    await action('generate', async () => {
      const job = await unwrap(
        window.studio.h3Tool.generateBoardImage({ input: structuredClone(input), target }),
      );
      if (alive.current) {
        setOffset(0);
        setSubmittedJobId(job.id);
        onNotice(uiText('分镜图任务已加入队列。'));
      }
    });
  }
  function addImportedImage(media: ToolMedia) {
    const current = latest.current;
    const version: ToolBoardVersion = {
      id: media.fileId,
      fileId: media.fileId,
      name: media.name,
      signature: boardSignature(current, target),
    };
    const imports = storyboardTarget(current, target).imports;
    if (imports.length >= 100) {
      onNotice(uiText('当前分镜图的导入版本已达上限。'));
      return;
    }
    changeDraft({ imports: [...imports, version] });
    setSelectedId(version.id);
  }
  async function importImage() {
    await action('import', async () => {
      const selection = await unwrap(
        window.studio.desktop.chooseFiles({
          title: uiText('导入分镜图片'),
          kind: 'open',
          extensions: ['png', 'jpg', 'jpeg', 'webp'],
        }),
      );
      if (!selection?.paths.length) return;
      const media = await unwrap(
        window.studio.h3Tool.importMedia({
          paths: selection.paths,
          kind: 'image',
          recordId: input.archiveId,
          toolKind: 'h3-video',
        }),
      );
      if (alive.current) addImportedImage(media[0]);
    });
  }
  function adopt(role?: 'first' | 'last') {
    if (!version) return;
    try {
      onChange(adoptBoardVersion(input, target, version, role));
      onNotice(
        role === 'first'
          ? uiText('已设为首帧。')
          : role === 'last'
            ? uiText('已设为尾帧。')
            : uiText('已采用分镜图，参考生视频时会一并提交。'),
      );
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    }
  }
  async function cancelJob() {
    if (activeJob)
      await action('cancel', async () => {
        await unwrap(window.studio.jobs.cancel({ jobId: activeJob.id }));
      });
  }

  return (
    <section className="h3-storyboard-panel" aria-label={uiText('分镜图编辑')}>
      <div className="h3-board-kind" role="tablist" aria-label={uiText('分镜图类型')}>
        <button
          role="tab"
          aria-selected={target.kind === 'grid'}
          onClick={() => onTargetChange({ kind: 'grid' })}
        >
          {uiText('宫格故事板')}
        </button>
        <button
          role="tab"
          aria-selected={target.kind === 'keyframe'}
          disabled={!input.shots?.length}
          onClick={() => onTargetChange({ kind: 'keyframe', shotId: input.shots![0].id })}
        >
          {uiText('关键帧')}
        </button>
        <button
          role="tab"
          aria-selected={target.kind === 'last_frame'}
          disabled={!input.shots?.length}
          onClick={() => onTargetChange({ kind: 'last_frame' })}
        >
          {uiText('尾帧')}
        </button>
      </div>
      {target.kind === 'keyframe' && (
        <NativeSelect
          size="sm"
          aria-label={uiText('关键帧所属镜头')}
          value={target.shotId}
          onChange={(event) => onTargetChange({ kind: 'keyframe', shotId: event.target.value })}
        >
          {input.shots?.map((shot, index) => (
            <option key={shot.id} value={shot.id}>
              {uiText('镜头 {0} · {1}–{2} 秒', index + 1, shot.start, shot.end)}
            </option>
          ))}
        </NativeSelect>
      )}
      <div className="h3-board-preview">
        {version ? (
          <button type="button" onClick={() => setZoom(true)} aria-label={uiText('放大分镜图')}>
            <img src={mediaUrl(version.fileId)} alt={targetName} />
            <ZoomIn size={16} />
          </button>
        ) : (
          <div className="h3-board-empty">
            <ImagePlus size={28} />
            <span>{activeJob ? uiText('分镜图正在生成') : uiText('生成或导入分镜图')}</span>
          </div>
        )}
      </div>
      <div className="h3-board-status" aria-live="polite">
        {activeJob ? (
          <>
            <Status value={activeJob.status} />
            <Button small onClick={cancelJob}>
              {uiText('取消任务')}
            </Button>
          </>
        ) : (
          <span title={issue}>
            {stale
              ? uiText('内容已变化，需要重新生成或导入')
              : adopted
                ? uiText('已采用')
                : (issue ??
                  (target.kind === 'grid'
                    ? uiText('只参考镜头设计，不保留格线或素描画风')
                    : uiText('采用后可作为镜头锚点或首尾帧')))}
          </span>
        )}
      </div>
      <div className="h3-board-actions">
        <Button small primary disabled={!version || stale || !!pending} onClick={() => adopt()}>
          <Check size={13} />
          {uiText('采用此版本')}
        </Button>
        {draft.adopted && (
          <Button
            small
            disabled={!!pending}
            onClick={() => changeDraft({ adopted: undefined, role: undefined })}
          >
            {uiText('取消采用')}
          </Button>
        )}
        {target.kind !== 'grid' && (
          <>
            <Button small disabled={!version || stale || !!pending} onClick={() => adopt('first')}>
              {uiText('用作首帧')}
            </Button>
            <Button small disabled={!version || stale || !!pending} onClick={() => adopt('last')}>
              {uiText('用作尾帧')}
            </Button>
          </>
        )}
        <Button small disabled={!!pending} onClick={importImage}>
          <Upload size={13} />
          {uiText('导入图片')}
        </Button>
        <Button small disabled={!!pending} onClick={() => setFavoritesOpen(true)}>
          {uiText('从收藏库选择')}
        </Button>
        {target.kind !== 'grid' && videoFileId && (
          <Button small disabled={!!pending} onClick={() => setCaptureOpen(true)}>
            {uiText('截取当前视频')}
          </Button>
        )}
        {version && (
          <Button
            small
            onClick={() =>
              void action('save', async () => {
                await unwrap(
                  window.studio.media.saveAs({
                    fileId: version.fileId,
                    defaultName: `${targetName}.png`,
                  }),
                );
              })
            }
          >
            <Download size={13} />
            {uiText('保存')}
          </Button>
        )}
      </div>
      {!!versions.length && (
        <div className="h3-board-versions" aria-label={uiText('分镜图版本')}>
          {versions.map((item, index) => (
            <button
              key={item.id}
              aria-label={uiText('分镜图版本 {0}', index + 1)}
              aria-pressed={version?.id === item.id}
              onClick={() => setSelectedId(item.id)}
            >
              <img src={mediaUrl(item.fileId)} alt={uiText('版本 {0}', index + 1)} />
              {draft.adopted?.id === item.id && <Check size={12} />}
            </button>
          ))}
        </div>
      )}
      {history.total > 20 && (
        <div className="h3-history-paging">
          <Button small disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 20))}>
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
      <div className="h3-board-prompt-heading">
        <span>{target.kind === 'grid' ? uiText('宫格提示词') : uiText('关键帧提示词')}</span>
        <div role="tablist" aria-label={uiText('分镜图提示词语言')}>
          {(['zh', 'en'] as const).map((value) => (
            <button
              key={value}
              role="tab"
              aria-selected={language === value}
              onClick={() => changeDraft({ language: value })}
            >
              {value === 'zh' ? uiText('中文') : 'English'}
            </button>
          ))}
        </div>
        <Button
          small
          disabled={!!pending || !!issue}
          loading={pending === 'prompt'}
          onClick={writePrompt}
        >
          <WandSparkles size={13} />
          {uiText('编写')}
        </Button>
      </div>
      <PromptTextEditor
        key={language}
        aria-label={language === 'zh' ? uiText('中文分镜图提示词') : uiText('English 分镜图提示词')}
        value={draft.prompt[language]}
        disabled={!!pending}
        onChange={(value) =>
          changeDraft({
            prompt: { ...draft.prompt, [language]: value },
            language,
            promptSignatures: { ...draft.promptSignatures, [language]: signature },
          })
        }
        placeholder={uiText('根据镜头自动编写，也可直接填写')}
      />
      <div className="h3-board-generate">
        <Button
          primary
          small
          disabled={!!pending || !!activeJob || !!issue || !draft.prompt[language].trim()}
          loading={pending === 'generate'}
          onClick={generateImage}
        >
          {target.kind === 'grid' ? uiText('生成宫格故事板') : uiText('生成关键帧')}
        </Button>
        {history.items[0]?.error && (
          <details>
            <summary>{uiText('任务详情')}</summary>
            <p>{history.items[0].error}</p>
          </details>
        )}
      </div>
      {zoom && version && (
        <Modal title={uiText('分镜图片预览')} wide onClose={() => setZoom(false)}>
          <ImageViewer src={mediaUrl(version.fileId)} />
        </Modal>
      )}
      {favoritesOpen && (
        <FavoritePicker
          imagesOnly
          recordId={input.archiveId}
          onPick={(media) => addImportedImage(media[0])}
          onClose={() => setFavoritesOpen(false)}
        />
      )}
      {captureOpen && videoFileId && (
        <ToolFrameCapture
          fileId={videoFileId}
          onClose={() => setCaptureOpen(false)}
          onNotice={onNotice}
          onUse={(media) => {
            addImportedImage(media);
            setCaptureOpen(false);
          }}
        />
      )}
    </section>
  );
}

function ToolFrameCapture({
  fileId,
  onClose,
  onUse,
  onNotice,
}: {
  fileId: string;
  onClose: () => void;
  onUse: (media: ToolMedia) => void;
  onNotice: (message: string) => void;
}) {
  const [source, setSource] = useState('');
  const [pending, setPending] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let live = true;
    void unwrap(window.studio.media.preview({ fileId }))
      .then((value) => {
        if (live) setSource(value.url);
      })
      .catch((error) => onNotice(error.message));
    return () => {
      live = false;
    };
  }, [fileId, onNotice]);
  async function capture() {
    const video = videoRef.current;
    if (!video) return;
    setPending(true);
    try {
      const media = await unwrap(
        window.studio.h3Tool.captureBoardFrame({
          fileId,
          seconds: Math.min(video.currentTime, Math.max(0, video.duration - 0.01)),
        }),
      );
      onUse(media);
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <Modal
      title={uiText('截取视频画面')}
      wide
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      {source && (
        <video className="full-preview" src={source} ref={videoRef} controls preload="metadata" />
      )}
      <Button primary disabled={!source || pending} loading={pending} onClick={capture}>
        {uiText('使用当前画面')}
      </Button>
    </Modal>
  );
}
