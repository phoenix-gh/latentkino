/**
 * 右侧属性面板（精简布局）：标题行显示元素名与归属；文字、外观、位置三组紧凑排列，
 * 颜色用小色块，对齐用图标按钮。多选时只给组合与归属操作；没选中时显示底图和提示。
 * 数值即改即存，连续输入合并为一步撤销。
 */
import { uiText } from '../../renderer/i18n/text';
import type { ReactNode } from 'react';
import { AlignCenter, AlignLeft, AlignRight, Upload } from 'lucide-react';
import { Button, MediaImage } from '../../renderer/ui';
import {
  headlineWords,
  type CoverElement,
  type CoverElementPatch,
  type CoverHeadline,
  type CoverTextElement,
} from '../../shared/cover';

export interface SelectedItem {
  element: CoverElement;
  scope: 'series' | 'episode';
  overridden: boolean;
}

type Align = CoverTextElement['style']['align'];

const ALIGNS: { value: Align; label: string; icon: ReactNode }[] = [
  { value: 'left', label: '左对齐', icon: <AlignLeft size={14} /> },
  { value: 'center', label: '居中', icon: <AlignCenter size={14} /> },
  { value: 'right', label: '右对齐', icon: <AlignRight size={14} /> },
];

const DEFAULT_BACKGROUND = { fill: '#A855F7', radius: 24, padding: 24 };

function round(value: number, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** 小号数字输入：空串或非数字不提交，避免输入过程中把值改成 0。 */
function NumberInput(props: {
  label: string;
  value: number;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="cover-prop">
      <span>{uiText(props.label)}</span>
      <input
        type="number"
        aria-label={uiText(props.label)}
        step={props.step ?? 1}
        min={props.min}
        max={props.max}
        value={props.value}
        onChange={(event) => {
          const value = Number(event.target.value);
          if (event.target.value.trim() && Number.isFinite(value)) props.onChange(value);
        }}
      />
      {props.suffix && <em>{props.suffix}</em>}
    </label>
  );
}

function Swatch(props: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="cover-swatch" title={uiText(props.label)}>
      <input
        type="color"
        aria-label={uiText(props.label)}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <span>{uiText(props.label)}</span>
    </label>
  );
}

function Toggle(props: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="cover-toggle">
      <input
        type="checkbox"
        aria-label={uiText(props.label)}
        checked={props.checked}
        onChange={(event) => props.onChange(event.target.checked)}
      />
      {uiText(props.label)}
    </label>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="cover-prop-group">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/** 本集标题：内容、点词换强调色、AI 备选。 */
function HeadlineContent(props: {
  headline: CoverHeadline;
  headlines: CoverHeadline[];
  onChangeText: (text: string) => void;
  onToggleEmphasis: (index: number) => void;
  onChoose: (headline: CoverHeadline) => void;
}) {
  const words = headlineWords(props.headline.text);
  return (
    <>
      <input
        className="cover-prop-text"
        aria-label={uiText('内容')}
        value={props.headline.text}
        onChange={(event) => props.onChangeText(event.target.value.toUpperCase())}
      />
      {words.length > 0 && (
        <div className="cover-chips" aria-label={uiText('点词切换强调色')}>
          {words.map((word, index) => (
            <button
              type="button"
              key={`${index}-${word}`}
              aria-pressed={props.headline.emphasis.includes(index)}
              onClick={() => props.onToggleEmphasis(index)}
            >
              {word}
            </button>
          ))}
        </div>
      )}
      {props.headlines.length > 0 && (
        <div className="cover-headline-options" aria-label={uiText('标题备选')}>
          {props.headlines.map((option, index) => (
            <button
              type="button"
              key={`${index}-${option.text}`}
              className={option.text === props.headline.text ? 'selected' : ''}
              onClick={() => props.onChoose(option)}
            >
              {option.text}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function PropertiesPanel(props: {
  items: SelectedItem[];
  headline: CoverHeadline;
  headlines: CoverHeadline[];
  fonts: { family: string; label: string }[];
  /** 封面里已用到的导入字体，可直接选。 */
  importedFonts: { font: string; fontFileId: string }[];
  backgroundFileId?: string;
  /** 多次生成的画面，没选中元素时在这里挑底图。 */
  backgrounds: { id: string; fileId: string }[];
  backgroundId?: string;
  onPickBackground: (versionId: string) => void;
  busy: boolean;
  onPatch: (ids: string[], patch: CoverElementPatch) => void;
  onHeadlineText: (text: string) => void;
  onToggleEmphasis: (index: number) => void;
  onChooseHeadline: (headline: CoverHeadline) => void;
  onSetSeriesDefault: (ids: string[]) => void;
  onReset: (ids: string[]) => void;
  onMoveToSeries: (ids: string[]) => void;
  onCopyToEpisode: (ids: string[]) => void;
  onReplaceImage: (id: string) => void;
  onImportFont: (id: string) => void;
  /** 选中的正好是一个组合。 */
  grouped: boolean;
  onGroup: () => void;
  onUngroup: () => void;
}) {
  const { items } = props;
  const ids = items.map((item) => item.element.id);
  const anySeries = items.some((item) => item.scope === 'series');
  const anyOverridden = items.some((item) => item.overridden);

  const scopeActions = anySeries && (
    <div className="cover-properties-actions">
      <Button
        small
        disabled={props.busy}
        title={uiText('其他集也按这个样子显示')}
        onClick={() => props.onSetSeriesDefault(ids)}
      >
        {uiText('设为系列默认')}
      </Button>
      <Button
        small
        disabled={!anyOverridden}
        title={uiText('去掉本集的调整，回到系列默认')}
        onClick={() => props.onReset(ids)}
      >
        {uiText('复位')}
      </Button>
    </div>
  );

  if (!items.length)
    return (
      <aside className="cover-properties" aria-label={uiText('属性')}>
        <h2>{uiText('底图')}</h2>
        {props.backgrounds.length ? (
          <div className="cover-backgrounds" role="group" aria-label={uiText('生成的画面')}>
            {props.backgrounds.map((version, index) => (
              <button
                type="button"
                key={version.id}
                aria-label={uiText('使用画面 {0}', index + 1)}
                aria-pressed={version.id === props.backgroundId}
                disabled={props.busy}
                onClick={() => props.onPickBackground(version.id)}
              >
                <MediaImage fileId={version.fileId} alt={uiText('画面 {0}', index + 1)} />
              </button>
            ))}
          </div>
        ) : (
          <p className="cover-muted">{uiText('还没有底图：在左侧“画面”里生成。')}</p>
        )}
        <p className="cover-muted">
          {uiText(
            '点画布上的文字或图片选中后在这里调整；Shift 点击多选，拖空白处框选。层级在左侧“元素”列表里拖动调整，Delete 删除，Ctrl+D 复制。',
          )}
        </p>
      </aside>
    );

  if (items.length > 1)
    return (
      <aside className="cover-properties" aria-label={uiText('属性')}>
        <h2>{uiText('已选中 {0} 个元素', items.length)}</h2>
        <p className="cover-muted">
          {uiText('一起拖动、等比缩放和旋转；Delete 删除，Ctrl+D 复制。')}
        </p>
        <div className="cover-properties-actions">
          {props.grouped ? (
            <Button small title="Ctrl+Shift+G" onClick={props.onUngroup}>
              {uiText('取消组合')}
            </Button>
          ) : (
            <Button small title="Ctrl+G" onClick={props.onGroup}>
              {uiText('组合')}
            </Button>
          )}
        </div>
        {scopeActions}
      </aside>
    );

  const { element, scope, overridden } = items[0];
  const patch = (value: CoverElementPatch) => props.onPatch(ids, value);
  const isHeadline = element.kind === 'text' && element.role === 'headline';
  const scopeLabel =
    scope === 'series'
      ? overridden
        ? uiText('系列 · 本集已调整')
        : uiText('系列')
      : uiText('本集');

  return (
    <aside className="cover-properties" aria-label={uiText('属性')}>
      <header className="cover-properties-header">
        <h2>{element.name}</h2>
        <span className={`cover-scope ${scope}`}>{scopeLabel}</span>
      </header>

      {element.kind === 'text' && (
        <>
          <Group title={uiText('内容')}>
            {isHeadline ? (
              <HeadlineContent
                headline={props.headline}
                headlines={props.headlines}
                onChangeText={props.onHeadlineText}
                onToggleEmphasis={props.onToggleEmphasis}
                onChoose={props.onChooseHeadline}
              />
            ) : (
              <textarea
                className="cover-prop-text"
                aria-label={uiText('内容')}
                rows={2}
                value={element.text}
                onChange={(event) => patch({ text: event.target.value })}
              />
            )}
          </Group>

          <Group title={uiText('文字')}>
            <div className="cover-prop-row">
              <select
                className="cover-select"
                aria-label={uiText('字体')}
                value={element.style.font}
                onChange={(event) => {
                  const imported = props.importedFonts.find(
                    (font) => font.font === event.target.value,
                  );
                  patch({
                    style: {
                      ...element.style,
                      font: event.target.value,
                      fontFileId: imported?.fontFileId,
                    },
                  });
                }}
              >
                {props.fonts.map((font) => (
                  <option key={font.family} value={font.family}>
                    {uiText(font.label)}
                  </option>
                ))}
                {props.importedFonts.map((font) => (
                  <option key={font.font} value={font.font}>
                    {font.font}
                    {uiText('（导入）')}
                  </option>
                ))}
                {!props.fonts.some((font) => font.family === element.style.font) &&
                  !props.importedFonts.some((font) => font.font === element.style.font) && (
                    <option value={element.style.font}>{element.style.font}</option>
                  )}
              </select>
              <button
                type="button"
                className="cover-icon-button bordered"
                aria-label={uiText('导入字体')}
                title={uiText('导入 TTF / OTF 字体文件')}
                disabled={props.busy}
                onClick={() => props.onImportFont(element.id)}
              >
                <Upload size={14} />
              </button>
            </div>
            <div className="cover-prop-row">
              <NumberInput
                label={uiText('字号')}
                min={8}
                max={400}
                value={round(element.style.fontSize, 0)}
                onChange={(value) =>
                  patch({
                    style: { ...element.style, fontSize: Math.min(400, Math.max(8, value)) },
                  })
                }
              />
              <div className="cover-segmented" role="group" aria-label={uiText('对齐')}>
                {ALIGNS.map((align) => (
                  <button
                    type="button"
                    key={align.value}
                    aria-label={uiText(align.label)}
                    aria-pressed={element.style.align === align.value}
                    onClick={() => patch({ style: { ...element.style, align: align.value } })}
                  >
                    {align.icon}
                  </button>
                ))}
              </div>
            </div>
            <NumberInput
              label={uiText('最大宽度')}
              min={0}
              max={200}
              suffix="%"
              value={round((element.maxWidth ?? 0) * 100)}
              onChange={(value) => patch({ maxWidth: value > 0 ? value / 100 : undefined })}
            />
          </Group>

          <Group title={uiText('外观')}>
            <div className="cover-prop-row">
              <Swatch
                label={uiText('颜色')}
                value={element.style.fill}
                onChange={(fill) => patch({ style: { ...element.style, fill } })}
              />
              {isHeadline && (
                <Swatch
                  label={uiText('强调色')}
                  value={element.emphasisFill ?? element.style.fill}
                  onChange={(emphasisFill) => patch({ emphasisFill })}
                />
              )}
              <Swatch
                label={uiText('描边颜色')}
                value={element.style.stroke}
                onChange={(stroke) => patch({ style: { ...element.style, stroke } })}
              />
              <NumberInput
                label={uiText('描边粗细')}
                step={0.01}
                min={0}
                max={0.3}
                value={round(element.style.strokeWidth, 2)}
                onChange={(strokeWidth) =>
                  patch({
                    style: {
                      ...element.style,
                      strokeWidth: Math.min(0.3, Math.max(0, strokeWidth)),
                    },
                  })
                }
              />
            </div>
            <div className="cover-prop-row">
              <Toggle
                label={uiText('阴影')}
                checked={element.style.shadow}
                onChange={(shadow) => patch({ style: { ...element.style, shadow } })}
              />
              <Toggle
                label={uiText('底块')}
                checked={!!element.background}
                onChange={(checked) =>
                  patch({ background: checked ? DEFAULT_BACKGROUND : undefined })
                }
              />
              {element.background && (
                <Swatch
                  label={uiText('底块颜色')}
                  value={element.background.fill}
                  onChange={(fill) => patch({ background: { ...element.background!, fill } })}
                />
              )}
            </div>
          </Group>
        </>
      )}

      {element.kind === 'image' && (
        <Group title={uiText('图片')}>
          <div className="cover-prop-row">
            <NumberInput
              label={uiText('宽度')}
              min={1}
              max={500}
              suffix="%"
              value={round(element.width * 100)}
              onChange={(value) => patch({ width: Math.max(0.01, value / 100) })}
            />
            <NumberInput
              label={uiText('透明度')}
              min={0}
              max={100}
              suffix="%"
              value={round(element.opacity * 100, 0)}
              onChange={(value) => patch({ opacity: Math.min(1, Math.max(0, value / 100)) })}
            />
          </div>
          <Button small disabled={props.busy} onClick={() => props.onReplaceImage(element.id)}>
            {uiText('替换图片')}
          </Button>
        </Group>
      )}

      <Group title={uiText('位置')}>
        <div className="cover-prop-grid">
          <NumberInput
            label="X"
            suffix="%"
            value={round(element.x * 100)}
            onChange={(value) => patch({ x: value / 100 })}
          />
          <NumberInput
            label="Y"
            suffix="%"
            value={round(element.y * 100)}
            onChange={(value) => patch({ y: value / 100 })}
          />
          <NumberInput
            label={uiText('旋转')}
            suffix="°"
            value={round(element.rotation)}
            onChange={(rotation) => patch({ rotation })}
          />
          <NumberInput
            label={uiText('斜切 X')}
            suffix="°"
            min={-60}
            max={60}
            value={round(element.skewX)}
            onChange={(skewX) => patch({ skewX: Math.min(60, Math.max(-60, skewX)) })}
          />
          <NumberInput
            label={uiText('斜切 Y')}
            suffix="°"
            min={-60}
            max={60}
            value={round(element.skewY)}
            onChange={(skewY) => patch({ skewY: Math.min(60, Math.max(-60, skewY)) })}
          />
        </div>
      </Group>

      {scopeActions}
      {scope === 'episode' && !isHeadline && (
        <div className="cover-properties-actions">
          <Button small disabled={props.busy} onClick={() => props.onMoveToSeries(ids)}>
            {uiText('移到系列')}
          </Button>
        </div>
      )}
      {scope === 'series' && (
        <div className="cover-properties-actions">
          <Button small disabled={props.busy} onClick={() => props.onCopyToEpisode(ids)}>
            {uiText('复制到本集')}
          </Button>
        </div>
      )}
    </aside>
  );
}
