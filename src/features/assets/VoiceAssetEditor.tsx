/**
 * 音色编辑页：左侧是名称、音色描述、语言和逐字文本（失焦即保存，不走草稿），
 * 右侧是当前采用版本的播放器和版本列表。新增版本可导入本地音频/视频，
 * 或从本项目的视频结果、剪辑素材中截取；首个版本自动采用，之后手动采用。
 */
import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Check, Plus, X } from 'lucide-react';
import type { Asset, AssetVersion, Project } from '../../shared/domain';
import { Button, Modal, mediaUrl, unwrap } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { NativeSelect } from '../../components/ui/native-select';
import { Badge } from '../../components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import type { AssetEditorState } from './asset-editor-state';
import { VoiceClipDialog, type VoiceClipRange, type VoiceClipSource } from './VoiceClipDialog';
import { formatVoiceDuration } from './VoiceWaveform';
import type { VoiceSourceOption } from './voice-service';

const LANGUAGE_OPTIONS: [string, string][] = [
  ['', '未指定'],
  ['zh', '中文'],
  ['en', '英语'],
  ['ja', '日语'],
];

const AUDIO_AND_VIDEO_EXTENSIONS = [
  'wav',
  'mp3',
  'm4a',
  'flac',
  'aac',
  'ogg',
  'mp4',
  'mov',
  'mkv',
  'webm',
];

/** prepared 表示来源是为本次截取临时提取的整轨音频，放弃截取时需要删除。 */
type PendingClip = VoiceClipSource & { resultId?: string; prepared: boolean };

function versionSourceLabel(version: AssetVersion) {
  const origin = version.sourceResultId ? uiText('视频结果截取') : uiText('导入');
  const range = version.sourceRange;
  return range
    ? uiText('{0} {1}–{2} 秒', origin, range.startSeconds.toFixed(1), range.endSeconds.toFixed(1))
    : origin;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function VoiceAssetEditor({
  asset,
  project,
  versions,
  onClose,
  onRefresh,
  onStateChange,
}: {
  asset: Asset;
  project: Project;
  versions: AssetVersion[];
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onStateChange: (state: AssetEditorState) => void;
}) {
  const [name, setName] = useState(asset.name);
  const [description, setDescription] = useState(asset.description ?? '');
  const [language, setLanguage] = useState(asset.voiceLanguage ?? '');
  const [transcript, setTranscript] = useState(asset.voiceTranscript ?? '');
  const [listeningVersionId, setListeningVersionId] = useState(asset.adoptedVersionId);
  const [pendingClip, setPendingClip] = useState<PendingClip>();
  const [sources, setSources] = useState<VoiceSourceOption[]>();
  const [preparing, setPreparing] = useState(false);

  const voiceVersions = versions
    .filter((version) => version.assetId === asset.id)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const listeningVersion =
    voiceVersions.find((version) => version.id === listeningVersionId) ??
    voiceVersions.find((version) => version.id === asset.adoptedVersionId);

  // 资料失焦即保存，编辑器本身没有未保存内容；切换素材时不需要询问。
  useEffect(() => {
    onStateChange({ dirty: false, pending: preparing });
  }, [preparing]);

  async function saveProfile() {
    const unchanged =
      name.trim() === asset.name &&
      description === (asset.description ?? '') &&
      language === (asset.voiceLanguage ?? '') &&
      transcript === (asset.voiceTranscript ?? '');
    if (unchanged) return;
    if (!name.trim()) {
      setName(asset.name);
      toast.error(uiText('请输入音色名称。'));
      return;
    }
    try {
      await unwrap(
        window.studio.voices.updateProfile({
          assetId: asset.id,
          expectedRevision: asset.revision,
          name,
          description,
          voiceTranscript: transcript,
          voiceLanguage: language,
        }),
      );
      await onRefresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function prepareClip(input: { path?: string; resultId?: string; fileId?: string }) {
    setPreparing(true);
    try {
      const prepared = await unwrap(window.studio.voices.prepare(input));
      setPendingClip({ ...prepared, resultId: input.resultId, prepared: !!input.path });
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPreparing(false);
    }
  }

  async function importFromFile() {
    try {
      const selection = await unwrap(
        window.studio.desktop.chooseFiles({
          title: uiText('选择参考音频或视频'),
          kind: 'open',
          extensions: AUDIO_AND_VIDEO_EXTENSIONS,
        }),
      );
      const path = selection?.paths[0];
      if (path) await prepareClip({ path });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function openVideoSources() {
    try {
      setSources(await unwrap(window.studio.voices.sources({ projectId: project.id })));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function chooseVideoSource(option: VoiceSourceOption) {
    setSources(undefined);
    await prepareClip(option.resultId ? { resultId: option.resultId } : { fileId: option.fileId });
  }

  /** 放弃截取：关闭弹窗，并删除为本次截取临时提取的整轨音频。 */
  async function cancelClip() {
    const clip = pendingClip;
    setPendingClip(undefined);
    if (!clip?.prepared) return;
    try {
      await unwrap(window.studio.voices.discardPrepared({ fileId: clip.fileId }));
    } catch {
      // 清理失败不影响编辑；临时文件只占空间，不被任何素材引用。
    }
  }

  async function saveClip(range: VoiceClipRange) {
    if (!pendingClip) return;
    try {
      const version = pendingClip.resultId
        ? await unwrap(
            window.studio.voices.clipFromResult({
              assetId: asset.id,
              resultId: pendingClip.resultId,
              ...range,
            }),
          )
        : await unwrap(
            window.studio.voices.import({
              assetId: asset.id,
              fileId: pendingClip.fileId,
              ...range,
            }),
          );
      setPendingClip(undefined);
      setListeningVersionId(version.id);
      toast.success(uiText('已添加音色版本'), { duration: 3500 });
      await onRefresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function adoptVersion(version: AssetVersion) {
    try {
      await unwrap(
        window.studio.voices.adopt({
          assetId: asset.id,
          versionId: version.id,
          expectedRevision: asset.revision,
        }),
      );
      toast.success(uiText('已采用该音色版本'), { duration: 3500 });
      await onRefresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <section
      className="ea-editor voice-asset-editor"
      aria-label={uiText('编辑音色 {0}', asset.name)}
    >
      <header className="voice-editor-heading">
        <h2>{asset.name}</h2>
        <Badge variant="secondary">{uiText('音色')}</Badge>
        <Button aria-label={uiText('关闭音色编辑')} title={uiText('关闭')} onClick={onClose}>
          <X size={16} />
        </Button>
      </header>
      <div className="voice-editor-body">
        <div className="voice-editor-profile">
          <label>
            {uiText('名称')}
            <Input
              aria-label={uiText('音色名称')}
              value={name}
              onChange={(event) => setName(event.target.value)}
              onBlur={() => void saveProfile()}
            />
          </label>
          <label>
            {uiText('音色描述')}
            <Textarea
              aria-label={uiText('音色描述')}
              placeholder={uiText('例如：二十多岁女声，明亮，语速偏快')}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              onBlur={() => void saveProfile()}
            />
          </label>
          <label>
            {uiText('语言')}
            <NativeSelect
              aria-label={uiText('音色语言')}
              value={language}
              onChange={(event) => setLanguage(event.target.value)}
              onBlur={() => void saveProfile()}
            >
              {LANGUAGE_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {uiText(label)}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label>
            {uiText('逐字文本（可选）')}
            <Textarea
              aria-label={uiText('参考音频逐字文本')}
              value={transcript}
              onChange={(event) => setTranscript(event.target.value)}
              onBlur={() => void saveProfile()}
            />
          </label>
        </div>
        <div className="voice-editor-versions">
          {listeningVersion ? (
            <audio
              key={listeningVersion.id}
              className="voice-editor-player"
              controls
              src={mediaUrl(listeningVersion.fileId)}
            />
          ) : (
            <p className="muted">
              {uiText('还没有参考音频。导入一段 5–30 秒干净的单人说话录音。')}
            </p>
          )}
          <div className="voice-versions-heading">
            <h3>{uiText('版本')}</h3>
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={preparing}
                render={<Button aria-label={uiText('新增音色版本')} />}
              >
                <Plus size={16} />
                {preparing ? uiText('准备中…') : uiText('新增版本')}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void importFromFile()}>
                  {uiText('导入音频或视频')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void openVideoSources()}>
                  {uiText('从项目视频截取')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <ul className="voice-version-list">
            {voiceVersions.map((version, index) => {
              const adopted = version.id === asset.adoptedVersionId;
              return (
                <li
                  key={version.id}
                  className={`voice-version-row${version.id === listeningVersion?.id ? ' is-listening' : ''}`}
                >
                  <button
                    type="button"
                    className="voice-version-select"
                    aria-label={uiText('试听版本 {0}', index + 1)}
                    onClick={() => setListeningVersionId(version.id)}
                  >
                    <strong>{uiText('版本 {0}', index + 1)}</strong>
                    <span>{uiText(versionSourceLabel(version))}</span>
                    <span>{formatVoiceDuration(version.durationSeconds)}</span>
                  </button>
                  {adopted ? (
                    <Badge variant="secondary">
                      <Check size={12} />
                      {uiText('已采用')}
                    </Badge>
                  ) : (
                    <Button
                      aria-label={uiText('采用版本 {0}', index + 1)}
                      onClick={() => void adoptVersion(version)}
                    >
                      {uiText('采用')}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      {sources && (
        <Modal title={uiText('选择视频来源')} onClose={() => setSources(undefined)}>
          {sources.length ? (
            <ul className="voice-source-list">
              {sources.map((option) => (
                <li key={option.key}>
                  <button type="button" onClick={() => void chooseVideoSource(option)}>
                    <strong>{option.title}</strong>
                    <span className="muted">
                      {new Date(option.createdAt).toLocaleString(getInterfaceLanguage())}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{uiText('本项目还没有带声音的视频结果或剪辑素材。')}</p>
          )}
        </Modal>
      )}
      {pendingClip && (
        <VoiceClipDialog
          source={pendingClip}
          onConfirm={saveClip}
          onClose={() => void cancelClip()}
        />
      )}
    </section>
  );
}
