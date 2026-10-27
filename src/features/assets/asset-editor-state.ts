export type AssetEditorState = {
  dirty: boolean;
  pending: boolean;
  flush?: () => Promise<{ dirty: boolean }>;
};
