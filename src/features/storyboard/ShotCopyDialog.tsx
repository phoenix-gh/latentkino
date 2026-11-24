/**
 * 复制分镜段：选目标视频（同一项目里按分镜制作的视频，含本视频）和放在哪一段之后。
 * 对话框只负责选择；复制前保存草稿、调用后台和刷新由工作台负责。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { Button, Field, Modal, unwrap } from '../../renderer/ui';
import { NativeSelect } from '../../components/ui/native-select';
import type { StoryboardService } from './service';

type CopyTarget = ReturnType<StoryboardService['copyTargets']>[number];

export function ShotCopyDialog({
  videoId,
  shotTitle,
  onCopy,
  onClose,
}: {
  videoId: string;
  shotTitle: string;
  /** position 是新分镜段在目标视频里的序号（0 为最前）；成功时返回 true，失败由工作台提示。 */
  onCopy: (target: { videoId: string; title: string }, position: number) => Promise<boolean>;
  onClose: () => void;
}) {
  const [targets, setTargets] = useState<CopyTarget[]>();
  const [error, setError] = useState('');
  const [targetId, setTargetId] = useState('');
  const [position, setPosition] = useState(0);
  const [copying, setCopying] = useState(false);
  const target = targets?.find((item) => item.videoId === targetId);

  // 打开时读取可选目标；默认选第一个其他视频，没有其他视频时复制到本视频。
  useEffect(() => {
    let alive = true;
    unwrap(window.studio.storyboard.copyTargets({ videoId }))
      .then((loaded) => {
        if (!alive) return;
        const preferred = loaded.find((item) => item.videoId !== videoId) ?? loaded[0];
        setTargets(loaded);
        if (preferred) chooseTarget(preferred);
      })
      .catch(
        (reason) => alive && setError(reason instanceof Error ? reason.message : String(reason)),
      );
    return () => {
      alive = false;
    };
  }, [videoId]);

  // 换目标视频时默认放到最后。
  function chooseTarget(next: CopyTarget) {
    setTargetId(next.videoId);
    setPosition(next.shots.length);
  }

  async function copy() {
    if (!target) return;
    setCopying(true);
    const copied = await onCopy({ videoId: target.videoId, title: target.title }, position);
    setCopying(false);
    if (copied) onClose();
  }

  return (
    <Modal title={uiText('复制分镜段：{0}', shotTitle)} onClose={copying ? () => {} : onClose}>
      <div className="shot-copy-form">
        <p className="muted">
          {uiText(
            '复制文字、参考素材和已采用的分镜图、关键帧；生成的视频不复制，到目标视频里重新生成。 本集素材按同名素材对应，找不到的显示为缺失素材。',
          )}
        </p>
        {error && <p role="alert">{error}</p>}
        {!targets && !error && <p className="muted">{uiText('正在读取视频…')}</p>}
        {targets && (
          <>
            <Field label={uiText('目标视频')}>
              <NativeSelect
                aria-label={uiText('目标视频')}
                disabled={copying}
                value={targetId}
                onChange={(event) => {
                  const next = targets.find((item) => item.videoId === event.target.value);
                  if (next) chooseTarget(next);
                }}
              >
                {targets.map((item) => (
                  <option key={item.videoId} value={item.videoId}>
                    {item.videoId === videoId ? uiText('{0}（本视频）', item.title) : item.title}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {target && (
              <Field label={uiText('放在')}>
                <NativeSelect
                  aria-label={uiText('插入位置')}
                  disabled={copying}
                  value={String(position)}
                  onChange={(event) => setPosition(Number(event.target.value))}
                >
                  <option value="0">{uiText('最前面')}</option>
                  {target.shots.map((shot, index) => (
                    <option key={shot.id} value={String(index + 1)}>
                      {uiText(
                        '第 {0} 段「{1}」之后',
                        index + 1,
                        shot.title || uiText('未命名分镜段'),
                      )}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            )}
          </>
        )}
        <div className="modal-actions">
          <Button disabled={copying} onClick={onClose}>
            {uiText('取消')}
          </Button>
          <Button primary disabled={!target || copying} onClick={() => void copy()}>
            {copying ? uiText('正在复制…') : uiText('复制')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
