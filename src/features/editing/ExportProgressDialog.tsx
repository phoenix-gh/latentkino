import { uiText } from '../../renderer/i18n/text';
import { Button, Modal } from '../../renderer/ui';

/**
 * 导出成片的进度弹窗：进度条和百分比，可以取消导出，也可以收起在后台继续
 * （收起后点顶部的“导出中”按钮再打开）。进度来自后台的 ffmpeg 合成进度，准备阶段显示为 0%。
 */
export function ExportProgressDialog({
  progress,
  cancelling,
  onCancel,
  onHide,
}: {
  /** 0–1；还没有进度时为 undefined。 */
  progress?: number;
  cancelling: boolean;
  onCancel: () => void;
  onHide: () => void;
}) {
  const percent = Math.round((progress ?? 0) * 100);
  return (
    <Modal title={uiText('正在导出成片')} onClose={onHide}>
      <div className="export-progress">
        <div
          className="export-progress-bar"
          role="progressbar"
          aria-label={uiText('导出进度')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <span style={{ width: `${percent}%` }} />
        </div>
        <p className="export-progress-status">
          <strong>{percent}%</strong>
          <span className="muted">
            {cancelling
              ? uiText('正在取消…')
              : progress
                ? uiText('正在合成画面、字幕和声音')
                : uiText('正在准备素材、遮罩和转场')}
          </span>
        </p>
        <div className="modal-actions">
          <Button disabled={cancelling} onClick={onHide}>
            {uiText('在后台继续')}
          </Button>
          <Button disabled={cancelling} onClick={onCancel}>
            {uiText('取消导出')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
