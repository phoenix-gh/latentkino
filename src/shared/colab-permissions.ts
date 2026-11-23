import { StudioError } from './domain';

export const COLAB_RUNTIME_SCOPE = 'https://www.googleapis.com/auth/colaboratory';
export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export function colabPermissionError() {
  return new StudioError(
    'COLAB_PERMISSION_REQUIRED',
    '当前授权缺少 Colab 运行时管理权限。请点击「重新授权」，在 Google 同意页勾选 Colab 权限后继续。',
  );
}

/** Google 允许只授予部分权限；只读权限不能用于开关机。 */
export function checkColabGrant(scope: string | undefined) {
  if (scope !== undefined && !scope.split(/\s+/).includes(COLAB_RUNTIME_SCOPE))
    throw colabPermissionError();
}
