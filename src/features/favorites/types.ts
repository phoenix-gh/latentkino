export type FavoriteKind = 'image' | 'video' | 'audio';
export interface Favorite {
  id: string;
  revision: number;
  createdAt: string;
  name: string;
  kind: FavoriteKind;
  fileId: string;
  sourceKey: string;
  prompt?: string;
}
