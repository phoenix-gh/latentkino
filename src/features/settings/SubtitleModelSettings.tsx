import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { Download, FolderOpen, X } from 'lucide-react';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Button, Field, unwrap, type ViewProps } from '../../renderer/ui';
import type { ModelRef, Settings } from '../../shared/domain';
import { supportsModelCapability } from '../../shared/model-capabilities';
import type { SubtitleEngine, SubtitleModelStatus } from '../editing/subtitle-model';
import { SettingsSectionHeading } from './SettingsSectionHeading';

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const refValue = (ref?: ModelRef) => (ref ? `${ref.providerId}::${ref.modelId}` : '');

/** 已启用提供商里标为“语音识别”的模型。 */
function speechModelChoices(settings: Settings) {
  return settings.providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models
        .filter((model) => supportsModelCapability(model, 'speech') && model.model.trim())
        .map((model) => ({
          ref: { providerId: provider.id, modelId: model.id },
          label: `${provider.name} · ${model.name || model.model}`,
        })),
    );
}

/**
 * 成片剪辑“自动生成字幕”的识别方式：本地 whisper.cpp 模型（一键下载或选择本地文件），
 * 或 LLM 提供商里标为“语音识别”的模型（OpenAI 兼容的 /audio/transcriptions）。
 * 下载在后台进行，进度由 subtitles.model 事件推送；离开设置页不会中断下载。
 */
export function SubtitleModelSettings({
  settings,
  onNotice,
  ...view
}: ViewProps & { settings: Settings; onNotice: (message: string) => void }) {
  const [status, setStatus] = useState<SubtitleModelStatus>();
  // 下载结束时根据前后状态提示成功或失败，只提示由下载引起的变化。
  const wasDownloading = useRef(false);
  // 提前 / 延后毫秒数的输入草稿：失去焦点或回车时才保存，输入过程中不反复提交。
  const [paddingDraft, setPaddingDraft] = useState('');

  useEffect(() => {
    let mounted = true;
    void unwrap(window.studio.subtitles.modelStatus()).then((next) => {
      if (mounted) setStatus(next);
    });
    const unsubscribe = window.studio.subscribe((event) => {
      if (event.type === 'subtitles.model' && mounted) setStatus(event.payload);
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!status) return;
    if (wasDownloading.current && !status.downloading)
      onNotice(
        status.error
          ? status.error
          : status.path
            ? uiText('字幕识别模型已下载。')
            : uiText('已取消下载。'),
      );
    wasDownloading.current = status.downloading;
  }, [status?.downloading]);

  useEffect(() => {
    if (status) setPaddingDraft(String(status.paddingMs));
  }, [status?.paddingMs]);

  const speechModels = speechModelChoices(settings);
  const engine = status?.engine ?? 'local';

  function setEngine(next: SubtitleEngine, modelRef?: ModelRef) {
    return view.run(async () => {
      setStatus(await unwrap(window.studio.subtitles.setEngine({ engine: next, modelRef })));
      onNotice(uiText('识别方式已更新。'));
    });
  }

  function changeEngine(next: SubtitleEngine) {
    if (next === 'local') return setEngine('local');
    // 切到 API 时沿用之前选过且仍可用的模型，否则取第一个语音识别模型。
    const kept = speechModels.find((choice) => refValue(choice.ref) === refValue(status?.modelRef));
    const chosen = kept ?? speechModels[0];
    if (!chosen) {
      onNotice(uiText('还没有语音识别模型：请先在“LLM 提供商”里给模型勾选“语音识别模型”。'));
      return;
    }
    return setEngine('api', chosen.ref);
  }

  function savePadding() {
    if (!status || paddingDraft === String(status.paddingMs)) return;
    const paddingMs = Number(paddingDraft);
    if (paddingDraft.trim() === '' || !Number.isInteger(paddingMs)) {
      setPaddingDraft(String(status.paddingMs));
      onNotice(uiText('请填写整数毫秒。'));
      return;
    }
    return view.run(async () => {
      try {
        setStatus(await unwrap(window.studio.subtitles.setPadding({ paddingMs })));
        onNotice(uiText('字幕提前 / 延后时间已保存，重新生成字幕后生效。'));
      } catch (error) {
        setPaddingDraft(String(status.paddingMs));
        throw error;
      }
    });
  }

  function download() {
    return view.run(async () => setStatus(await unwrap(window.studio.subtitles.downloadModel())));
  }

  function cancelDownload() {
    return view.run(async () =>
      setStatus(await unwrap(window.studio.subtitles.cancelModelDownload())),
    );
  }

  function chooseFile() {
    return view.run(async () => {
      const next = await unwrap(window.studio.subtitles.chooseModel());
      if (!next) return;
      setStatus(next);
      onNotice(uiText('字幕识别模型已设置。'));
    });
  }

  const downloadProgress =
    status?.downloading && status.totalBytes
      ? `${megabytes(status.receivedBytes ?? 0)} / ${megabytes(status.totalBytes)}`
      : status?.downloading
        ? megabytes(status.receivedBytes ?? 0)
        : '';

  return (
    <>
      <SettingsSectionHeading
        title={uiText('字幕识别')}
        description={uiText(
          '成片剪辑的“自动生成字幕”用语音识别找出台词和时间：可在本机用 whisper，也可调用 LLM 提供商的语音识别模型。',
        )}
      />
      <section className="panel settings-storage settings-subtitle-model">
        <Field label={uiText('识别方式')}>
          <NativeSelect
            value={engine}
            disabled={view.busy || !status}
            onChange={(event) => void changeEngine(event.target.value as SubtitleEngine)}
          >
            <option value="local">{uiText('本地 whisper（离线，不上传音频）')}</option>
            <option value="api">{uiText('LLM 提供商的语音识别模型')}</option>
          </NativeSelect>
        </Field>
        <Field
          label={uiText('字幕提前 / 延后（毫秒）')}
          hint={uiText(
            '开口前提前显示、说完后延后消失的时间，前后相同；相邻两句挨得太近时从中间分开。0–2000，默认 200。',
          )}
        >
          <Input
            type="number"
            min={0}
            max={2000}
            step={50}
            value={paddingDraft}
            disabled={view.busy || !status}
            onChange={(event) => setPaddingDraft(event.target.value)}
            onBlur={() => void savePadding()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        </Field>
        {engine === 'api' && (
          <>
            <Field label={uiText('语音识别模型')}>
              <NativeSelect
                value={refValue(status?.modelRef)}
                disabled={view.busy}
                onChange={(event) => {
                  const chosen = speechModels.find(
                    (choice) => refValue(choice.ref) === event.target.value,
                  );
                  if (chosen) void setEngine('api', chosen.ref);
                }}
              >
                {!speechModels.some(
                  (choice) => refValue(choice.ref) === refValue(status?.modelRef),
                ) && (
                  <option value={refValue(status?.modelRef)}>
                    {uiText('（所选模型已不可用）')}
                  </option>
                )}
                {speechModels.map((choice) => (
                  <option key={refValue(choice.ref)} value={refValue(choice.ref)}>
                    {uiText(choice.label)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <p className="muted">
              {uiText(
                '每个 V1 片段的原声会转成 MP3 上传到所选服务识别。在“LLM 提供商”里给模型勾选“语音识别模型”即可出现在这里；whisper-1 能给出每句的时间，只返回文字的模型会把整段作为一条字幕。',
              )}
            </p>
          </>
        )}
        {engine === 'local' && (
          <>
            <Field label={uiText('识别模型文件')}>
              <Input
                value={status?.path ?? ''}
                placeholder={status?.downloading ? uiText('正在下载…') : uiText('未配置')}
                readOnly
              />
            </Field>
            <p className="muted" aria-live="polite">
              {status?.downloading
                ? uiText('正在下载 {0}：{1}', uiText(status.label), downloadProgress)
                : status?.path
                  ? uiText('已就绪 · {0}', megabytes(status.sizeBytes ?? 0))
                  : uiText(
                      '尚未配置。可一键下载 {0}，或选择本地已有的 ggml 模型文件。',
                      uiText(status?.label ?? '默认多语言模型'),
                    )}
            </p>
            <div className="settings-subtitle-actions">
              {status?.downloading ? (
                <Button disabled={view.busy} onClick={cancelDownload}>
                  <X size={16} />
                  {uiText('取消下载')}
                </Button>
              ) : (
                <Button primary={!status?.path} disabled={view.busy || !status} onClick={download}>
                  <Download size={16} />
                  {status?.path ? uiText('重新下载默认模型') : uiText('下载模型')}
                </Button>
              )}
              <Button disabled={view.busy || status?.downloading} onClick={chooseFile}>
                <FolderOpen size={16} />
                {uiText('选择本地模型文件')}
              </Button>
            </div>
            <p className="muted">
              {uiText(
                '多语言模型会自动识别原声语言。使用旧英文模型时，首次生成会从 Hugging Face 下载多语言模型，也可选择已有的多语言 ggml 文件。',
              )}
            </p>
          </>
        )}
      </section>
    </>
  );
}
