/** 图片保持相同画布和缩放，以裁切叠层实现滑动对比；分隔线移动不会改变图片尺寸。 */
import { uiText } from '../../renderer/i18n/text';
import { useState, type PointerEvent } from 'react';
import { ArrowLeftRight, ChevronsLeftRight } from 'lucide-react';
import { Button, Modal, mediaUrl } from '../../renderer/ui';
import { NativeSelect } from '../../components/ui/native-select';

export type ComparisonImage = { id: string; fileId: string; label: string };

export function ToolImageComparison({
  images,
  onClose,
}: {
  images: ComparisonImage[];
  onClose: () => void;
}) {
  const [leftId, setLeftId] = useState(images[0].id);
  const [rightId, setRightId] = useState(images[1].id);
  const [split, setSplit] = useState(50);
  const [loaded, setLoaded] = useState<string[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const left = images.find((image) => image.id === leftId)!;
  const right = images.find((image) => image.id === rightId)!;
  const loading = !loaded.includes(left.fileId) || !loaded.includes(right.fileId);
  const error = failed.includes(left.fileId) || failed.includes(right.fileId);

  function selectLeft(id: string) {
    if (id === rightId) setRightId(leftId);
    setLeftId(id);
  }

  function selectRight(id: string) {
    if (id === leftId) setLeftId(rightId);
    setRightId(id);
  }

  function moveDivider(event: PointerEvent<HTMLInputElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    setSplit(Math.max(0, Math.min(100, ((event.clientX - bounds.left) / bounds.width) * 100)));
  }

  function markLoaded(fileId: string) {
    setLoaded((current) => (current.includes(fileId) ? current : [...current, fileId]));
  }

  function markFailed(fileId: string) {
    setFailed((current) => (current.includes(fileId) ? current : [...current, fileId]));
  }

  return (
    <Modal title={uiText('图片滑动对比')} wide onClose={onClose}>
      <div className="tool-image-comparison">
        <div className="tool-image-comparison-toolbar">
          <label>
            {uiText('左图')}
            <NativeSelect
              aria-label={uiText('对比左图')}
              value={leftId}
              onChange={(event) => selectLeft(event.target.value)}
            >
              {images.map((image) => (
                <option key={image.id} value={image.id}>
                  {uiText(image.label)}
                </option>
              ))}
            </NativeSelect>
          </label>
          <Button
            small
            aria-label={uiText('交换左右图片')}
            onClick={() => {
              setLeftId(rightId);
              setRightId(leftId);
            }}
          >
            <ArrowLeftRight size={16} />
            {uiText('交换')}
          </Button>
          <label>
            {uiText('右图')}
            <NativeSelect
              aria-label={uiText('对比右图')}
              value={rightId}
              onChange={(event) => selectRight(event.target.value)}
            >
              {images.map((image) => (
                <option key={image.id} value={image.id}>
                  {uiText(image.label)}
                </option>
              ))}
            </NativeSelect>
          </label>
          <Button small onClick={() => setSplit(50)}>
            {uiText('居中')}
          </Button>
        </div>
        <div className="tool-image-comparison-stage" aria-label={uiText('图片叠加对比画布')}>
          <img
            key={`right-${right.fileId}`}
            className="tool-image-comparison-layer"
            src={mediaUrl(right.fileId)}
            alt={uiText('对比右图')}
            onLoad={() => markLoaded(right.fileId)}
            onError={() => markFailed(right.fileId)}
            draggable={false}
          />
          <div
            className="tool-image-comparison-left"
            style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
          >
            <img
              key={`left-${left.fileId}`}
              className="tool-image-comparison-layer"
              src={mediaUrl(left.fileId)}
              alt={uiText('对比左图')}
              onLoad={() => markLoaded(left.fileId)}
              onError={() => markFailed(left.fileId)}
              draggable={false}
            />
          </div>
          <span className="tool-image-comparison-side is-left">{uiText('左图')}</span>
          <span className="tool-image-comparison-side is-right">{uiText('右图')}</span>
          <div
            className="tool-image-comparison-divider"
            style={{ left: `${split}%` }}
            aria-hidden="true"
          >
            <span>
              <ChevronsLeftRight size={20} />
            </span>
          </div>
          <input
            className="tool-image-comparison-slider"
            type="range"
            min={0}
            max={100}
            step={1}
            aria-label={uiText('对比图片分隔位置')}
            aria-valuetext={uiText(
              '左图 {0}%，右图 {1}%',
              Math.round(split),
              100 - Math.round(split),
            )}
            value={split}
            disabled={loading || error}
            onChange={(event) => setSplit(Number(event.target.value))}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              moveDivider(event);
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) moveDivider(event);
            }}
            onPointerUp={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
          />
          {(loading || error) && (
            <div className="tool-image-comparison-message" role="status">
              {error ? uiText('图片无法读取，请切换图片或检查原文件。') : uiText('正在读取图片…')}
            </div>
          )}
        </div>
        <p className="muted">
          {uiText(
            '拖动分隔线查看左右图片；方向键微调，Home / End 查看整张图片。不同尺寸的图片等比居中显示。',
          )}
        </p>
      </div>
    </Modal>
  );
}
