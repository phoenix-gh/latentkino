import type { AssetRef } from '../../shared/domain';
export function resolveKeyframes(references: AssetRef[]) {
  const explicitFirst = references.findIndex((r) => r.role === 'first_frame'),
    explicitLast = references.findIndex((r) => r.role === 'last_frame');
  let first =
    explicitFirst >= 0 ? explicitFirst : references.findIndex((_, i) => i !== explicitLast);
  if (first < 0 && references.length) first = 0;
  let last = explicitLast;
  if (last < 0)
    for (let i = references.length - 1; i >= 0; i--)
      if (i !== first) {
        last = i;
        break;
      }
  if (last < 0 && references.length) last = 0;
  return { first, last };
}
