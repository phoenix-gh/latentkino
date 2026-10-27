import type { Asset, AssetVersion, Job, Project } from '../../shared/domain';
import type { ReactNode } from 'react';
import type { ViewProps } from '../../renderer/ui';
import type { AssetEditorState } from './asset-editor-state';
import { AssetImageCreationEditor } from './AssetImageCreationEditor';
import { StandaloneImageCreationEditor } from './StandaloneImageCreationEditor';

type ImageCreationEditing = {
  videoId?: string;
  headerActions?: ReactNode;
  versions: AssetVersion[];
  jobs: Job[];
  onRefresh: () => Promise<void>;
  onStateChange: (state: AssetEditorState) => void;
  onJob: (job: Job) => void;
  onHistory: () => void;
};

export type ImageCreationEditorProps = ViewProps & {
  project: Project;
  asset?: Asset;
  onClose: () => void;
  onStateChange?: (state: AssetEditorState) => void;
  editing?: ImageCreationEditing;
};

/** 已有素材使用数据库最近编辑；独立创作只在明确存入素材时建立素材记录。 */
export function ImageCreationEditor({
  project,
  asset,
  onClose,
  editing,
  onStateChange,
  ...view
}: ImageCreationEditorProps) {
  if (asset && editing) {
    return (
      <AssetImageCreationEditor
        project={project}
        asset={asset}
        onClose={onClose}
        {...editing}
        {...view}
      />
    );
  }
  return (
    <StandaloneImageCreationEditor
      project={project}
      asset={asset}
      onClose={onClose}
      onStateChange={onStateChange}
      {...view}
    />
  );
}
