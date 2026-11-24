/**
 * 通用右键菜单（分镜镜头行、参考素材卡片、剪辑时间轴片段等）。
 * 浮在页面上方、按鼠标位置定位，不改变编辑区布局；点菜单外或按 Esc 关闭，选中一项后关闭。
 * 带 children 的项是二级菜单：鼠标移上或点击时在右侧展开，右侧放不下时在左侧展开。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './action-menu.css';

/** 菜单项；checked 有值时是单选项，children 有值时是二级菜单。 */
export type MenuAction = {
  label: string;
  onSelect: () => void;
  checked?: boolean;
  children?: MenuAction[];
};

/** 菜单离窗口边缘的最小距离。 */
const EDGE_GAP = 8;

export function ActionMenu({
  left,
  top,
  label,
  actions,
  onClose,
}: {
  left: number;
  top: number;
  label: string;
  actions: MenuAction[];
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 140, height: 80 });
  const [openLabel, setOpenLabel] = useState('');

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element) return;
    if (element.offsetWidth !== size.width || element.offsetHeight !== size.height)
      setSize({ width: element.offsetWidth, height: element.offsetHeight });
  });

  useEffect(() => {
    function closeOnOutside(event: MouseEvent) {
      if (menuRef.current?.contains(event.target as Node)) return;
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

  const position = {
    left: Math.max(EDGE_GAP, Math.min(left, window.innerWidth - size.width - EDGE_GAP)),
    top: Math.max(EDGE_GAP, Math.min(top, window.innerHeight - size.height - EDGE_GAP)),
  };
  // 二级菜单和一级菜单差不多宽；右侧放不下时向左展开。
  const submenuOpensLeft = position.left + size.width * 2 + EDGE_GAP > window.innerWidth;

  function select(action: MenuAction) {
    onClose();
    action.onSelect();
  }

  return createPortal(
    <div
      ref={menuRef}
      className="action-menu"
      role="menu"
      aria-label={uiText(label)}
      style={position}
    >
      {actions.map((action) =>
        action.children ? (
          <div
            key={action.label}
            className="action-menu-submenu-host"
            onMouseEnter={() => setOpenLabel(action.label)}
            onMouseLeave={() => setOpenLabel('')}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openLabel === action.label}
              onClick={() => setOpenLabel(action.label)}
            >
              {uiText(action.label)}
              <span className="action-menu-arrow" aria-hidden="true">
                ›
              </span>
            </button>
            {openLabel === action.label && (
              <div
                className={`action-menu is-submenu${submenuOpensLeft ? ' opens-left' : ''}`}
                role="menu"
                aria-label={uiText(action.label)}
              >
                {action.children.map((child) => (
                  <MenuItem key={child.label} action={child} onSelect={select} />
                ))}
              </div>
            )}
          </div>
        ) : (
          <MenuItem key={action.label} action={action} onSelect={select} />
        ),
      )}
    </div>,
    document.body,
  );
}

/** 普通菜单项；checked 有值时是单选项，选中的一项打勾。 */
function MenuItem({
  action,
  onSelect,
}: {
  action: MenuAction;
  onSelect: (action: MenuAction) => void;
}) {
  return (
    <button
      type="button"
      role={action.checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={action.checked}
      onClick={() => onSelect(action)}
    >
      {action.checked !== undefined && (
        <span className="action-menu-check" aria-hidden="true">
          {action.checked ? '✓' : ''}
        </span>
      )}
      {uiText(action.label)}
    </button>
  );
}
