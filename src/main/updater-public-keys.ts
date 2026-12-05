/**
 * 客户端内置的 Ed25519 更新清单验签公钥列表（PEM 格式）。
 * 支持同时配置多把公钥以平滑完成密钥轮换；运行 `npm run sign:release -- --keygen` 生成离线私钥后，
 * 将对应公钥填入此数组并随新版客户端发布。
 */
export const EMBEDDED_UPDATER_PUBLIC_KEYS: readonly string[] = [
  '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAX+vsjR05OhWxfcgBxlD+yUUsqhDK+MRMSPKRnkOh8JA=\n-----END PUBLIC KEY-----',
];
