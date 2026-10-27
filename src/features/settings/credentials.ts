import { assert, type HeaderConfig } from '../../shared/domain';
import { buildHeaders } from './headers';

export interface SecretStore {
  set(key: string, value: string): void;
  get(key: string): string;
}

export const MASK = '••••••••';

interface ProviderDraftCredentials {
  id?: string;
  apiKey?: string;
  clearKey?: boolean;
}

function headerSecretKey(connectionId: string, headerName: string) {
  return `${connectionId}:header:${headerName.toLowerCase()}`;
}

function isSensitiveHeader(header: HeaderConfig) {
  return header.sensitive ?? /authorization|token|secret|api.?key/i.test(header.name);
}

// 设置只保存占位符；真实凭据仅在发起请求前解析，并保持既有的密钥命名以兼容旧配置。
export class SettingsCredentials {
  constructor(private secrets: SecretStore) {}

  resolveProviderKey(providerId: string) {
    return this.secrets.get(`provider:${providerId}:key`);
  }

  resolveProviderDraftKey(input: ProviderDraftCredentials) {
    if (input.clearKey) return '';
    if (input.apiKey && input.apiKey !== MASK) return input.apiKey;
    return input.id ? this.resolveProviderKey(input.id) : '';
  }

  storeProviderKey(providerId: string, value: string, clear = false) {
    return this.storeSecret(`provider:${providerId}:key`, value, clear);
  }

  resolveDraftHeaders(connectionId: string | undefined, headers: HeaderConfig[]): HeaderConfig[] {
    return headers.map((header) => this.resolveMaskedHeader(connectionId, header));
  }

  validateHeaders(connectionId: string, headers: HeaderConfig[]) {
    buildHeaders(
      {},
      headers.map((header) => {
        if (header.value !== MASK) return header;
        assert(
          header.sensitive !== false,
          'SECRET_REQUIRED',
          '取消隐藏时请重新填写请求头值，避免保存密码占位符。',
        );
        return this.resolveMaskedHeader(connectionId, header);
      }),
    );
  }

  storeHeaders(connectionId: string, headers: HeaderConfig[]): HeaderConfig[] {
    return headers.map((header) => {
      const sensitive = isSensitiveHeader(header);
      return {
        ...header,
        sensitive,
        value: sensitive
          ? this.storeSecret(headerSecretKey(connectionId, header.name), header.value)
          : header.value,
      };
    });
  }

  resolveHeaders(connectionId: string, headers: HeaderConfig[]): HeaderConfig[] {
    return headers.map((header) => {
      const sensitive = isSensitiveHeader(header);
      return {
        ...header,
        sensitive,
        value: sensitive
          ? this.secrets.get(headerSecretKey(connectionId, header.name))
          : header.value,
      };
    });
  }

  private resolveMaskedHeader(connectionId: string | undefined, header: HeaderConfig) {
    if (header.value !== MASK) return header;
    assert(connectionId, 'SECRET_REQUIRED', '请填写请求头密钥。');
    const value = this.secrets.get(headerSecretKey(connectionId, header.name));
    assert(value, 'SECRET_REQUIRED', '请求头名称已改变，请重新填写对应的敏感值。');
    return { ...header, value };
  }

  private storeSecret(key: string, value: string, clear = false) {
    if (clear) this.secrets.set(key, '');
    else if (value && value !== MASK) this.secrets.set(key, value);
    return this.secrets.get(key) ? MASK : '';
  }
}
