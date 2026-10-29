import { useEffect, useId, useState } from 'react';
import { Info } from 'lucide-react';
import type {
  Mode,
  Settings,
  VideoGenerationSettings,
  VideoGenerationTarget,
} from '../../shared/domain';
import { NoticeToast } from '../../renderer/NoticeToast';
import { Button, unwrap, type ViewProps } from '../../renderer/ui';
import { GENERATION_MODES } from '../../shared/generation-modes';
import { resolveVideoTarget } from '../../shared/video-generation';
import { VideoGenerationPicker } from './VideoGenerationPicker';
export function GenerationDefaults({
  settings,
  onDirtyChange,
  ...view
}: ViewProps & { settings: Settings; onDirtyChange: (dirty: boolean) => void }) {
  const [draft, setDraft] = useState<VideoGenerationSettings>(settings.generationDefaults ?? {});
  const [notice, setNotice] = useState('');
  const controlId = useId();

  const draftSignature = JSON.stringify(draft);
  const savedSignature = JSON.stringify(settings.generationDefaults ?? {});
  const dirty = draftSignature !== savedSignature;
  const defaultTarget =
    draft.videoGeneration ??
    (draft.videoWorkflowId
      ? { source: 'workflow' as const, workflowId: draft.videoWorkflowId }
      : undefined);
  const defaultSelection = resolveVideoTarget(settings, defaultTarget);
  const uncoveredModes = GENERATION_MODES.filter(
    ([mode]) =>
      !draft.videoGenerationByMode?.[mode] &&
      !draft.videoWorkflowIdsByMode?.[mode] &&
      !defaultSelection?.modes.includes(mode),
  );

  useEffect(() => {
    onDirtyChange(draftSignature !== savedSignature);
  }, [draftSignature, savedSignature, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => setDraft(settings.generationDefaults ?? {}), [savedSignature]);

  function saveDefaults() {
    return view.run(async () => {
      setNotice('');
      await unwrap(window.studio.settings.setGenerationDefaults(draft));
      await view.refresh();
      setNotice('全局默认已保存。');
    });
  }

  function changeDefault(target: VideoGenerationTarget | undefined) {
    setDraft({
      ...draft,
      videoGeneration: target,
      videoWorkflowId: target?.source === 'workflow' ? target.workflowId : undefined,
    });
  }

  function changeModeTarget(mode: Mode, target: VideoGenerationTarget | undefined) {
    const targets = { ...draft.videoGenerationByMode };
    const workflowIds = { ...draft.videoWorkflowIdsByMode };
    if (target) targets[mode] = target;
    else delete targets[mode];
    if (target?.source === 'workflow') workflowIds[mode] = target.workflowId;
    else delete workflowIds[mode];
    setDraft({
      ...draft,
      videoGenerationByMode: Object.keys(targets).length ? targets : undefined,
      videoWorkflowIdsByMode: Object.keys(workflowIds).length ? workflowIds : undefined,
    });
  }

  return (
    <section aria-label="全局视频默认设置" className="video-defaults">
      <NoticeToast message={notice} />
      <div className="video-defaults-row video-defaults-primary">
        <label htmlFor={`${controlId}-default`}>默认方案</label>
        <VideoGenerationPicker
          id={`${controlId}-default`}
          value={defaultTarget}
          onChange={changeDefault}
          settings={settings}
          disabled={view.busy}
          inheritLabel="暂不设置默认"
          ariaLabel="默认视频生成方案"
        />
      </div>
      <h3 className="video-defaults-heading">
        按生成方式指定
        <span
          title="项目集或当前视频已单独指定时，优先使用它们的设置。"
          aria-label="项目集和当前视频的单独设置优先"
        >
          <Info aria-hidden="true" size={14} />
        </span>
      </h3>
      <div className="video-defaults-modes">
        {GENERATION_MODES.map(([mode, label]) => {
          const workflowId = draft.videoWorkflowIdsByMode?.[mode] ?? '';
          const target =
            draft.videoGenerationByMode?.[mode] ??
            (workflowId ? { source: 'workflow' as const, workflowId } : undefined);
          const inheritLabel =
            defaultTarget && !defaultSelection?.modes.includes(mode) ? '需单独指定' : '跟随默认';
          return (
            <div key={mode} className="video-defaults-row video-defaults-mode-row">
              <label htmlFor={`${controlId}-${mode}`}>{label}</label>
              <VideoGenerationPicker
                id={`${controlId}-${mode}`}
                value={target}
                onChange={(target) => changeModeTarget(mode, target)}
                mode={mode}
                settings={settings}
                disabled={view.busy}
                inheritLabel={inheritLabel}
                ariaLabel={`${label}生成方案`}
              />
            </div>
          );
        })}
      </div>
      <p className="video-defaults-note">
        {defaultTarget && uncoveredModes.length
          ? `${uncoveredModes.length} 种生成方式不受默认方案支持，使用前需单独指定。`
          : '未单独指定的方式使用默认方案。'}
      </p>
      <footer className="video-defaults-footer">
        <span className="muted" aria-live="polite">
          {dirty ? '有未保存的修改' : '设置已保存'}
        </span>
        <Button primary disabled={view.busy || !dirty} onClick={saveDefaults}>
          保存设置
        </Button>
      </footer>
    </section>
  );
}
