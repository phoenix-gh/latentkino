import { useEffect, useRef, useState } from 'react';
import type Konva from 'konva';
import {
  AlignHorizontalJustifyStart,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  ArrowDown,
  ArrowUp,
  ImagePlus,
  Library,
  Magnet,
  Minus,
  Trash2,
  Type,
} from 'lucide-react';
import { NoticeToast } from '../../renderer/NoticeToast';
import { Button, Modal, unwrap } from '../../renderer/ui';
import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import { uiText } from '../../renderer/i18n/text';
import { NativeSelect } from '../../components/ui/native-select';
import type { Workspace } from '../../shared/domain';
import { AssetImagePicker } from '../cover/AssetImagePicker';
import { loadCoverImage, useCoverImages } from '../cover/cover-images';
import type { GraphicImage } from './graphics';
import { installedGraphicFonts } from './graphics-fonts';
import {
  graphicCanvasSchema,
  MAX_CANVAS_LAYERS,
  MAX_CANVAS_SIDE,
  MAX_LAYER_SIZE,
  type CanvasLayer,
  type GraphicCanvas,
} from './graphic-canvas';
import { GraphicCanvasStage } from './GraphicCanvasStage';
import './graphic-canvas.css';

const LAYER_ALIGNMENTS = [
  { label: '左对齐', icon: AlignHorizontalJustifyStart, axis: 'x', fraction: 0 },
  { label: '水平居中', icon: AlignHorizontalJustifyCenter, axis: 'x', fraction: 0.5 },
  { label: '右对齐', icon: AlignHorizontalJustifyEnd, axis: 'x', fraction: 1 },
  { label: '顶部对齐', icon: AlignVerticalJustifyStart, axis: 'y', fraction: 0 },
  { label: '垂直居中', icon: AlignVerticalJustifyCenter, axis: 'y', fraction: 0.5 },
  { label: '底部对齐', icon: AlignVerticalJustifyEnd, axis: 'y', fraction: 1 },
] as const;

function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  change,
  onDraftChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  change: (value: number) => void;
  onDraftChange: (pending: boolean) => void;
}) {
  const [input, setInput] = useState(String(value));
  useEffect(() => setInput(String(value)), [value]);
  function commit() {
    const numeric = Number(input);
    const next =
      input.trim() && Number.isFinite(numeric)
        ? Math.min(max, Math.max(min, Number((Math.round(numeric / step) * step).toFixed(2))))
        : value;
    setInput(String(next));
    // 关闭窗口可能导致失焦；在新画布状态提交之前，退出检查也必须能读到这次修改。
    onDraftChange(next !== value);
    if (next !== value) change(next);
  }
  return (
    <label>
      {uiText(label)}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={input}
        onChange={(event) => {
          setInput(event.target.value);
          onDraftChange(event.target.value !== String(value));
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
    </label>
  );
}

function layerName(item: CanvasLayer) {
  if (item.kind === 'text') return item.text.trim() || uiText('文字');
  return item.kind === 'image' ? item.name : uiText('分隔线');
}

export function GraphicCanvasEditor({
  workspace,
  initial,
  sessionId,
  onApply,
  onClose,
}: {
  workspace: Workspace;
  initial?: GraphicCanvas;
  sessionId: string;
  onApply: (canvas: GraphicCanvas, image: GraphicImage) => void;
  onClose: () => void;
}) {
  const [original] = useState<GraphicCanvas>(
    () => initial ?? { name: uiText('自定义图文'), width: 1080, height: 280, layers: [] },
  );
  const [canvas, setCanvas] = useState(original);
  const [selectedId, setSelectedId] = useState(original.layers.at(-1)?.id ?? '');
  const [picking, setPicking] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const pendingNumber = useRef(false);
  const [snapping, setSnapping] = useState(true);
  const locked = useRef(false);
  const temporaryImages = useRef(new Set<string>());
  const open = useRef(true);
  const content = useRef<Konva.Layer>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const selected = canvas.layers.find((item) => item.id === selectedId);
  const fonts = installedGraphicFonts();
  const index = canvas.layers.findIndex((item) => item.id === selectedId);
  const imageIds = canvas.layers.flatMap((item) => (item.kind === 'image' ? [item.fileId] : []));
  const { images, failed } = useCoverImages(imageIds);
  const dirty = canvas !== original;
  const canAdd = canvas.layers.length < MAX_CANVAS_LAYERS && !pending;
  const ready =
    canvas.name.trim() &&
    canvas.layers.some((item) => item.kind !== 'text' || item.text.trim()) &&
    imageIds.every((id) => images.has(id));
  useEffect(
    () => registerUnsavedChanges(() => dirty || pendingNumber.current || locked.current),
    [dirty],
  );
  useEffect(() => {
    if (failed.size) setNotice(uiText('图片加载失败。'));
  }, [failed]);

  async function close() {
    if (locked.current) return;
    if ((!dirty && !pendingNumber.current) || (await confirmAction(uiText('放弃本次子画布修改？'))))
      onClose();
  }
  function trackNumericInput(pending: boolean) {
    pendingNumber.current = pending;
  }
  function discardImports(fileIds: string[]) {
    if (!fileIds.length) return;
    void unwrap(
      window.studio.editing.updateGraphicDraft({
        videoId: workspace.video.id,
        sessionId,
        action: 'discard',
        fileIds,
      }),
    ).catch((error) => setNotice(error.message));
  }
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      queueMicrotask(() => {
        if (open.current) return;
        discardImports([...temporaryImages.current]);
        temporaryImages.current.clear();
      });
    };
  }, [workspace.video.id, sessionId]);
  function updateLayer(next: CanvasLayer) {
    setCanvas((current) => ({
      ...current,
      layers: current.layers.map((item) => (item.id === next.id ? next : item)),
    }));
  }
  function addLayer(item: CanvasLayer) {
    setCanvas((current) => ({ ...current, layers: [...current.layers, item] }));
    setSelectedId(item.id);
  }
  function alignLayer(axis: 'x' | 'y', fraction: number) {
    const layer = content.current;
    if (!selected || !layer) return;
    const node = layer.getChildren().find((child) => child.id() === selectedId);
    if (!node) return;
    // 文字换行后的高度由 Konva 排版决定，对齐按钮与拖动吸附使用相同的实际边界。
    const bounds = node.getClientRect({ relativeTo: layer, skipStroke: true, skipShadow: true });
    const side = axis === 'x' ? 'width' : 'height';
    const target = (canvas[side] - bounds[side]) * fraction;
    updateLayer({
      ...selected,
      [axis]: Number((selected[axis] + target - bounds[axis]).toFixed(2)),
    });
  }
  function editText(id: string) {
    setSelectedId(id);
    requestAnimationFrame(() => {
      textInput.current?.focus();
      textInput.current?.select();
    });
  }
  function addText() {
    const id = crypto.randomUUID();
    addLayer({
      id,
      kind: 'text',
      x: Math.round(canvas.width * 0.1),
      y: Math.round(canvas.height * 0.2),
      width: Math.round(canvas.width * 0.65),
      text: uiText('文字'),
      size: Math.max(12, Math.round(canvas.height * 0.18)),
      font: 'Microsoft YaHei',
      fill: '#ffffff',
      bold: true,
      align: 'left',
    });
    editText(id);
  }
  function addLine() {
    addLayer({
      id: crypto.randomUUID(),
      kind: 'line',
      x: Math.round(canvas.width * 0.3),
      y: Math.round(canvas.height * 0.15),
      width: Math.max(2, Math.round(canvas.width * 0.003)),
      height: Math.round(canvas.height * 0.7),
      fill: '#999999',
    });
  }
  function addImage(image: GraphicImage) {
    const aspect = image.width / image.height;
    addLayer({
      id: crypto.randomUUID(),
      kind: 'image',
      x: Math.round(canvas.width * 0.05),
      y: Math.round(canvas.height * 0.1),
      width: Math.max(1, Math.round(Math.min(canvas.width * 0.4, canvas.height * 0.8 * aspect))),
      aspect,
      name: (image.name || uiText('图片')).slice(0, 200),
      fileId: image.fileId,
    });
  }
  async function run(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setNotice('');
    try {
      await action();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  function importLocalImage() {
    void run(async () => {
      const image = await unwrap(
        window.studio.editing.importGraphicImage({ videoId: workspace.video.id, sessionId }),
      );
      if (!image) return;
      if (!open.current) {
        discardImports([image.fileId]);
        return;
      }
      temporaryImages.current.add(image.fileId);
      addImage(image);
    });
  }
  function pickProjectImage(versionId: string) {
    setPicking(false);
    void run(async () => {
      const image = await unwrap(
        window.studio.covers.assetImage({ projectId: workspace.project.id, versionId }),
      );
      const bitmap = await loadCoverImage(image.fileId);
      addImage({ ...image, width: bitmap.naturalWidth, height: bitmap.naturalHeight });
    });
  }
  function moveLayer(offset: number) {
    const layers = [...canvas.layers];
    const target = index + offset;
    if (index < 0 || target < 0 || target >= layers.length) return;
    [layers[index], layers[target]] = [layers[target], layers[index]];
    setCanvas({ ...canvas, layers });
  }
  function removeLayer() {
    const layers = canvas.layers.filter((item) => item.id !== selectedId);
    if (
      selected?.kind === 'image' &&
      !layers.some((item) => item.kind === 'image' && item.fileId === selected.fileId) &&
      temporaryImages.current.delete(selected.fileId)
    ) {
      discardImports([selected.fileId]);
    }
    setCanvas({ ...canvas, layers });
    setSelectedId(layers[Math.min(index, layers.length - 1)]?.id ?? '');
  }
  function apply() {
    if (initial && !dirty) {
      onClose();
      return;
    }
    void run(async () => {
      if (!ready || !content.current) return;
      const saved = graphicCanvasSchema.parse(canvas);
      await document.fonts.ready;
      content.current.draw();
      const dataUrl = content.current.toDataURL({
        x: 0,
        y: 0,
        width: saved.width,
        height: saved.height,
        pixelRatio: 1,
      });
      const image = await unwrap(
        window.studio.editing.saveGraphicCanvas({
          videoId: workspace.video.id,
          sessionId,
          canvas: saved,
          dataUrl,
        }),
      );
      onApply(saved, image);
    });
  }
  return (
    <>
      <NoticeToast message={notice} />
      <Modal title={uiText('编辑子画布')} wide onClose={() => void close()}>
        <fieldset className="graphic-canvas-editor" disabled={pending}>
          <div className="graphic-canvas-toolbar">
            <Button small disabled={!canAdd} onClick={addText}>
              <Type size={15} />
              {uiText('添加文字')}
            </Button>
            <Button small disabled={!canAdd} onClick={addLine}>
              <Minus size={15} />
              {uiText('分隔线')}
            </Button>
            <Button small disabled={!canAdd} onClick={importLocalImage}>
              <ImagePlus size={15} />
              {uiText('本地图片')}
            </Button>
            <Button small disabled={!canAdd} onClick={() => setPicking(true)}>
              <Library size={15} />
              {uiText('项目素材')}
            </Button>
            <Button
              small
              className="graphic-canvas-magnet"
              aria-pressed={snapping}
              title={uiText('拖动时吸附到画布或其他图层，按住 Alt 临时关闭')}
              onClick={() => setSnapping(!snapping)}
            >
              <Magnet size={15} />
              {uiText('吸附')}
            </Button>
          </div>
          <div className="graphic-canvas-workspace">
            <GraphicCanvasStage
              canvas={canvas}
              images={images}
              contentRef={content}
              selectedId={selectedId}
              snapping={snapping}
              onSelect={setSelectedId}
              onChange={updateLayer}
            />
            <aside className="graphic-canvas-fields">
              <label>
                {uiText('图文名称')}
                <input
                  maxLength={100}
                  value={canvas.name}
                  onChange={(event) => setCanvas({ ...canvas, name: event.target.value })}
                />
              </label>
              <div className="graphic-canvas-pair">
                <NumberField
                  onDraftChange={trackNumericInput}
                  label="画布宽度"
                  value={canvas.width}
                  min={32}
                  max={MAX_CANVAS_SIDE}
                  change={(width) => setCanvas({ ...canvas, width })}
                />
                <NumberField
                  onDraftChange={trackNumericInput}
                  label="画布高度"
                  value={canvas.height}
                  min={32}
                  max={MAX_CANVAS_SIDE}
                  change={(height) => setCanvas({ ...canvas, height })}
                />
              </div>
              {!!canvas.layers.length && (
                <label>
                  {uiText('图层')}
                  <NativeSelect
                    aria-label={uiText('图层')}
                    value={selectedId}
                    onChange={(event) => setSelectedId(event.target.value)}
                  >
                    {!selected && <option value="">{uiText('选择图层')}</option>}
                    {[...canvas.layers].reverse().map((item) => (
                      <option key={item.id} value={item.id}>
                        {layerName(item)}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
              )}
              {selected && (
                <>
                  <fieldset className="graphic-canvas-alignment">
                    <legend>{uiText('对齐到画布')}</legend>
                    {LAYER_ALIGNMENTS.map(({ label, icon: Icon, axis, fraction }) => (
                      <Button
                        key={label}
                        small
                        aria-label={uiText(label)}
                        title={uiText(label)}
                        onClick={() => alignLayer(axis, fraction)}
                      >
                        <Icon size={15} />
                      </Button>
                    ))}
                  </fieldset>
                  {selected.kind === 'text' && (
                    <>
                      <label>
                        {uiText('文字内容')}
                        <textarea
                          ref={textInput}
                          aria-label={uiText('文字内容')}
                          rows={3}
                          maxLength={2000}
                          value={selected.text}
                          onChange={(event) =>
                            updateLayer({ ...selected, text: event.target.value })
                          }
                        />
                      </label>
                      <div className="graphic-canvas-pair">
                        <label>
                          {uiText('字体')}
                          <NativeSelect
                            aria-label={uiText('字体')}
                            value={selected.font}
                            onChange={(event) =>
                              updateLayer({ ...selected, font: event.target.value })
                            }
                          >
                            {!fonts.some((font) => font.family === selected.font) && (
                              <option value={selected.font}>{selected.font}</option>
                            )}
                            {fonts.map((font) => (
                              <option key={font.family} value={font.family}>
                                {font.label}
                              </option>
                            ))}
                          </NativeSelect>
                        </label>
                        <NumberField
                          onDraftChange={trackNumericInput}
                          label="字号"
                          value={selected.size}
                          min={1}
                          max={600}
                          change={(size) => updateLayer({ ...selected, size })}
                        />
                      </div>
                      <div className="graphic-canvas-pair">
                        <label>
                          {uiText('文字对齐')}
                          <NativeSelect
                            aria-label={uiText('文字对齐')}
                            value={selected.align}
                            onChange={(event) =>
                              updateLayer({
                                ...selected,
                                align: event.target.value as typeof selected.align,
                              })
                            }
                          >
                            <option value="left">{uiText('左对齐')}</option>
                            <option value="center">{uiText('居中')}</option>
                            <option value="right">{uiText('右对齐')}</option>
                          </NativeSelect>
                        </label>
                        <label className="graphic-canvas-bold">
                          <input
                            type="checkbox"
                            checked={selected.bold}
                            onChange={(event) =>
                              updateLayer({ ...selected, bold: event.target.checked })
                            }
                          />
                          {uiText('加粗')}
                        </label>
                      </div>
                    </>
                  )}
                  {selected.kind !== 'image' && (
                    <label>
                      {uiText('颜色')}
                      <input
                        type="color"
                        value={selected.fill}
                        onChange={(event) => updateLayer({ ...selected, fill: event.target.value })}
                      />
                    </label>
                  )}
                  <div className="graphic-canvas-pair">
                    <NumberField
                      onDraftChange={trackNumericInput}
                      label="X"
                      step={0.01}
                      value={selected.x}
                      min={-MAX_LAYER_SIZE}
                      max={MAX_LAYER_SIZE}
                      change={(x) => updateLayer({ ...selected, x })}
                    />
                    <NumberField
                      onDraftChange={trackNumericInput}
                      label="Y"
                      step={0.01}
                      value={selected.y}
                      min={-MAX_LAYER_SIZE}
                      max={MAX_LAYER_SIZE}
                      change={(y) => updateLayer({ ...selected, y })}
                    />
                    <NumberField
                      onDraftChange={trackNumericInput}
                      label="图层宽度"
                      value={selected.width}
                      min={1}
                      max={MAX_LAYER_SIZE}
                      change={(width) => updateLayer({ ...selected, width })}
                    />
                    {selected.kind === 'line' && (
                      <NumberField
                        onDraftChange={trackNumericInput}
                        label="图层高度"
                        value={selected.height}
                        min={1}
                        max={MAX_LAYER_SIZE}
                        change={(height) => updateLayer({ ...selected, height })}
                      />
                    )}
                  </div>
                  <div className="graphic-canvas-toolbar">
                    <Button
                      small
                      disabled={index === canvas.layers.length - 1}
                      onClick={() => moveLayer(1)}
                    >
                      <ArrowUp size={14} />
                      {uiText('上移一层')}
                    </Button>
                    <Button small disabled={index === 0} onClick={() => moveLayer(-1)}>
                      <ArrowDown size={14} />
                      {uiText('下移一层')}
                    </Button>
                    <Button small aria-label={uiText('删除图层')} onClick={removeLayer}>
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </>
              )}
            </aside>
          </div>
          <div className="modal-actions">
            <Button onClick={() => void close()}>{uiText('取消')}</Button>
            <Button primary disabled={!ready || pending} onClick={apply}>
              {uiText('应用图文')}
            </Button>
          </div>
        </fieldset>
      </Modal>
      {picking && (
        <AssetImagePicker
          workspace={workspace}
          onPick={pickProjectImage}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}
