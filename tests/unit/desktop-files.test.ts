import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { link, mkdtemp, mkdir, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopFiles } from '../../src/main/desktop-files';

describe('desktop file import and export', () => {
  let root: string;
  let files: DesktopFiles;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'mk-file-dialog-'));
    files = new DesktopFiles();
    await mkdir(join(root, '素材'));
    await writeFile(join(root, 'image.PNG'), 'image');
    await writeFile(join(root, 'notes.txt'), 'notes');
    await writeFile(join(root, 'workflow.json'), '{"nodes":{}}');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('exports only with explicit overwrite consent and never overwrites its source', async () => {
    const source = join(root, 'image.PNG');
    const target = join(root, 'export.png');
    await files.exportFile(source, target, false);
    await writeFile(target, 'existing');
    await expect(files.exportFile(source, target, false)).rejects.toThrow();
    expect(await readFile(target, 'utf8')).toBe('existing');
    await files.exportFile(source, target, true);
    expect(await readFile(target, 'utf8')).toBe('image');
    await expect(files.exportFile(source, source, true)).rejects.toThrow('源文件');
  });

  it('never exports over another path pointing to the same source file', async () => {
    const source = join(root, 'image.PNG');
    const alias = join(root, 'same-source.png');
    await link(source, alias);
    await expect(files.exportFile(source, alias, true)).rejects.toThrow('源文件');
    expect(await readFile(source, 'utf8')).toBe('image');
  });

  it('rejects relative paths, directory targets and missing save parents', async () => {
    const source = join(root, 'image.PNG');
    await expect(files.exportFile(source, 'relative-output.png', true)).rejects.toThrow('完整路径');
    await expect(
      files.exportFile('relative-source.png', join(root, 'output.png'), true),
    ).rejects.toThrow('完整路径');
    await expect(files.exportFile(source, join(root, '素材'), true)).rejects.toThrow('文件');
    await expect(
      files.exportFile(source, join(root, 'missing', 'output.png'), true),
    ).rejects.toThrow();
    expect(await readFile(source, 'utf8')).toBe('image');
  });

  it('only reads JSON files for workflow import', async () => {
    expect(await files.readJson({ path: join(root, 'workflow.json') })).toBe('{"nodes":{}}');
    await expect(files.readJson({ path: join(root, 'notes.txt') })).rejects.toThrow('JSON');
  });

  it('preserves JSON import path, size and regular-file constraints', async () => {
    const uppercase = join(root, 'workflow.JSON');
    await writeFile(uppercase, '{"name":"中文工作流"}');
    expect(await files.readJson({ path: uppercase })).toBe('{"name":"中文工作流"}');
    await expect(files.readJson({ path: 'relative-workflow.json' })).rejects.toThrow('完整路径');
    const directory = join(root, 'folder.json');
    await mkdir(directory);
    await expect(files.readJson({ path: directory })).rejects.toThrow();
    const oversized = join(root, 'oversized.json');
    await writeFile(oversized, '');
    await truncate(oversized, 10 * 1024 * 1024 + 1);
    await expect(files.readJson({ path: oversized })).rejects.toThrow('10 MB');
  });
});
