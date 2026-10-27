import type { Plugin } from 'vite';

export const BUILTIN_DIRECTORY: string;
export const GENERATED_FILE: string;
export function renderBuiltinPrompts(projectRoot?: string): string;
export function generateBuiltinPrompts(projectRoot?: string): boolean;
export function builtinPromptsPlugin(projectRoot?: string): Plugin;
