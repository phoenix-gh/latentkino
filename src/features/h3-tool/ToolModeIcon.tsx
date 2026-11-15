import type { Mode } from '../../shared/domain';

/** 只表达输入类型；图片左右的标记分别代表首帧和尾帧。 */
export function ToolModeIcon({ mode }: { mode?: Mode }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {mode === 'T2VA' ? (
        <path d="M5 6h14M12 6v12M9 18h6" strokeWidth="2" />
      ) : mode === 'Reference' ? (
        <>
          <path d="M4 16H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h13a1 1 0 0 1 1 1v1" opacity="0.65" />
          <rect x="6" y="7" width="16" height="14" rx="2" />
          <circle cx="11" cy="11.5" r="1" fill="currentColor" stroke="none" />
          <path d="m8 18 4-4 3 3 2-2 3 3" />
        </>
      ) : (
        <>
          <rect x="5" y="5" width="14" height="14" rx="2" />
          <circle cx="9.5" cy="9.5" r="1" fill="currentColor" stroke="none" />
          <path d="m7 16 4-4 3 3 2-2 1 1" />
          {(mode === 'I2VA' || mode === 'FL2VA') && (
            <path d="M2 5v14" stroke="#a9c4ff" strokeWidth="2" />
          )}
          {(mode === 'L2VA' || mode === 'FL2VA') && (
            <path d="M22 5v14" stroke="#a9c4ff" strokeWidth="2" />
          )}
        </>
      )}
    </svg>
  );
}
