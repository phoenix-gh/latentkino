/**
 * LatentKino 品牌主徽标组件。
 * 直接复用与桌面图标同源的高清透明 PNG，保证顶栏与任务栏、快捷方式视觉完全一致。
 */
import brandMarkImage from './assets/brand-mark.png';

interface BrandMarkProps {
  className?: string;
}

export function BrandMark({ className }: BrandMarkProps) {
  return (
    <img src={brandMarkImage} alt="" aria-hidden="true" draggable={false} className={className} />
  );
}
