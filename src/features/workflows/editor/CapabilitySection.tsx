/** 生成能力与成品输出：生成方式、提示词写法、时长和尺寸约束，以及取结果的输出节点。 */
import { uiText } from '../../../renderer/i18n/text';
import React, { useState } from 'react';
import { Input } from '../../../components/ui/input';
import { NativeSelect } from '../../../components/ui/native-select';
import { adapterName, adapterOptions, workflowAdapterId } from '../../prompts/adapter-templates';
import { Field } from '../../../renderer/ui';
import type { ApiWorkflow, AudioWorkflowRole, Mode, Workflow } from '../../../shared/domain';
import { GENERATION_MODES } from '../../../shared/generation-modes';
import { resolveAudioCapabilities } from '../audio-capabilities';
import { detectOutputNodes, nodeDisplayName } from '../template-nodes';

type CapabilityDraft = Pick<
  Workflow,
  | 'outputType'
  | 'audioCapabilities'
  | 'mappings'
  | 'modes'
  | 'maxSeconds'
  | 'maxReferences'
  | 'widthMultiple'
  | 'heightMultiple'
  | 'template'
  | 'promptAdapterId'
>;

export function CapabilitySection({
  draft,
  durationOptionsText,
  onChange,
  onDurationOptionsChange,
}: {
  draft: CapabilityDraft;
  durationOptionsText: string;
  onChange: (change: Partial<Workflow>) => void;
  onDurationOptionsChange: (text: string) => void;
}) {
  const isVideo = draft.outputType === 'video';
  if (draft.outputType === 'audio') {
    const resolved = resolveAudioCapabilities(draft);
    const updateAudio = (patch: Partial<NonNullable<Workflow['audioCapabilities']>>) => {
      onChange({
        audioCapabilities: {
          ...draft.audioCapabilities,
          ...patch,
        },
      });
    };
    return (
      <section className="workflow-editor-section" aria-label={uiText('音频生成能力')}>
        <div className="workflow-editor-section-heading">
          <h3>{uiText('音频生成能力')}</h3>
        </div>
        <div className="form-grid three">
          <Field
            label={uiText('音频用途')}
            hint={uiText('用于区分语音合成与音乐制作下拉列表；留空时两边都可选。')}
          >
            <NativeSelect
              aria-label={uiText('音频用途')}
              value={resolved.role ?? ''}
              onChange={(event) =>
                updateAudio({
                  role: (event.target.value || undefined) as AudioWorkflowRole | undefined,
                })
              }
            >
              <option value="">{uiText('未指定（语音与音乐均可用）')}</option>
              <option value="music">{uiText('音乐制作（BGM / 歌曲）')}</option>
              <option value="speech">{uiText('语音合成（TTS）')}</option>
            </NativeSelect>
          </Field>
          {resolved.role !== 'speech' && resolved.supportsDuration && (
            <Field label={uiText('最长生成时长（秒）')}>
              <Input
                type="number"
                min={5}
                max={300}
                value={draft.maxSeconds}
                onChange={(event) => onChange({ maxSeconds: Number(event.target.value) })}
              />
            </Field>
          )}
          {resolved.role !== 'speech' &&
            resolved.supportsInstrumental &&
            resolved.supportsLyrics && (
              <Field
                label={uiText('纯音乐歌词占位值')}
                hint={uiText(
                  '纯音乐模式传给 lyrics 的文本，ACE-Step 建议填 [instrumental]，可留空。',
                )}
              >
                <Input
                  value={draft.audioCapabilities?.instrumentalLyrics ?? resolved.instrumentalLyrics}
                  onChange={(event) => updateAudio({ instrumentalLyrics: event.target.value })}
                  placeholder="[instrumental]"
                />
              </Field>
            )}
        </div>
        {resolved.role !== 'speech' && (
          <div className="mode-checkboxes" role="group" aria-label={uiText('音乐制作能力选项')}>
            <label className="check-row">
              <input
                type="checkbox"
                checked={resolved.supportsInstrumental}
                onChange={(event) => updateAudio({ supportsInstrumental: event.target.checked })}
              />
              {uiText('支持纯音乐（BGM）')}
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={resolved.supportsLyrics}
                onChange={(event) => updateAudio({ supportsLyrics: event.target.checked })}
              />
              {uiText('支持歌词 / 人声歌曲')}
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={resolved.supportsDuration}
                onChange={(event) => updateAudio({ supportsDuration: event.target.checked })}
              />
              {uiText('支持指定时长')}
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={resolved.supportsNegativePrompt}
                onChange={(event) => updateAudio({ supportsNegativePrompt: event.target.checked })}
              />
              {uiText('支持负面提示词')}
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={resolved.supportsSeed}
                onChange={(event) => updateAudio({ supportsSeed: event.target.checked })}
              />
              {uiText('支持随机种子')}
            </label>
          </div>
        )}
      </section>
    );
  }

  function toggleMode(mode: Mode, checked: boolean) {
    onChange({
      modes: checked ? [...draft.modes, mode] : draft.modes.filter((current) => current !== mode),
    });
  }

  return (
    <section className="workflow-editor-section" aria-label={uiText('生成能力')}>
      <div className="workflow-editor-section-heading">
        <h3>{uiText('生成能力')}</h3>
      </div>
      {isVideo && (
        <div className="mode-checkboxes" role="group" aria-label={uiText('支持的生成方式')}>
          {GENERATION_MODES.map(([mode, label]) => (
            <label className="check-row" key={mode} title={uiText(label)}>
              <input
                type="checkbox"
                aria-label={mode}
                checked={draft.modes.includes(mode)}
                onChange={(event) => toggleMode(mode, event.target.checked)}
              />
              {mode}
              <span className="muted">{uiText(label)}</span>
            </label>
          ))}
        </div>
      )}
      <div className="form-grid three">
        {isVideo && (
          <Field
            label={uiText('提示词写法')}
            hint={uiText('编写段落最终提示词时使用的模型写法；自动时按节点类型识别。')}
          >
            <NativeSelect
              aria-label={uiText('提示词写法')}
              value={draft.promptAdapterId ?? ''}
              onChange={(event) => onChange({ promptAdapterId: event.target.value || undefined })}
            >
              <option value="">
                {uiText(
                  '自动（{0}）',
                  adapterName(workflowAdapterId({ template: draft.template })),
                )}
              </option>
              {adapterOptions().map((adapter) => (
                <option key={adapter.id} value={adapter.id}>
                  {adapter.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
        )}
        {isVideo && (
          <Field label={uiText('最长生成时长（秒）')}>
            <Input
              type="number"
              min={1}
              value={draft.maxSeconds}
              onChange={(event) => onChange({ maxSeconds: Number(event.target.value) })}
            />
          </Field>
        )}
        {isVideo && (
          <Field
            label={uiText('支持的固定时长（可选）')}
            hint={uiText('例如 5, 10；留空表示使用时长范围。')}
          >
            <Input
              value={durationOptionsText}
              onChange={(event) => onDurationOptionsChange(event.target.value)}
            />
          </Field>
        )}
        <Field label={uiText('最多参考图')}>
          <Input
            type="number"
            min={0}
            value={draft.maxReferences}
            onChange={(event) => onChange({ maxReferences: Number(event.target.value) })}
          />
        </Field>
        <Field label={uiText('宽度倍数')}>
          <Input
            type="number"
            min={1}
            value={draft.widthMultiple ?? 1}
            onChange={(event) => onChange({ widthMultiple: Number(event.target.value) })}
          />
        </Field>
        <Field label={uiText('高度倍数')}>
          <Input
            type="number"
            min={1}
            value={draft.heightMultiple ?? 1}
            onChange={(event) => onChange({ heightMultiple: Number(event.target.value) })}
          />
        </Field>
      </div>
    </section>
  );
}

export function OutputNodeSection({
  template,
  outputNodes,
  onChange,
}: {
  template: ApiWorkflow;
  outputNodes: string[];
  onChange: (outputNodes: string[]) => void;
}) {
  const [showAllNodes, setShowAllNodes] = useState(false);
  // 默认只列保存类节点和已勾选节点，其余节点按需展开，避免几十个节点淹没真正的输出。
  const likelyOutputs = new Set([...detectOutputNodes(template), ...outputNodes]);
  const nodeIds = Object.keys(template).filter(
    (nodeId) => showAllNodes || likelyOutputs.has(nodeId),
  );
  const hiddenCount = Object.keys(template).length - nodeIds.length;

  function toggleNode(nodeId: string, checked: boolean) {
    onChange(checked ? [...outputNodes, nodeId] : outputNodes.filter((id) => id !== nodeId));
  }

  return (
    <section className="workflow-editor-section" aria-label={uiText('成品输出节点')}>
      <div className="workflow-editor-section-heading">
        <h3>{uiText('成品输出节点')}</h3>
        <label className="check-row">
          <input
            type="checkbox"
            checked={showAllNodes}
            onChange={(event) => setShowAllNodes(event.target.checked)}
          />
          {uiText('显示全部节点')}
        </label>
      </div>
      <p className="muted workflow-editor-hint">
        {uiText(
          '从这些节点取回生成结果；导入时自动勾选保存类节点，未勾选时保存会按保存类节点识别。',
        )}
      </p>
      <div className="output-nodes">
        {nodeIds.map((nodeId) => (
          <label className="check-row" key={nodeId}>
            <input
              type="checkbox"
              checked={outputNodes.includes(nodeId)}
              onChange={(event) => toggleNode(nodeId, event.target.checked)}
            />
            {nodeDisplayName(template, nodeId)}
          </label>
        ))}
        {!showAllNodes && hiddenCount > 0 && (
          <span className="muted">{uiText('另有 {0} 个节点未列出', hiddenCount)}</span>
        )}
      </div>
    </section>
  );
}
