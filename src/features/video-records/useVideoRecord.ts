import { uiText } from '../../renderer/i18n/text';
/** 制作记录切换先验证目标，再处理当前保存；任何取消或失败都保留当前输入及历史。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { unwrap } from '../../renderer/ui';
import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import {
  VIDEO_RECORD_DRAFT_KEY,
  videoRecordInputFingerprint,
  createVideoRecordInput,
  readVideoRecordDraft,
  type VideoRecordDraft,
} from './draft-state';
import type { RecordSaveChoice } from './VideoRecordConfirmation';
import type { VideoRecordSummary } from './service';

function initialDraft(): VideoRecordDraft {
  try {
    return readVideoRecordDraft(localStorage.getItem(VIDEO_RECORD_DRAFT_KEY));
  } catch {
    return readVideoRecordDraft(null);
  }
}

export function useVideoRecord({
  blocked,
  selectedJobId,
  onReset,
  onNotice,
}: {
  blocked: boolean;
  selectedJobId: string;
  onReset: (selectedJobId?: string) => void;
  onNotice: (message: string) => void;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [status, setStatus] = useState({ stamp: '', jobCount: 0, active: false });
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState(false);
  const [naming, setNaming] = useState(false);
  const [records, setRecords] = useState<VideoRecordSummary[] | undefined>(undefined);
  const [removingId, setRemovingId] = useState<string>();
  const deleting = useRef(false);
  const operation = useRef(false);
  const discardChanges = useRef(false);
  const recordResolver = useRef<((id?: string) => void) | undefined>(undefined);
  const choiceResolver = useRef<((choice: RecordSaveChoice) => void) | undefined>(undefined);
  const nameResolver = useRef<((name?: string) => void) | undefined>(undefined);
  const latest = useRef({ draft, status, selectedJobId, blocked });
  latest.current = { draft, status, selectedJobId, blocked };
  const fingerprint = videoRecordInputFingerprint(draft.input);
  const dirty =
    fingerprint !== draft.savedInput ||
    (draft.savedStamp ? status.stamp !== draft.savedStamp : status.jobCount > 0);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const recordId = draft.input.archiveId!;

  const setInput = useCallback<React.Dispatch<React.SetStateAction<VideoRecordDraft['input']>>>(
    (next) => {
      setDraft((current) => ({
        ...current,
        input:
          typeof next === 'function'
            ? next(current.input)
            : { ...next, archiveId: current.input.archiveId },
      }));
    },
    [],
  );
  const canLeave = useCallback(() => !operation.current && !latest.current.blocked, []);

  useEffect(() => {
    try {
      localStorage.setItem(VIDEO_RECORD_DRAFT_KEY, JSON.stringify({ ...draft, selectedJobId }));
    } catch {
      // 制作记录仍可手动保存；localStorage 失败不清除当前内存内容。
    }
  }, [draft, selectedJobId]);
  useEffect(() => registerUnsavedChanges(() => operation.current || dirtyRef.current), []);
  useEffect(() => {
    if (!ready || busy) return;
    const timeout = setTimeout(() => {
      void unwrap(
        window.studio.videoRecords.checkpoint({
          input: draft.input,
          selectedJobId: selectedJobId || undefined,
        }),
      ).catch((error) => onNotice(error instanceof Error ? error.message : String(error)));
    }, 300);
    return () => clearTimeout(timeout);
  }, [draft.input, selectedJobId, ready, busy, onNotice]);
  useEffect(
    () => () => {
      choiceResolver.current?.('cancel');
      nameResolver.current?.();
      recordResolver.current?.();
    },
    [],
  );
  useEffect(() => {
    let live = true;
    let sequence = 0;
    setReady(false);
    async function refresh(prepare = false) {
      const request = ++sequence;
      try {
        const next = await unwrap(
          prepare
            ? window.studio.videoRecords.prepare({
                recordId,
              })
            : window.studio.videoRecords.status({ recordId }),
        );
        if (!live) return;
        if (prepare) {
          onReset(latest.current.draft.selectedJobId);
        }
        if (request !== sequence) return;
        setStatus(next);
        setReady(true);
      } catch (error) {
        if (live) onNotice(error instanceof Error ? error.message : String(error));
      }
    }
    void refresh(true);
    const unsubscribe = window.studio.subscribe((event) => {
      if (event.type === 'job.updated') void refresh();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [recordId, onNotice, onReset]);

  function resolveChoice(choice: RecordSaveChoice) {
    const resolve = choiceResolver.current;
    choiceResolver.current = undefined;
    setConfirmation(false);
    resolve?.(choice);
  }
  function resolveName(name?: string) {
    const resolve = nameResolver.current;
    nameResolver.current = undefined;
    setNaming(false);
    resolve?.(name);
  }
  function resolveRecord(id?: string) {
    if (deleting.current) return;
    const resolve = recordResolver.current;
    recordResolver.current = undefined;
    setRecords(undefined);
    resolve?.(id);
  }
  async function removeRecord(record: VideoRecordSummary) {
    // 打开列表期间 run 已暂停自动存草稿；删除复用这个操作范围，避免旧草稿重新创建已删除记录。
    if (deleting.current || !recordResolver.current) return;
    deleting.current = true;
    setRemovingId(record.id);
    try {
      const confirmed = await confirmAction(
        uiText(
          '删除「{0}」的全部制作资料和记录？\n\n将删除草稿、生成任务、视频和分镜结果，以及仅由本制作使用的导入素材与媒体文件。其他内容仍在使用的文件和独立收藏会保留。此操作无法撤销。',
          record.name,
        ),
        { title: uiText('删除视频制作记录'), confirmLabel: uiText('删除全部资料') },
      );
      if (!confirmed) return;
      const result = await unwrap(
        window.studio.videoRecords.remove({
          recordId: record.id,
          expectedRevision: record.revision,
        }),
      );
      if (record.id === latest.current.draft.input.archiveId) {
        const input = createVideoRecordInput();
        setReady(false);
        setDraft({ input, savedInput: videoRecordInputFingerprint(input) });
        setStatus({ stamp: '', jobCount: 0, active: false });
        onReset();
      }
      setRecords((current) => current?.filter((item) => item.id !== record.id));
      onNotice(
        result.failedFiles.length
          ? uiText(
              '制作记录已删除，{0} 个媒体文件未能删除，可能仍被占用。',
              result.failedFiles.length,
            )
          : uiText('制作记录及其独占资料已删除。'),
      );
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    } finally {
      deleting.current = false;
      setRemovingId(undefined);
    }
  }
  async function chooseSave(): Promise<boolean> {
    const source = latest.current;
    const name =
      source.draft.name ??
      (await new Promise<string | undefined>((resolve) => {
        nameResolver.current = resolve;
        setNaming(true);
      }));
    if (!name) return false;
    const input = structuredClone(source.draft.input);
    const result = await unwrap(
      window.studio.videoRecords.save({
        input,
        name,
        selectedJobId: source.selectedJobId || undefined,
      }),
    );
    setDraft((current) => ({
      ...current,
      name: result.name,
      savedInput: videoRecordInputFingerprint(input),
      savedStamp: result.stamp,
    }));
    // 保存过程中完成的任务仍属于当前制作记录，下次状态刷新会准确标记尚未落盘的变化。
    const currentStatus = await unwrap(
      window.studio.videoRecords.status({ recordId: input.archiveId! }),
    );
    setStatus(currentStatus);
    onNotice(uiText('视频制作记录已保存。'));
    return true;
  }
  async function confirmSwitch(): Promise<boolean> {
    const source = latest.current;
    const currentStatus = await unwrap(
      window.studio.videoRecords.status({ recordId: source.draft.input.archiveId! }),
    );
    setStatus(currentStatus);
    if (currentStatus.active) {
      onNotice(uiText('当前制作记录仍有任务进行中，请等待完成或在任务栏取消后再切换。'));
      return false;
    }
    const changed =
      videoRecordInputFingerprint(source.draft.input) !== source.draft.savedInput ||
      (source.draft.savedStamp
        ? currentStatus.stamp !== source.draft.savedStamp
        : currentStatus.jobCount > 0);
    if (!changed) return true;
    const choice = await new Promise<RecordSaveChoice>((resolve) => {
      choiceResolver.current = resolve;
      setConfirmation(true);
    });
    if (choice === 'cancel') return false;
    discardChanges.current = choice === 'discard';
    return choice === 'save' ? chooseSave() : true;
  }
  async function run(action: () => Promise<void>) {
    if (operation.current || latest.current.blocked || !ready) return;
    operation.current = true;
    discardChanges.current = false;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }
  async function save() {
    await run(async () => {
      await chooseSave();
    });
  }
  async function newRecord() {
    await run(async () => {
      if (!(await confirmSwitch())) return;
      await unwrap(
        window.studio.videoRecords.leave({
          input: latest.current.draft.input,
          selectedJobId: latest.current.selectedJobId || undefined,
          discardChanges: discardChanges.current,
        }),
      );
      const input = createVideoRecordInput();
      setDraft({ input, savedInput: videoRecordInputFingerprint(input) });
      setStatus({ stamp: '', jobCount: 0, active: false });
      onReset();
      onNotice(uiText('已新建视频制作记录。'));
    });
  }
  async function openRecord() {
    await run(async () => {
      await unwrap(
        window.studio.videoRecords.checkpoint({
          input: latest.current.draft.input,
          selectedJobId: latest.current.selectedJobId || undefined,
        }),
      );
      const items = await unwrap(window.studio.videoRecords.list());
      const selectedId = await new Promise<string | undefined>((resolve) => {
        recordResolver.current = resolve;
        setRecords(items);
      });
      if (!selectedId || selectedId === latest.current.draft.input.archiveId) return;
      const opened = await unwrap(window.studio.videoRecords.open({ recordId: selectedId }));
      if (!(await confirmSwitch())) return;
      await unwrap(
        window.studio.videoRecords.leave({
          input: latest.current.draft.input,
          selectedJobId: latest.current.selectedJobId || undefined,
          discardChanges: discardChanges.current,
        }),
      );
      setDraft({
        input: opened.input,
        name: opened.name,
        savedInput: opened.savedInput ?? videoRecordInputFingerprint(createVideoRecordInput()),
        savedStamp: opened.savedStamp,
        selectedJobId: opened.selectedJobId,
      });
      setStatus({ stamp: opened.stamp, jobCount: opened.jobCount, active: opened.active });
      onReset(opened.selectedJobId);
      onNotice(uiText('已打开制作记录。'));
    });
  }

  return {
    input: draft.input,
    setInput,
    recordId,
    name: draft.name,
    dirty,
    ready,
    busy,
    confirmation,
    naming,
    records,
    removingId,
    removeRecord,
    resolveRecord,
    saved: !!draft.savedStamp,
    resolveChoice,
    resolveName,
    save,
    newRecord,
    openRecord,
    canLeave,
  };
}
