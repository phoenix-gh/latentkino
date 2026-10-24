import type { StudioApi } from './api';
declare global {
  interface Window {
    studio: StudioApi;
  }
  const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
  const MAIN_WINDOW_VITE_NAME: string;
}
