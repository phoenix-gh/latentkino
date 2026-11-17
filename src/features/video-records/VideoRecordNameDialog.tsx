import { useState } from 'react';
import { Button, Field, Modal } from '../../renderer/ui';
import { Input } from '../../components/ui/input';

/** 记录名称用于本地列表展示，保存到 SQLite。 */
export function VideoRecordNameDialog({
  name,
  onChoose,
}: {
  name: string;
  onChoose: (name?: string) => void;
}) {
  const [value, setValue] = useState(name);
  function save() {
    if (value.trim()) onChoose(value.trim());
  }
  return (
    <Modal title="保存视频制作记录" onClose={() => onChoose()}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <Field label="记录名称">
          <Input
            autoFocus
            value={value}
            maxLength={80}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
        <div className="modal-actions">
          <Button onClick={() => onChoose()}>取消</Button>
          <Button primary disabled={!value.trim()} onClick={save}>
            保存
          </Button>
        </div>
      </form>
    </Modal>
  );
}
