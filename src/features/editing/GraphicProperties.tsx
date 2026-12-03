import { uiText } from '../../renderer/i18n/text';
import React, { useEffect, useRef, useState } from 'react';
import { Heading, MessageSquareText, Pencil, Plus, Tag, Trash2, X } from 'lucide-react';
import { Button } from '../../renderer/ui';
import { SecondsField } from './PropertyFields';
import { TimeRangeBar } from './TimeRangeBar';
import { GraphicPositionPreview } from './GraphicPositionPreview';
import { NativeSelect } from '../../components/ui/native-select';
import { installedGraphicFonts } from './graphics-fonts';
import {
  resolvedMotionProps,
  type GraphicMotion,
  type MotionPropField,
  type MotionPropValue,
} from './graphic-motion';
import {
  GRAPHIC_FONTS,
  graphicFontStack,
  type GraphicFont,
  graphicRelativeScale,
  GRAPHIC_COLORS,
  GRAPHIC_TEMPLATES,
  MIN_GRAPHIC_US,
  cardColors,
  defaultPosition,
  type GraphicColor,
  type GraphicContent,
  type GraphicLine,
  type GraphicTemplate,
} from './graphics';

/** 一个图文最多几行；与后台校验一致。 */
const MAX_LINES = 12;
/** 新加的一行比上一行晚 1 秒出现。 */
const LINE_STEP_US = 1_000_000;

const TEXT_TEMPLATES = [
  { value: 'card', icon: MessageSquareText },
  { value: 'corner', icon: Tag },
  { value: 'title', icon: Heading },
] as const;

/** 属性面板编辑的图文：时间轴上的图文带时间；素材栏里的图文素材没有时间。 */
type EditableGraphic = GraphicContent & { id: string; startUs?: number; endUs?: number };

/**
 * 属性面板里的图文编辑。从上到下：
 * 1. 迷你画面：按项目画幅画出这个图文的实际样子，点画面上的落点改位置；
 * 2. 样式：模板分段按钮、字体，文字卡另有底色色块；图片则是大小、不透明度滑块；
 * 3. 文字行：每行的输入框直接用这行的外观显示，左侧小标签是它在图文开始后几秒出现；
 * 4. 显示时间：开始 → 结束，右侧显示时长（只有放在时间轴上的图文才有）。
 * 每次修改交回完整的图文，由工作台重新量字后写入；文字在失去焦点时提交，一次修改占一步撤销。
 */
export function GraphicProperties<T extends EditableGraphic>({
  graphic,
  frame,
  busy,
  onChange,
  onEditCanvas,
  onRenderMotion,
  onRemove,
  removeLabel,
  playheadUs,
}: {
  graphic: T;
  /** 项目画幅，迷你画面按它的比例和版式显示。 */
  frame: { width: number; height: number };
  busy: boolean;
  onChange: (next: T) => void;
  onEditCanvas: () => void;
  /** 动态图文参数变更后调用，由工作台触发主进程重新渲染并写回。 */
  onRenderMotion?: (nextMotion: GraphicMotion) => Promise<void>;
  onRemove: () => void;
  removeLabel: string;
  /** 当前播放头位置；有时开始、结束旁出现“设为播放头位置”按钮。 */
  playheadUs?: number;
}) {
  const timed = graphic.startUs !== undefined && graphic.endUs !== undefined;
  const lengthUs = timed ? graphic.endUs! - graphic.startUs! : Infinity;
  const image = graphic.template === 'image';
  const relativeScale = graphicRelativeScale(graphic, frame);
  const colors = cardColors(graphic);

  // 显示时长不能短于最短时长，也不能比最晚出现的那一行还短。
  function fitsLines(length: number) {
    const latestLineUs = Math.max(0, ...graphic.lines.map((line) => line.atUs));
    return length >= MIN_GRAPHIC_US && length > latestLineUs;
  }

  function patchLine(lineId: string, patch: Partial<GraphicLine>) {
    onChange({
      ...graphic,
      lines: graphic.lines.map((line) => (line.id === lineId ? { ...line, ...patch } : line)),
    });
  }

  function addLine() {
    const lastUs = Math.max(0, ...graphic.lines.map((line) => line.atUs));
    const atUs = lastUs + LINE_STEP_US < lengthUs ? lastUs + LINE_STEP_US : lastUs;
    onChange({
      ...graphic,
      lines: [...graphic.lines, { id: crypto.randomUUID(), text: '新的一行', atUs }],
    });
  }

  function changeTemplate(template: GraphicTemplate) {
    if (template === graphic.template) return;
    // 换模板时位置回到新模板的默认位置，除非原来手动选过别的位置。
    const customPosition =
      graphic.position && graphic.position !== defaultPosition(graphic.template);
    onChange({ ...graphic, template, position: customPosition ? graphic.position : undefined });
  }

  // 文字行输入框的外观跟着模板走：文字卡是彩色圆角条，角标是深色小条，标题是大号描边字。
  const lineLook =
    graphic.template === 'card' ? { background: colors.fill, color: colors.text } : undefined;

  return (
    <div className="graphic-editor">
      {graphic.canvas && (
        <Button small disabled={busy} onClick={onEditCanvas}>
          <Pencil size={15} />
          {uiText('编辑子画布')}
        </Button>
      )}
      <GraphicPositionPreview
        graphic={graphic}
        frame={frame}
        disabled={busy}
        onPosition={(position) => onChange({ ...graphic, position, center: undefined })}
        onMove={(center) => onChange({ ...graphic, center })}
      />

      {image ? (
        <div className="graphic-editor-row graphic-image-controls">
          <SliderField
            label={uiText('大小')}
            ariaLabel={uiText('图片大小')}
            value={relativeScale}
            min={0.05}
            max={graphic.canvas || graphic.motion ? 1 : 0.6}
            disabled={busy}
            format={(value) => `${Math.round(value * 100)}%`}
            onChange={(scale) =>
              onChange(
                graphic.canvas || graphic.motion
                  ? { ...graphic, scale: undefined, canvasScale: scale }
                  : { ...graphic, scale },
              )
            }
          />
          <SliderField
            label={uiText('不透明度')}
            ariaLabel={uiText('图片不透明度')}
            value={graphic.opacity ?? 1}
            min={0.1}
            max={1}
            disabled={busy}
            format={(value) => `${Math.round(value * 100)}%`}
            onChange={(opacity) => onChange({ ...graphic, opacity })}
          />
        </div>
      ) : (
        <div className="graphic-editor-row">
          <div className="graphic-segments" role="radiogroup" aria-label={uiText('图文模板')}>
            {TEXT_TEMPLATES.map(({ value, icon: Icon }) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={graphic.template === value}
                disabled={busy}
                onClick={() => changeTemplate(value)}
              >
                <Icon size={13} aria-hidden="true" />
                {uiText(GRAPHIC_TEMPLATES[value].label)}
              </button>
            ))}
          </div>
        </div>
      )}

      {graphic.motion &&
        graphic.motion.propSchema &&
        graphic.motion.propSchema.length > 0 &&
        onRenderMotion && (
          <MotionPropsSection motion={graphic.motion} busy={busy} onApply={onRenderMotion} />
        )}

      {!image && (
        <GraphicFontField
          font={graphic.font}
          busy={busy}
          onChange={(font) => onChange({ ...graphic, font })}
        />
      )}

      {graphic.template === 'card' && (
        <div className="graphic-background">
          <div className="graphic-background-row">
            <span className="graphic-background-label">{uiText('底色')}</span>
            <div className="graphic-swatches" role="radiogroup" aria-label={uiText('文字卡底色')}>
              {Object.entries(GRAPHIC_COLORS).map(([value, color]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={(graphic.color ?? 'yellow') === value}
                  aria-label={uiText(color.label)}
                  title={uiText(color.label)}
                  disabled={busy}
                  style={{ background: color.background }}
                  onClick={() => onChange({ ...graphic, color: value as GraphicColor })}
                />
              ))}
              <ColorPicker
                className={`graphic-swatch-custom ${graphic.color === 'custom' ? 'picked' : ''}`}
                role="radio"
                checked={graphic.color === 'custom'}
                label={uiText('自定义底色')}
                value={colors.background}
                disabled={busy}
                style={graphic.color === 'custom' ? { background: colors.background } : undefined}
                onPick={(background) => onChange({ ...graphic, color: 'custom', background })}
              />
            </div>
          </div>
          <div className="graphic-background-row">
            <span className="graphic-background-label">{uiText('文字')}</span>
            <ColorPicker
              className="graphic-text-swatch"
              label={uiText('文字颜色')}
              value={colors.text}
              disabled={busy}
              style={{ background: colors.background, color: colors.text }}
              onPick={(textColor) => onChange({ ...graphic, textColor })}
            >
              Aa
            </ColorPicker>
            {graphic.textColor ? (
              <button
                type="button"
                className="graphic-text-auto"
                disabled={busy}
                onClick={() => onChange({ ...graphic, textColor: undefined })}
              >
                {uiText('改回自动')}
              </button>
            ) : (
              <span className="graphic-background-hint">{uiText('按底色自动选黑或白')}</span>
            )}
          </div>
          <SliderField
            label={uiText('背景不透明度')}
            ariaLabel={uiText('背景不透明度')}
            value={colors.opacity}
            min={0}
            max={1}
            disabled={busy}
            format={(value) =>
              value === 0
                ? uiText('无背景')
                : `${Math.round(value * 100)}%${value < 0.5 ? uiText(' · 文字加描边') : ''}`
            }
            onChange={(backgroundOpacity) => onChange({ ...graphic, backgroundOpacity })}
          />
        </div>
      )}

      {!image && (
        <div className="graphic-lines" aria-label={uiText('文字行')}>
          {graphic.lines.map((line, index) => (
            <div className="graphic-line" key={line.id}>
              <SecondsField
                className="graphic-line-cue"
                label=""
                prefix="+"
                suffix={uiText('秒')}
                digits={1}
                ariaLabel={uiText('第 {0} 行出现时刻（秒）', index + 1)}
                valueUs={line.atUs}
                disabled={busy}
                onCommit={(atUs) => {
                  if (atUs >= lengthUs) return false;
                  patchLine(line.id, { atUs });
                }}
              />
              <LineText
                index={index}
                text={line.text}
                template={graphic.template}
                look={{ ...lineLook, fontFamily: graphicFontStack(graphic.font) }}
                busy={busy}
                onCommit={(text) => patchLine(line.id, { text })}
              />
              {graphic.lines.length > 1 && (
                <button
                  type="button"
                  className="graphic-line-remove"
                  disabled={busy}
                  aria-label={uiText('删除第 {0} 行', index + 1)}
                  title={uiText('删除这一行')}
                  onClick={() =>
                    onChange({
                      ...graphic,
                      lines: graphic.lines.filter((item) => item.id !== line.id),
                    })
                  }
                >
                  <X size={13} />
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            className="graphic-line-add"
            disabled={busy || graphic.lines.length >= MAX_LINES}
            onClick={addLine}
          >
            <Plus size={13} aria-hidden="true" />
            {uiText('添加一行')}
          </button>
        </div>
      )}

      {timed && (
        <TimeRangeBar
          startUs={graphic.startUs!}
          endUs={graphic.endUs!}
          playheadUs={playheadUs}
          disabled={busy}
          labelPrefix={uiText('图文')}
          hint={uiText('也可以在时间轴上拖动图文块，或拉伸两端调整时间')}
          canUse={(range) => fitsLines(range.endUs - range.startUs)}
          onChange={(range) => onChange({ ...graphic, ...range })}
        />
      )}

      <button type="button" className="graphic-remove" disabled={busy} onClick={onRemove}>
        <Trash2 size={13} aria-hidden="true" />
        {removeLabel}
      </button>
    </div>
  );
}

/** 滑块设置（图片大小、不透明度）：标签和数值在上，滑块在下。 */
export function SliderField({
  label,
  ariaLabel,
  value,
  min,
  max,
  disabled,
  format,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  format: (value: number) => string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="graphic-slider">
      <span>
        {uiText(label)}
        <strong>{format(value)}</strong>
      </span>
      <input
        aria-label={ariaLabel}
        type="range"
        min={min}
        max={max}
        step={0.01}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

/**
 * 一行图文文字：输入框用这行在画面上的外观显示，高度随内容变化。
 * 输入中只改草稿，失去焦点时提交；清空则恢复原文字。
 */
function LineText({
  index,
  text,
  template,
  look,
  busy,
  onCommit,
}: {
  index: number;
  text: string;
  template: GraphicTemplate;
  look?: { background?: string; color?: string; fontFamily?: string };
  busy: boolean;
  onCommit: (text: string) => void;
}) {
  const [draft, setDraft] = useState(text);
  const field = useRef<HTMLTextAreaElement>(null);
  // 撤销、重做后文字变了，草稿跟着更新。
  useEffect(() => setDraft(text), [text]);
  return (
    <textarea
      ref={field}
      className={`graphic-line-text ${template}`}
      style={look}
      aria-label={uiText('第 {0} 行文字', index + 1)}
      rows={1}
      disabled={busy}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        // 回车提交，Shift+回车换行；Esc 放弃这次输入。
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          field.current?.blur();
        }
        if (event.key === 'Escape') setDraft(text);
      }}
      onBlur={() => {
        const next = draft.trim();
        if (!next) {
          setDraft(text);
          return;
        }
        if (next !== text) onCommit(next);
      }}
    />
  );
}

/**
 * 打开系统取色器的色块按钮。取色器拖动时会连续触发 input 事件，这里只在取色器关闭
 * （change 事件）时提交一次，一次选色只占一步撤销。
 */
export function ColorPicker({
  className,
  role,
  checked,
  label,
  value,
  disabled,
  style,
  onPick,
  children,
}: {
  className: string;
  role?: 'radio';
  checked?: boolean;
  label: string;
  /** 当前颜色 #RRGGBB，取色器打开时从它开始。 */
  value: string;
  disabled: boolean;
  style?: React.CSSProperties;
  onPick: (color: string) => void;
  children?: React.ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(onPick);
  latest.current = onPick;
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const commit = () => latest.current(element.value.toUpperCase());
    element.addEventListener('change', commit);
    return () => element.removeEventListener('change', commit);
  }, []);
  return (
    <>
      <button
        type="button"
        role={role}
        aria-checked={role ? checked : undefined}
        aria-label={uiText(label)}
        title={uiText(label)}
        className={className}
        disabled={disabled}
        style={style}
        onClick={() => {
          if (!input.current) return;
          input.current.value = value.toLowerCase();
          input.current.click();
        }}
      >
        {children}
      </button>
      <input ref={input} type="color" className="graphic-color-input" tabIndex={-1} aria-hidden />
    </>
  );
}

/**
 * 图文字体：只列出本机装了的预设字体；当前选的字体即使本机没装也保留在列表里，不会被悄悄改掉。
 * 选“默认”去掉字体字段，回到 Arial（中文由微软雅黑补齐）。
 */
function GraphicFontField({
  font,
  busy,
  onChange,
}: {
  font?: GraphicFont;
  busy: boolean;
  onChange: (font: GraphicFont | undefined) => void;
}) {
  const installed = installedGraphicFonts();
  const options = GRAPHIC_FONTS.filter(
    (item) => item.family === font || installed.some((other) => other.family === item.family),
  );
  return (
    <label className="edit-property-field graphic-font-field">
      <span>{uiText('字体')}</span>
      <NativeSelect
        aria-label={uiText('图文字体')}
        disabled={busy}
        value={font ?? ''}
        onChange={(event) => onChange((event.target.value || undefined) as GraphicFont | undefined)}
      >
        <option value="">{uiText('默认（Arial / 微软雅黑）')}</option>
        {options.map((item) => (
          <option key={item.family} value={item.family}>
            {/* 下拉项和选中后的显示都用这个字体写出名字，方便挑选。 */}
            <span style={{ fontFamily: graphicFontStack(item.family) }}>{uiText(item.label)}</span>
          </option>
        ))}
      </NativeSelect>
    </label>
  );
}

/**
 * 动态图文的参数表单：按 propSchema 自动渲染文本/颜色/数值/开关/下拉控件，
 * 修改后点击「应用参数」触发离屏重渲染并保存。
 */
function MotionPropsSection({
  motion,
  busy,
  onApply,
}: {
  motion: GraphicMotion;
  busy: boolean;
  onApply: (nextMotion: GraphicMotion) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Record<string, MotionPropValue>>(() =>
    resolvedMotionProps(motion),
  );
  const [rendering, setRendering] = useState(false);

  useEffect(() => {
    setDraft(resolvedMotionProps(motion));
  }, [motion]);

  const fields = motion.propSchema ?? [];
  const resolved = resolvedMotionProps(motion);
  const dirty = fields.some((field) => draft[field.key] !== resolved[field.key]);

  function updateField(key: string, value: MotionPropValue) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function applyProps() {
    if (rendering || !dirty) return;
    setRendering(true);
    try {
      await onApply({ ...motion, props: { ...motion.props, ...draft } });
    } finally {
      setRendering(false);
    }
  }

  function renderField(field: MotionPropField) {
    const value = draft[field.key] ?? field.defaultValue;
    if (field.type === 'text') {
      return (
        <label key={field.key} className="edit-property-field">
          <span>{field.label}</span>
          <input
            type="text"
            disabled={busy || rendering}
            value={String(value)}
            onChange={(event) => updateField(field.key, event.target.value)}
          />
        </label>
      );
    }
    if (field.type === 'color') {
      return (
        <div key={field.key} className="graphic-background-row">
          <span className="graphic-background-label">{field.label}</span>
          <ColorPicker
            className="graphic-swatch-custom picked"
            label={field.label}
            value={String(value)}
            disabled={busy || rendering}
            style={{ background: String(value) }}
            onPick={(color) => updateField(field.key, color)}
          />
        </div>
      );
    }
    if (field.type === 'number') {
      return (
        <label key={field.key} className="edit-property-field">
          <span>{field.label}</span>
          <input
            type="number"
            min={field.min}
            max={field.max}
            step={field.step ?? 1}
            disabled={busy || rendering}
            value={Number(value)}
            onChange={(event) => {
              const numeric = Number(event.target.value);
              if (Number.isFinite(numeric)) updateField(field.key, numeric);
            }}
          />
        </label>
      );
    }
    if (field.type === 'boolean') {
      return (
        <label key={field.key} className="graphic-background-row">
          <input
            type="checkbox"
            disabled={busy || rendering}
            checked={Boolean(value)}
            onChange={(event) => updateField(field.key, event.target.checked)}
          />
          <span>{field.label}</span>
        </label>
      );
    }
    return (
      <label key={field.key} className="edit-property-field">
        <span>{field.label}</span>
        <NativeSelect
          aria-label={field.label}
          disabled={busy || rendering}
          value={String(value)}
          onChange={(event) => updateField(field.key, event.target.value)}
        >
          {field.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </NativeSelect>
      </label>
    );
  }

  return (
    <div className="graphic-background">
      {fields.map(renderField)}
      <Button
        small
        primary
        disabled={busy || rendering || !dirty}
        onClick={() => void applyProps()}
      >
        {rendering ? uiText('渲染中…') : uiText('应用参数')}
      </Button>
    </div>
  );
}
