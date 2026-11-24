import { useSyncExternalStore } from 'react';
import { getInterfaceLanguage, subscribeLanguage } from './text';
export const useInterfaceLanguage = () =>
  useSyncExternalStore(subscribeLanguage, getInterfaceLanguage);
