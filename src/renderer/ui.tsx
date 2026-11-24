import { uiError, uiText } from './i18n/text';
import { Button as UiButton } from '../components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogClose } from '../components/ui/dialog';
import { Sheet, SheetContent, SheetTitle, SheetClose } from '../components/ui/sheet';
import { Field as UiField, FieldLabel, FieldDescription } from '../components/ui/field';
import {
  Empty as UiEmpty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
  EmptyMedia,
} from '../components/ui/empty';
import { Badge } from '../components/ui/badge';
import { cn } from '../lib/utils';
import React, { useRef, useState, useId } from 'react';
import { X, Image as ImageIcon, LoaderCircle, Copy, Film } from 'lucide-react';
import { StudioError, type Result } from '../shared/domain';
export async function unwrap<T>(value: Promise<Result<T>>): Promise<T> {
  const result = await value;
  if (!result.ok) throw new StudioError(result.error.code, uiError(result.error.message));
  return result.value;
}
export const mediaUrl = (id: string) => `studio-media://media/${id}`;
export function Button({
  children,
  primary = false,
  small = false,
  loading = false,
  cancelable = false,
  disabled,
  onClick,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  primary?: boolean;
  small?: boolean;
  loading?: boolean;
  cancelable?: boolean;
}) {
  const [pending, setPending] = useState(false),
    inFlight = useRef(false),
    waiting = loading || pending;
  const click = async (event: React.MouseEvent<HTMLButtonElement>) => {
    if (inFlight.current || disabled || (loading && !cancelable)) return;
    inFlight.current = true;
    try {
      const result: unknown = onClick?.(event);
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        setPending(true);
        await result;
      }
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };
  return (
    <UiButton
      type="button"
      {...props}
      variant={
        primary
          ? 'default'
          : props.className?.split(/\s+/).includes('text-button')
            ? 'ghost'
            : 'outline'
      }
      size={small ? 'sm' : 'default'}
      disabled={disabled || (waiting && !cancelable)}
      onClick={click}
      aria-busy={waiting || undefined}
      data-loading={waiting ? 'true' : undefined}
      className={cn('button', props.className)}
    >
      {waiting && (
        <LoaderCircle
          size={16}
          className="button-spinner spin"
          data-icon="inline-start"
          aria-hidden="true"
        />
      )}
      {children}
    </UiButton>
  );
}
export function Field({
  label,
  children,
  hint,
}: React.PropsWithChildren<{ label: string; hint?: string }>) {
  const id = useId();
  return (
    <UiField className="field">
      <FieldLabel htmlFor={id}>{uiText(label)}</FieldLabel>
      {React.Children.map(children, (child) =>
        React.isValidElement(child)
          ? React.cloneElement(child as React.ReactElement<any>, {
              id,
              'aria-describedby': hint ? id + '-hint' : undefined,
            })
          : child,
      )}
      {hint && <FieldDescription id={id + '-hint'}>{uiText(hint)}</FieldDescription>}
    </UiField>
  );
}
export function Modal({
  title,
  onClose,
  children,
  wide = false,
  drawer = false,
  headerActions,
}: React.PropsWithChildren<{
  title: string;
  onClose: () => void;
  wide?: boolean;
  drawer?: boolean;
  headerActions?: React.ReactNode;
}>) {
  const previous = useRef(document.activeElement as HTMLElement | null);
  const closeLabel = title === uiText('生成历史') ? uiText('关闭历史') : uiText('关闭{0}', title);
  const Root = drawer ? Sheet : Dialog;
  const Content = drawer ? SheetContent : DialogContent;
  const Title = drawer ? SheetTitle : DialogTitle;
  const Close = drawer ? SheetClose : DialogClose;

  function restoreFocus() {
    return previous.current?.isConnected ? previous.current : false;
  }

  return (
    <Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Content
        showCloseButton={false}
        aria-describedby={undefined}
        finalFocus={restoreFocus}
        className={
          drawer
            ? 'studio-sheet w-full gap-0 overflow-hidden sm:max-w-[520px]'
            : cn(
                'studio-dialog flex max-h-[calc(100dvh-48px)] flex-col gap-0 overflow-hidden p-0',
                wide ? 'sm:max-w-[1120px]' : 'sm:max-w-[560px]',
              )
        }
      >
        <div className="modal-title">
          <Title>{title}</Title>
          {headerActions ? (
            <div className="modal-title-actions">
              {headerActions}
              <Close render={<UiButton variant="ghost" size="icon-sm" aria-label={closeLabel} />}>
                <X />
              </Close>
            </div>
          ) : (
            <Close render={<UiButton variant="ghost" size="icon-sm" aria-label={closeLabel} />}>
              <X />
            </Close>
          )}
        </div>
        <div className="modal-body">{children}</div>
      </Content>
    </Root>
  );
}
export function Empty({
  title,
  description,
  children,
}: React.PropsWithChildren<{ title: string; description?: string }>) {
  return (
    <UiEmpty className="studio-empty">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Film />
        </EmptyMedia>
        <EmptyTitle>
          <h2>{title}</h2>
        </EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      <EmptyContent>{children}</EmptyContent>
    </UiEmpty>
  );
}
export function MediaImage({
  fileId,
  className = '',
  alt = uiText('参考素材'),
}: {
  fileId?: string;
  className?: string;
  alt?: string;
}) {
  return fileId ? (
    <img className={'media-image ' + className} src={mediaUrl(fileId)} alt={alt} />
  ) : (
    <div className={'media-placeholder ' + className}>
      <ImageIcon size={25} />
    </div>
  );
}
export function Busy() {
  return (
    <span className="busy">
      <LoaderCircle size={16} className="spin" />
      {uiText('处理中')}
    </span>
  );
}
export const STATUS: Record<string, string> = {
  waiting_instance: '等待开机',
  waiting_service: '等待 ComfyUI',
  created: '待提交',
  uploading: '上传素材',
  submitting: '提交中',
  queued: '排队中',
  running: '生成中',
  downloading: '下载结果',
  succeeded: '成功',
  failed: '失败',
  unknown: '待核实',
  interrupted: '已中断',
  editing: '编辑中',
  pending_confirmation: '待确认',
  confirmed: '已确认',
  needs_update: '需要更新',
};
export function Status({ value }: { value: string }) {
  return (
    <Badge
      variant={
        ['succeeded', 'confirmed'].includes(value)
          ? 'success'
          : value === 'failed'
            ? 'destructive'
            : ['unknown', 'needs_update'].includes(value)
              ? 'warning'
              : 'secondary'
      }
    >
      {uiText(STATUS[value]) ?? value}
    </Badge>
  );
}
export async function copyText(text: string) {
  await navigator.clipboard.writeText(text);
}
export function CopyButton({ text }: { text: string }) {
  return (
    <button className="text-button" onClick={() => void copyText(text)}>
      <Copy size={16} />
      {uiText('复制')}
    </button>
  );
}
export interface ViewProps {
  busy: boolean;
  run: (action: () => Promise<unknown>) => Promise<void>;
  refresh: () => Promise<void>;
}
