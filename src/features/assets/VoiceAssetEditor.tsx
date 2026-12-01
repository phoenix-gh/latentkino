/**
 * 音频素材编辑页（音色、BGM、音效）：
 * - 左侧为名称与说明（失焦即保存，不走草稿）；音色额外包含语言和逐字文本。
 * - 右侧为当前试听版本的播放器和版本列表；BGM/音效支持整条直接导入，也支持本地音视频与项目视频截取。
 * - 首个版本自动采用，之后手动采用。
 */
import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Check, Plus, X } from 'lucide-react';
import type { Asset, AssetVersion, Project } from '../../shared/domain';
import { ASSET_TYPE_LABELS, isVoiceAsset } from '../../shared/asset-content';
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

const AUDIO_EXTENSIONS = ['mp3', 'wav', 'm4a', 'flac', 'aac', 'ogg'];

const AUDIO_AND_VIDEO_EXTENSIONS = [...AUDIO_EXTENSIONS, 'mp4', 'mov', 'mkv', 'webm'];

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

  const voice = isVoiceAsset(asset);
  const typeLabel = uiText(ASSET_TYPE_LABELS[asset.type]);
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
      (!voice ||
        (language === (asset.voiceLanguage ?? '') && transcript === (asset.voiceTranscript ?? '')));
    if (unchanged) return;
    if (!name.trim()) {
      setName(asset.name);
      toast.error(voice ? uiText('请输入音色名称。') : uiText('请输入素材名称。'));
      return;
    }
    try {
      await unwrap(
        window.studio.voices.updateProfile({
          assetId: asset.id,
          expectedRevision: asset.revision,
          name,
          description,
          ...(voice ? { voiceTranscript: transcript, voiceLanguage: language } : {}),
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

  /** BGM 与音效可直接导入整条音频文件，保留原始立体声与编码格式，无需弹窗截取。 */
  async function importWholeAudioFile() {
    try {
      const selection = await unwrap(
        window.studio.desktop.chooseFiles({
          title: uiText('选择音频文件'),
          kind: 'open',
          extensions: AUDIO_EXTENSIONS,
        }),
      );
      const path = selection?.paths[0];
      if (!path) return;
      setPreparing(true);
      try {
        const version = await unwrap(window.studio.voices.import({ assetId: asset.id, path }));
        setListeningVersionId(version.id);
        toast.success(uiText('已添加音频版本'), { duration: 3500 });
        await onRefresh();
      } finally {
        setPreparing(false);
      }
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function importFromFile() {
    try {
      const selection = await unwrap(
        window.studio.desktop.chooseFiles({
          title: voice ? uiText('选择参考音频或视频') : uiText('选择音频或视频'),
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
      toast.success(voice ? uiText('已添加音色版本') : uiText('已添加音频版本'), {
        duration: 3500,
      });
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
      toast.success(voice ? uiText('已采用该音色版本') : uiText('已采用该音频版本'), {
        duration: 3500,
      });
      await onRefresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  const descriptionLabel = voice
    ? uiText('音色描述')
    : asset.type === 'bgm'
      ? uiText('BGM 说明')
      : uiText('音效说明');
  const descriptionPlaceholder = voice
    ? uiText('例如：二十多岁女声，明亮，语速偏快')
    : asset.type === 'bgm'
      ? uiText('例如：轻快温暖的钢琴与木吉他，适合日常对话背景')
      : uiText('例如：清脆的叮咚提示音，用于字幕弹出或转场强调');
  const emptyAudioHint = voice
    ? uiText('还没有参考音频。导入一段 5–30 秒干净的单人说话录音。')
    : asset.type === 'bgm'
      ? uiText('还没有音频。直接导入整段 BGM，或从音频、视频中截取一段。')
      : uiText('还没有音频。直接导入整段音效，或从音频、视频中截取一段。');

  return (
    <section
      className="ea-editor voice-asset-editor"
      aria-label={voice ? uiText('编辑音色 {0}', asset.name) : uiText('编辑音频 {0}', asset.name)}
    >
      <header className="voice-editor-heading">
        <h2>{asset.name}</h2>
        <Badge variant="secondary">{typeLabel}</Badge>
        <Button
          aria-label={voice ? uiText('关闭音色编辑') : uiText('关闭音频编辑')}
          title={uiText('关闭')}
          onClick={onClose}
        >
          <X size={16} />
        </Button>
      </header>
      <div className="voice-editor-body">
        <div className="voice-editor-profile">
          <label>
            {uiText('名称')}
            <Input
              aria-label={voice ? uiText('音色名称') : uiText('素材名称')}
              value={name}
              onChange={(event) => setName(event.target.value)}
              onBlur={() => void saveProfile()}
            />
          </label>
          <label>
            {descriptionLabel}
            <Textarea
              aria-label={descriptionLabel}
              placeholder={descriptionPlaceholder}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              onBlur={() => void saveProfile()}
            />
          </label>
          {voice && (
            <>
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
            </>
          )}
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
            <p className="muted">{emptyAudioHint}</p>
          )}
          <div className="voice-versions-heading">
            <h3>{uiText('版本')}</h3>
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={preparing}
                render={
                  <Button aria-label={voice ? uiText('新增音色版本') : uiText('新增音频版本')} />
                }
              >
                <Plus size={16} />
                {preparing ? uiText('准备中…') : uiText('新增版本')}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {!voice && (
                  <DropdownMenuItem onSelect={() => void importWholeAudioFile()}>
                    {uiText('直接导入音频')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => void importFromFile()}>
                  {voice ? uiText('导入音频或视频') : uiText('导入并截取音频/视频')}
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
          title={voice ? uiText('截取参考音频') : uiText('截取音频')}
          recommendRange={voice}
          onConfirm={saveClip}
          onClose={() => void cancelClip()}
        />
      )}
    </section>
  );
}
