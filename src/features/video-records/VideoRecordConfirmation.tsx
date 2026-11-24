import { uiText } from '../../renderer/i18n/text';
import { useRef } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '../../components/ui/alert-dialog';

export type RecordSaveChoice = 'save' | 'discard' | 'cancel';

export function VideoRecordConfirmation({
  onChoose,
}: {
  onChoose: (choice: RecordSaveChoice) => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onChoose('cancel');
      }}
    >
      <AlertDialogContent initialFocus={cancelRef} onBackdropClick={() => onChoose('cancel')}>
        <AlertDialogTitle>{uiText('保存当前视频制作记录？')}</AlertDialogTitle>
        <AlertDialogDescription>
          {uiText(
            '当前输入或制作历史尚未保存。选择“不保存”只放弃已保存输入的未保存修改，已有制作记录与生成历史会保留。',
          )}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancelRef} onClick={() => onChoose('cancel')}>
            {uiText('取消')}
          </AlertDialogCancel>
          <AlertDialogAction variant="outline" onClick={() => onChoose('discard')}>
            {uiText('不保存')}
          </AlertDialogAction>
          <AlertDialogAction onClick={() => onChoose('save')}>{uiText('保存')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
