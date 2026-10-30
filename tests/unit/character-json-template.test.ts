import { test, expect } from 'vitest';
import { characterInfoJson } from '../../src/features/prompts/context';
import {
  buildPromptExampleValues,
  buildTemplateEditorContext,
} from '../../src/features/prompts/placeholder-catalog';

test('character JSON placeholder is available in asset templates and renders a valid example', () => {
  const context = buildTemplateEditorContext('asset:character:design', { assetType: 'character' });
  expect(context.allowedVariables).toContain('character_json');
  const values = buildPromptExampleValues('asset:character:design', { assetType: 'character' });
  expect(JSON.parse(String(values.character_json))).toMatchObject({
    name: '小夏',
    type: 'character',
  });
  expect(
    JSON.parse(
      characterInfoJson({ name: 'Girl', type: 'character', brief: '', description: '旧值' }),
    ),
  ).toEqual({ name: 'Girl', type: 'character', brief: '', design: '' });
  expect(characterInfoJson({ name: 'Forest', type: 'scene', description: '树林' })).toBe('null');
});
