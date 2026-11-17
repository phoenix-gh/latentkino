import { Button, Modal } from '../../renderer/ui';
import type { VideoRecordSummary } from './service';
import { Trash2 } from 'lucide-react';

/** 从数据库选择已有制作记录。 */
export function VideoRecordPicker({
  records,
  currentId,
  onChoose,
  onRemove,
  removingId,
}: {
  records: VideoRecordSummary[];
  currentId: string;
  onChoose: (id?: string) => void;
  onRemove: (record: VideoRecordSummary) => void;
  removingId?: string;
}) {
  return (
    <Modal title="打开制作记录" onClose={() => onChoose()}>
      <div className="video-record-list">
        {records.length === 0 && <p className="muted">暂无本地制作记录。</p>}
        {records.map((record) => (
          <div key={record.id} className="video-record-row">
            <Button
              className="video-record-item"
              disabled={!!removingId}
              onClick={() => onChoose(record.id)}
            >
              <strong>
                {record.name}
                {record.id === currentId ? '（当前）' : ''}
              </strong>
              <span>
                {record.jobCount} 个生成任务 · {record.saved ? '已保存' : '草稿'} ·{' '}
                {new Date(record.updatedAt).toLocaleString()}
              </span>
            </Button>
            <Button
              small
              disabled={!!removingId}
              aria-label={`删除制作记录 ${record.name}`}
              title="删除全部制作资料和记录"
              onClick={() => onRemove(record)}
            >
              <Trash2 size={16} />
            </Button>
          </div>
        ))}
      </div>
    </Modal>
  );
}
