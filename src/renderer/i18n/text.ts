import {
  formatInterfaceError,
  formatInterfaceText,
  isLanguagePreference,
  resolveInterfaceLanguage,
  type LanguagePreference,
} from '../../shared/i18n/language';

const storageKey = 'mk-studio-interface-language';
const listeners = new Set<() => void>();
function readPreference(): LanguagePreference {
  try {
    const value = localStorage.getItem(storageKey);
    if (isLanguagePreference(value)) return value;
  } catch {
    /* 存储不可用时沿用系统语言。 */
  }
  return 'system';
}

let preference = readPreference();
export const getLanguagePreference = () => preference;
function resolveLanguage() {
  if (typeof window === 'undefined') return resolveInterfaceLanguage(preference, []);
  return resolveInterfaceLanguage(
    preference,
    window.studio?.desktop?.systemLanguages ?? navigator.languages,
  );
}
let language = resolveLanguage();
export const getInterfaceLanguage = () => language;
export function subscribeLanguage(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function applyLanguage() {
  language = resolveLanguage();
  document.documentElement.lang = getInterfaceLanguage() === 'zh' ? 'zh-CN' : 'en';
  window.studio?.desktop?.setInterfaceLanguage?.(getInterfaceLanguage());
  listeners.forEach((listener) => listener());
}
export function setLanguagePreference(value: LanguagePreference) {
  preference = value;
  try {
    localStorage.setItem(storageKey, value);
  } catch {
    /* 当前窗口仍可切换。 */
  }
  applyLanguage();
}
if (typeof window !== 'undefined') {
  applyLanguage();
  window.addEventListener('languagechange', applyLanguage);
  if (import.meta.hot)
    import.meta.hot.dispose(() => window.removeEventListener('languagechange', applyLanguage));
}

export function uiText(source: string, ...values: unknown[]): string {
  return formatInterfaceText(getInterfaceLanguage(), source, values);
}

export function uiError(message: string) {
  return formatInterfaceError(getInterfaceLanguage(), message);
}
