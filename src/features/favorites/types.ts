import type { ToolMedia } from '../h3-tool/types';

export type FavoriteKind = 'image' | 'video' | 'audio';
export interface FavoriteReference extends ToolMedia {
  role?: 'first' | 'last';
}
export interface Favorite {
  id: string;
  revision: number;
  createdAt: string;
  name: string;
  kind: FavoriteKind;
  fileId: string;
  sourceKey: string;
  prompt?: string;
  references?: FavoriteReference[];
}
