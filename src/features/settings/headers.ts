import { StudioError, type HeaderConfig } from '../../shared/domain';
export function buildHeaders(defaults: Record<string, string>, custom: HeaderConfig[]): Headers {
  const headers = new Headers(defaults);
  for (const header of custom) {
    if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(header.name) || /[\r\n\0]/.test(header.value))
      throw new StudioError('INVALID_HEADER', '请求头名称或值无效。');
    if (header.enabled) headers.set(header.name, header.value);
  }
  return headers;
}
