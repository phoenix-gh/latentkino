import { expect, test } from 'vitest';
import {
  descriptionToDocument,
  documentToDescription,
  promptWithReferenceLabels,
  referenceMentionChoices,
  removeReferenceMention,
} from '../../src/features/assets/reference-description';

test('image mention tags round trip with multiline text and turn into readable prompt references', () => {
  const description = '第一行 @[参考图1](ref-123)\n第二行';
  const document = descriptionToDocument(description);
  expect(documentToDescription(document)).toBe(description);
  expect(promptWithReferenceLabels(description)).toBe('第一行 @参考图1\n第二行');
});

test('legacy filenames are displayed and submitted as numbered image references', () => {
  const references = [
    {
      id: 'ref-1',
      name: 'first.png',
      fileId: 'file-1',
      projectId: 'project',
      revision: 0,
      createdAt: '',
      updatedAt: '',
    },
    {
      id: 'ref-2',
      name: 'second.png',
      fileId: 'file-2',
      projectId: 'project',
      revision: 0,
      createdAt: '',
      updatedAt: '',
    },
  ];
  const description = '@[first.png](ref-1) 与 @[second.png](ref-2)';
  expect(
    documentToDescription(descriptionToDocument(description, referenceMentionChoices(references))),
  ).toBe('@[图1](ref-1) 与 @[图2](ref-2)');
  expect(promptWithReferenceLabels(description, references)).toContain('@图1 与 @图2');
  const remaining = removeReferenceMention(description, 'ref-1');
  expect(
    documentToDescription(
      descriptionToDocument(remaining, referenceMentionChoices(references.slice(1))),
    ),
  ).toBe(' 与 @[图1](ref-2)');
});
