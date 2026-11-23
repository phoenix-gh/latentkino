export const defaultColabTunnelPort = 18188;

export function isColabTunnelPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}
