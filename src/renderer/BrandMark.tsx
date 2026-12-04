/**
 * MK Video Studio 品牌电影光圈矢量徽标。
 * 使用 React useId 隔离渐变与裁剪路径 ID，避免同页多次渲染时相互覆盖。
 */
import { useId } from 'react';

interface BrandMarkProps {
  className?: string;
}

const APERTURE_HIGHLIGHT_SEGMENTS = [
  { x1: 42.34, y1: 26.15, x2: 47.41, y2: 43.92 },
  { x1: 31.32, y1: 41.36, x2: 13.7, y2: 46.84 },
  { x1: 23.09, y1: 31.59, x2: 14.37, y2: 14.96 },
  { x1: 21.66, y1: 37.85, x2: 16.59, y2: 20.08 },
  { x1: 32.68, y1: 22.64, x2: 50.3, y2: 17.16 },
  { x1: 40.91, y1: 32.41, x2: 49.63, y2: 49.04 },
] as const;

const APERTURE_SEAM_SEGMENTS = [
  { x1: 41.97, y1: 25.81, x2: 48.03, y2: 44.47 },
  { x1: 32.04, y1: 41.06, x2: 13.38, y2: 47.12 },
  { x1: 23.81, y1: 32.19, x2: 14.07, y2: 14.34 },
  { x1: 22.03, y1: 38.19, x2: 15.97, y2: 19.53 },
  { x1: 31.96, y1: 22.94, x2: 50.62, y2: 16.88 },
  { x1: 40.19, y1: 31.81, x2: 49.93, y2: 49.66 },
] as const;

export function BrandMark({ className }: BrandMarkProps) {
  const uniquePrefix = useId();
  const bodyGradientId = `${uniquePrefix}-body`;
  const rimGradientId = `${uniquePrefix}-rim`;
  const goldRingGradientId = `${uniquePrefix}-gold-ring`;
  const barrelGradientId = `${uniquePrefix}-barrel`;
  const lensGradientId = `${uniquePrefix}-lens`;
  const amberGlowGradientId = `${uniquePrefix}-amber-glow`;
  const flareGradientId = `${uniquePrefix}-flare`;
  const playGradientId = `${uniquePrefix}-play`;
  const barrelClipId = `${uniquePrefix}-barrel-clip`;

  return (
    <svg viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient
          id={bodyGradientId}
          x1="32"
          y1="2"
          x2="32"
          y2="62"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#292C34" />
          <stop offset="48%" stopColor="#16181E" />
          <stop offset="100%" stopColor="#0B0C10" />
        </linearGradient>
        <linearGradient
          id={rimGradientId}
          x1="32"
          y1="2"
          x2="32"
          y2="62"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#767D8C" stopOpacity="0.9" />
          <stop offset="35%" stopColor="#353944" stopOpacity="0.7" />
          <stop offset="100%" stopColor="#1D2028" stopOpacity="0.85" />
        </linearGradient>
        <linearGradient
          id={goldRingGradientId}
          x1="12"
          y1="10"
          x2="52"
          y2="54"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#F1D69B" />
          <stop offset="45%" stopColor="#C89F59" />
          <stop offset="78%" stopColor="#9A7539" />
          <stop offset="100%" stopColor="#E4C484" />
        </linearGradient>
        <radialGradient id={barrelGradientId} cx="32" cy="24" r="24" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2D313B" />
          <stop offset="65%" stopColor="#17191F" />
          <stop offset="100%" stopColor="#0D0F13" />
        </radialGradient>
        <radialGradient id={lensGradientId} cx="32" cy="28" r="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#22252E" />
          <stop offset="70%" stopColor="#101218" />
          <stop offset="100%" stopColor="#07080B" />
        </radialGradient>
        <radialGradient
          id={amberGlowGradientId}
          cx="33"
          cy="32"
          r="16"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FBBF24" stopOpacity="0.34" />
          <stop offset="55%" stopColor="#F59E0B" stopOpacity="0.1" />
          <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
        </radialGradient>
        <linearGradient
          id={flareGradientId}
          x1="10"
          y1="32"
          x2="54"
          y2="32"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#F59E0B" stopOpacity="0" />
          <stop offset="30%" stopColor="#FBBF24" stopOpacity="0.45" />
          <stop offset="50%" stopColor="#FDE68A" stopOpacity="0.82" />
          <stop offset="70%" stopColor="#FBBF24" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
        </linearGradient>
        <linearGradient
          id={playGradientId}
          x1="27"
          y1="22"
          x2="42"
          y2="41"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FEF08A" />
          <stop offset="45%" stopColor="#FBBF24" />
          <stop offset="100%" stopColor="#D97706" />
        </linearGradient>
        <clipPath id={barrelClipId}>
          <circle cx="32" cy="32" r="20.2" />
        </clipPath>
      </defs>

      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="14.5"
        fill={`url(#${bodyGradientId})`}
        stroke={`url(#${rimGradientId})`}
        strokeWidth="1.35"
      />
      <circle
        cx="32"
        cy="32"
        r="22.4"
        fill="#0B0C10"
        stroke={`url(#${goldRingGradientId})`}
        strokeWidth="1.55"
      />
      <circle cx="32" cy="32" r="20.2" fill={`url(#${barrelGradientId})`} />

      <g clipPath={`url(#${barrelClipId})`}>
        <g stroke="#3F4452" strokeWidth="0.65" strokeOpacity="0.65" strokeLinecap="round">
          {APERTURE_HIGHLIGHT_SEGMENTS.map((segment, index) => (
            <line key={index} x1={segment.x1} y1={segment.y1} x2={segment.x2} y2={segment.y2} />
          ))}
        </g>
        <g stroke="#08090C" strokeWidth="1.25" strokeLinecap="round">
          {APERTURE_SEAM_SEGMENTS.map((segment, index) => (
            <line key={index} x1={segment.x1} y1={segment.y1} x2={segment.x2} y2={segment.y2} />
          ))}
        </g>
        <circle cx="32" cy="32" r="16.2" stroke="#08090C" strokeWidth="0.9" strokeOpacity="0.7" />
      </g>

      <circle
        cx="32"
        cy="32"
        r="11.6"
        fill={`url(#${lensGradientId})`}
        stroke="#2E323D"
        strokeWidth="0.75"
      />
      <circle cx="32" cy="32" r="15.5" fill={`url(#${amberGlowGradientId})`} />
      <ellipse cx="32" cy="32" rx="20.5" ry="1.15" fill={`url(#${flareGradientId})`} />
      <path
        d="M28.2 24.35C28.2 22.95 29.74 22.1 30.93 22.84L42.15 29.88C43.25 30.57 43.25 32.18 42.15 32.87L30.93 39.91C29.74 40.65 28.2 39.8 28.2 38.4V24.35Z"
        transform="translate(-1.1 0.6)"
        fill={`url(#${playGradientId})`}
      />
    </svg>
  );
}
