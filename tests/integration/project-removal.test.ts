import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';

/** 在媒体目录下登记一个文件，返回文件记录和磁盘路径。 */
async function storedFile(f: { root: string; assets: { media: any } }, name: string) {
  const source = join(f.root, name);
  writeFileSync(source, 'media-' + name);
  const file = await f.assets.media.importFile(source);
  return { file, path: join(file.root, file.relativePath) };
}

test('删除项目会删掉项目下的全部记录、派生缓存和不再被引用的媒体文件', async () =>
  withContinuousFixture(async (f) => {
    const other = f.projects.create({ name: '保留项目' });
    const asset = f.assets.create({
      projectId: f.project.id,
      type: 'scene',
      name: '场景',
      description: '',
    });
    const own = await storedFile(f, 'own.png');
    const thumbnail = await storedFile(f, 'thumb.jpg');
    const shared = await storedFile(f, 'shared.png');
    f.db.put(
      'asset_version',
      'own-version',
      { assetId: asset.id, projectId: f.project.id, fileId: own.file.id },
      0,
      asset.id,
    );
    f.db.put(
      'asset_version',
      'shared-version',
      { assetId: asset.id, projectId: f.project.id, fileId: shared.file.id },
      0,
      asset.id,
    );
    // 缩略图记录不挂在项目下，按源文件 id 命名，指向自己的缩略图文件。
    f.db.put('thumbnail', 'thumbnail-' + own.file.id, { fileId: thumbnail.file.id });
    // 另一个项目也在用的文件不能删。
    f.db.put(
      'reference_image',
      'other-reference',
      { projectId: other.id, fileId: shared.file.id },
      0,
      other.id,
    );
    f.projects.rememberOpened(f.project.id);

    const project = f.db.require<{ revision: number }>('project', f.project.id);
    const result = await f.projects.removeProject({
      projectId: f.project.id,
      expectedRevision: project.revision,
    });

    expect(result.failedFiles).toEqual([]);
    expect(f.projects.list().map((item) => item.id)).toEqual([other.id]);
    expect(f.db.get('video', f.video.id)).toBeUndefined();
    expect(f.db.get('asset', asset.id)).toBeUndefined();
    expect(f.db.get('asset_version', 'own-version')).toBeUndefined();
    expect(f.db.get('thumbnail', 'thumbnail-' + own.file.id)).toBeUndefined();
    expect(f.db.get('file', own.file.id)).toBeUndefined();
    expect(f.db.get('file', thumbnail.file.id)).toBeUndefined();
    expect(existsSync(own.path)).toBe(false);
    expect(existsSync(thumbnail.path)).toBe(false);
    expect(f.db.get('file', shared.file.id)).toBeTruthy();
    expect(existsSync(shared.path)).toBe(true);
    expect(f.db.get('reference_image', 'other-reference')).toBeTruthy();
    expect(f.projects.lastOpened().projectId).toBeUndefined();
  }));

test('项目里还有任务在运行或版本已过期时拒绝删除，内容保持不变', async () =>
  withContinuousFixture(async (f) => {
    const project = f.db.require<{ revision: number }>('project', f.project.id);
    await expect(
      f.projects.removeProject({ projectId: f.project.id, expectedRevision: 0 }),
    ).rejects.toThrow(/更新/);
    const job = f.db.put(
      'job',
      'running-job',
      { projectId: f.project.id, videoId: f.video.id, status: 'running' },
      0,
      f.video.id,
    ).data;
    await expect(
      f.projects.removeProject({ projectId: f.project.id, expectedRevision: project.revision }),
    ).rejects.toThrow(/任务/);
    expect(f.db.get('video', f.video.id)).toBeTruthy();
    f.db.put('job', job.id, { ...job, status: 'succeeded' }, job.revision);
    await f.projects.removeProject({
      projectId: f.project.id,
      expectedRevision: project.revision,
    });
    expect(f.db.get('job', job.id)).toBeUndefined();
  }));
