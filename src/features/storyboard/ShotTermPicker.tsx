/**
 * 镜头编辑器的右键选择器：按景别、角度、运镜分栏列出常用写法，点选后插入到光标处，
 * 选择器保持打开，方便连续插入景别、角度和运镜。
 * 选择器挂在光标所在行的下方（下方放不下时放到行上方），不遮住正在编辑的文字；选择器打开时
 * 用方向键移动光标，选择器跟着光标移动，插入也落在新的光标处。
 * 用途说明放在悬浮说明里；左键点选择器以外的任何地方或按 Esc 关闭，不改变编辑区布局。
 * 顶部可放一组镜头操作（如添加关键帧），点选后关闭选择器。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CaretAnchor } from '../assets/ReferenceDescriptionEditor';
import type { MenuAction } from '../../components/action-menu/ActionMenu';
import { SHOT_TERM_GROUPS } from './shot-terms';

/** 选择器和光标行之间的间距。 */
const LINE_GAP = 4;
/** 选择器离窗口边缘的最小距离。 */
const EDGE_GAP = 8;

type PickerSize = { width: number; height: number };

/** 分镜菜单项，与通用右键菜单的菜单项相同。 */
export type ShotAction = MenuAction;

export function ShotTermPicker({
  anchor,
  actions = [],
  groups = SHOT_TERM_GROUPS,
  label = uiText('插入景别与运镜'),
  emptyMessage,
  portalHost = document.body,
  onClose,
}: {
  anchor: CaretAnchor;
  actions?: ShotAction[];
  groups?: typeof SHOT_TERM_GROUPS;
  label?: string;
  emptyMessage?: string;
  portalHost?: HTMLElement;
  onClose: () => void;
}) {
  const [groupId, setGroupId] = useState(groups[0].id);
  const [, refreshPosition] = useReducer((count: number) => count + 1, 0);
  // 实际尺寸随字体和缩放变化，首次渲染后量出来再定位，避免按估计高度翻到上方时错位。
  const [size, setSize] = useState<PickerSize>({ width: 300, height: 260 });
  const pickerRef = useRef<HTMLDivElement>(null);
  const group = groups.find((item) => item.id === groupId) ?? groups[0];
  const position = pickerPosition(anchor.position(), size);

  useLayoutEffect(() => {
    const element = pickerRef.current;
    if (!element) return;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    if (width !== size.width || height !== size.height) setSize({ width, height });
  });

  // 光标移动、内容变化、页面滚动或窗口尺寸变化时重新按光标定位。
  useEffect(() => {
    const unsubscribe = anchor.subscribe(refreshPosition);
    window.addEventListener('scroll', refreshPosition, true);
    window.addEventListener('resize', refreshPosition);
    return () => {
      unsubscribe();
      window.removeEventListener('scroll', refreshPosition, true);
      window.removeEventListener('resize', refreshPosition);
    };
  }, [anchor]);

  useEffect(() => {
    function closeOnOutside(event: MouseEvent) {
      if (event.button !== 0) return;
      if (pickerRef.current?.contains(event.target as Node)) return;
      onClose();
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('mousedown', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={pickerRef}
      className="shot-term-picker"
      role="dialog"
      aria-label={uiText(label)}
      style={position}
    >
      {actions.length > 0 && (
        <div className="shot-term-actions" role="group" aria-label={uiText('镜头操作')}>
          {actions.map((action) => (
            <button
              type="button"
              key={action.label}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onClose();
                action.onSelect();
              }}
            >
              {uiText(action.label)}
            </button>
          ))}
        </div>
      )}
      <div className="shot-term-tabs" role="tablist">
        {groups.map((item) => (
          <button
            type="button"
            role="tab"
            key={item.id}
            aria-selected={item.id === group.id}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setGroupId(item.id)}
          >
            {uiText(item.label)}
          </button>
        ))}
      </div>
      <div className="shot-term-list" role="tabpanel" aria-label={uiText(group.label)}>
        {!group.terms.length && <p className="muted">{emptyMessage}</p>}
        {group.terms.map((term) => (
          <button
            type="button"
            key={term.label}
            title={uiText(term.hint)}
            // 不抢编辑器焦点，插入到当前光标处。
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => anchor.insert(term.insert)}
          >
            {uiText(term.label)}
          </button>
        ))}
      </div>
    </div>,
    portalHost,
  );
}

/** 默认放在光标行下方；下方放不下时翻到行上方，左右和上下靠近窗口边缘时向内收。 */
function pickerPosition(caret: { left: number; top: number; bottom: number }, size: PickerSize) {
  const left = Math.max(EDGE_GAP, Math.min(caret.left, window.innerWidth - size.width - EDGE_GAP));
  const below = caret.bottom + LINE_GAP;
  const above = caret.top - LINE_GAP - size.height;
  const fitsBelow = below + size.height + EDGE_GAP <= window.innerHeight;
  const top = fitsBelow || above < EDGE_GAP ? below : above;
  return { left, top: Math.max(EDGE_GAP, top) };
}
