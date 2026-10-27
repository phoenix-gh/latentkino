import type { Mode } from '../../shared/domain';

export type PromptValues = Record<string, string | number | boolean | null | undefined>;

export interface PlaceholderDescriptor {
  key: string;
  label: string;
  description: string;
  source: string;
  format: string;
  availability: 'available' | 'unavailable';
  reason?: string;
  exampleValue: string;
  exampleUnavailableReason?: string;
  currentValue?: string;
  missingBehavior: string;
  variants?: string[];
}

export interface TemplateEditorContext {
  operation: string;
  assetType?: 'character' | 'scene' | 'prop';
  generationMode?: Mode;
  allowedVariables: readonly string[];
  exampleValues: PromptValues;
  currentValues?: PromptValues;
  unavailableReason?: string;
  descriptors?: PlaceholderDescriptor[];
}

export interface TemplateEditorPreview {
  text?: string;
  system?: string;
  task?: string;
  values?: PromptValues;
  descriptors?: PlaceholderDescriptor[];
  unavailableReason?: string;
  errors?: string[];
}

export type TemplatePreviewProvider = (request: {
  mode: 'example' | 'current';
  template: string;
}) => Promise<TemplateEditorPreview>;

export interface PromptFragment {
  id: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  name: string;
  content: string;
  tags: string[];
  description: string;
  builtin: boolean;
  deleted?: boolean;
}
