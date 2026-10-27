import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { AssetTemplateService } from '../../src/features/prompts/asset-template-service';
import { AssetDraftService } from '../../src/features/assets/draft-service';
import type { LlmClient } from '../../src/features/authoring/llm-client';
import type { AssetTemplateVersion } from '../../src/shared/asset-template';
import type { Asset, Project } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

function setupAuthoring(fixture: Fixture, generate: LlmClient['generate']) {
  const settings = new SettingsService(fixture.db, fixture.root, {
    get: () => '',
    set: () => {},
  });
  const provider = settings.saveProvider({
    name: '图片文字模型服务',
    baseUrl: 'http://127.0.0.1:1/v1',
    headers: [],
    enabled: true,
    models: [
      { id: 'selected-text', name: '项目文字模型', model: 'selected-text', timeoutMs: 1000 },
      { id: 'unused-text', name: '其他模型', model: 'unused-text', timeoutMs: 1000 },
    ],
  });
  const project = fixture.projects.save({
    ...fixture.db.require<Project>('project', fixture.project.id),
    description: '森林小镇的童话世界',
    style: '项目统一水彩',
    defaultModelRef: { providerId: provider.id, modelId: 'selected-text' },
  });
  const authoring = new AuthoringService(fixture.db, fixture.projects, settings, {
    generate,
  } as LlmClient);
  return { authoring, project };
}

function businessRecords(fixture: Fixture) {
  return Object.fromEntries(
    [
      'asset',
      'asset_draft',
      'asset_authoring_record',
      'asset_version',
      'job',
      'image_creation',
    ].map((kind) => [kind, fixture.db.list(kind)]),
  );
}

test('unsaved image creation uses both existing template stages without creating or editing assets', async () =>
  withContinuousFixture(async (fixture) => {
    const requests: string[] = [];
    const { authoring, project } = setupAuthoring(fixture, async (provider, model, messages) => {
      expect(provider.name).toBe('图片文字模型服务');
      expect(model.id).toBe('selected-text');
      requests.push(JSON.stringify(messages));
      return '水彩画面中的黄色雨衣女孩，左手拿着一把红伞。';
    });
    const before = businessRecords(fixture);
    const design = await authoring.generateImageCreationStage({
      projectId: project.id,
      assetType: 'character',
      name: '小雨',
      stage: 'design',
      brief: '黄色雨衣的女孩拿红伞',
    });
    expect(design).toEqual({
      text: '水彩画面中的黄色雨衣女孩，左手拿着一把红伞。',
      templateVersionId: 'builtin:asset:character:design:v1',
    });
    expect(requests[0]).toContain('黄色雨衣的女孩拿红伞');
    expect(requests[0]).toContain('项目统一水彩');
    expect(requests[0]).toContain('森林小镇的童话世界');
    expect(requests[0]).toContain('小雨');
    const prompt = await authoring.generateImageCreationStage({
      projectId: project.id,
      assetType: 'character',
      name: '小雨',
      stage: 'imagePrompt',
      brief: '黄色雨衣的女孩拿红伞',
      design: design.text,
    });
    expect(prompt).toMatchObject({
      templateVersionId: 'builtin:asset:character:imagePrompt:v1',
      promptFormat: 'complete',
    });
    expect(requests).toHaveLength(1);
    expect(prompt.text).toContain(design.text);
    expect(prompt.text).toContain('黄色雨衣的女孩拿红伞');
    expect(prompt.text).toContain('项目统一水彩');
    expect(prompt.text).toContain('小雨');
    expect(prompt.text).toContain('全身三视图');
    expect(prompt.text).not.toContain('你是图片提示词作者');
    expect(prompt.text).not.toContain('不返回 JSON');
    expect(businessRecords(fixture)).toEqual(before);
  }));

test('unsaved image stages respect explicit template versions and the project stage default', async () =>
  withContinuousFixture(async (fixture) => {
    const requests: string[] = [];
    const { authoring, project } = setupAuthoring(fixture, async (_provider, _model, messages) => {
      requests.push(JSON.stringify(messages));
      return '由选定模板编写的文字';
    });
    const templates = new AssetTemplateService(fixture.db);
    const designTemplate = templates.create({
      name: '专用道具扩写',
      description: '',
      assetType: 'prop',
      stage: 'design',
      systemPrompt: '按道具扩写模板编写。',
      taskPrompt: '{{asset_name}}：{{asset_description}}；{{visual_style}}',
    });
    const imageTemplate = templates.create({
      name: '项目道具图片',
      description: '',
      assetType: 'prop',
      stage: 'imagePrompt',
      systemPrompt: '按项目图片模板编写。{{output_requirements}}',
      taskPrompt: '{{asset_design}}；已有正文：{{asset_prompt}}',
    });
    const updatedProject = templates.setProjectDefault({
      projectId: project.id,
      expectedRevision: project.revision,
      assetType: 'prop',
      stage: 'imagePrompt',
      versionId: imageTemplate.versions[0].id,
    });
    const design = await authoring.generateImageCreationStage({
      projectId: updatedProject.id,
      assetType: 'prop',
      name: '红信封',
      stage: 'design',
      brief: '带红色封蜡的旧信封',
      templateSelections: { design: designTemplate.versions[0].id },
    });
    expect(design.templateVersionId).toBe(designTemplate.versions[0].id);
    expect(requests[0]).toContain('按道具扩写模板编写');
    expect(requests[0]).toContain('带红色封蜡的旧信封');
    const prompt = await authoring.generateImageCreationStage({
      projectId: updatedProject.id,
      assetType: 'prop',
      name: '红信封',
      stage: 'imagePrompt',
      design: '红封蜡和泛黄纸张',
      prompt: '用户已有的提示词',
    });
    expect(prompt.templateVersionId).toBe(imageTemplate.versions[0].id);
    expect(requests).toHaveLength(1);
    expect(prompt.text).toBe(
      '按项目图片模板编写。\n\n红封蜡和泛黄纸张；已有正文：用户已有的提示词',
    );
    expect(fixture.db.list('asset')).toHaveLength(0);
  }));

test('image stage validation rejects empty source text and invalid context before calling the model', async () =>
  withContinuousFixture(async (fixture) => {
    let calls = 0;
    const { authoring, project } = setupAuthoring(fixture, async () => {
      calls += 1;
      return '不应生成的文字';
    });
    await expect(
      authoring.generateImageCreationStage({
        projectId: project.id,
        assetType: 'scene',
        name: '小屋',
        stage: 'design',
        brief: '   ',
      }),
    ).rejects.toMatchObject({ code: 'EMPTY_ASSET_DESCRIPTION' });
    await expect(
      authoring.generateImageCreationStage({
        projectId: project.id,
        assetType: 'scene',
        name: '小屋',
        stage: 'imagePrompt',
        design: '',
      }),
    ).rejects.toMatchObject({ code: 'ASSET_DESIGN_REQUIRED' });
    await expect(
      authoring.generateImageCreationStage({
        projectId: project.id,
        assetType: 'scene',
        name: '小屋',
        stage: 'design',
        brief: '树林中的木屋',
        draftRevision: 0,
      }),
    ).rejects.toMatchObject({ code: 'ASSET_REQUIRED' });
    expect(calls).toBe(0);
    expect(fixture.db.list('asset')).toHaveLength(0);
  }));

test('image stages reject an asset from another project or a stale draft before calling the model', async () =>
  withContinuousFixture(async (fixture) => {
    let calls = 0;
    const { authoring, project } = setupAuthoring(fixture, async () => {
      calls += 1;
      return '不应生成的文字';
    });
    const otherProject = fixture.projects.create({ name: '另一个项目' });
    const asset = fixture.assets.create({
      projectId: project.id,
      type: 'prop',
      name: '信封',
      description: '旧信封',
      design: '正式设定',
    });
    const drafts = new AssetDraftService(fixture.db);
    const initial = drafts.get({ assetId: asset.id });
    drafts.save({ assetId: asset.id, expectedRevision: 0, content: initial.content });
    await expect(
      authoring.generateImageCreationStage({
        projectId: otherProject.id,
        assetId: asset.id,
        assetType: 'prop',
        name: '信封',
        stage: 'design',
        brief: '旧信封',
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_MISMATCH' });
    await expect(
      authoring.generateImageCreationStage({
        projectId: project.id,
        assetId: asset.id,
        draftRevision: 0,
        assetType: 'prop',
        name: '信封',
        stage: 'design',
        brief: '旧信封',
      }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(calls).toBe(0);
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
  }));

test('image stages can read an existing last edit without saving the returned text', async () =>
  withContinuousFixture(async (fixture) => {
    const requests: string[] = [];
    const { authoring, project } = setupAuthoring(fixture, async (_provider, _model, messages) => {
      requests.push(JSON.stringify(messages));
      return '由草稿画面描述编写的完整图片提示词';
    });
    const asset = fixture.assets.create({
      projectId: project.id,
      type: 'scene',
      name: '正式小屋',
      description: '正式简单描述',
      design: '正式画面描述',
      prompt: '正式图片提示词',
    });
    const drafts = new AssetDraftService(fixture.db);
    const initial = drafts.get({ assetId: asset.id });
    const draft = drafts.save({
      assetId: asset.id,
      expectedRevision: 0,
      content: {
        ...initial.content,
        name: '草稿小屋',
        description: '草稿中的林间小屋',
        design: '草稿画面描述，保留原来的木门和青苔。',
        prompt: '草稿原有提示词',
      },
    });
    const before = businessRecords(fixture);
    const result = await authoring.generateImageCreationStage({
      projectId: project.id,
      assetId: asset.id,
      draftRevision: draft.revision,
      assetType: 'scene',
      name: '草稿小屋',
      stage: 'imagePrompt',
    });
    expect(result.promptFormat).toBe('complete');
    expect(requests).toHaveLength(0);
    expect(result.text).toContain('草稿中的林间小屋');
    expect(result.text).toContain('草稿画面描述，保留原来的木门和青苔。');
    expect(result.text).not.toContain('正式画面描述');
    expect(businessRecords(fixture)).toEqual(before);
  }));

test.each(['project', 'asset', 'draft'] as const)(
  'late image-stage results reject changed %s revisions without overwriting the new content',
  async (changedRecord) =>
    withContinuousFixture(async (fixture) => {
      const { authoring, project } = setupAuthoring(fixture, async () => {
        if (changedRecord === 'project') {
          fixture.projects.save({ ...project, style: '模型请求期间改为油画' });
        } else if (changedRecord === 'asset') {
          fixture.assets.save({ ...asset, design: '请求期间修改的正式设定' });
        } else {
          drafts.save({
            assetId: asset.id,
            expectedRevision: draft.revision,
            content: { ...draft.content, design: '请求期间修改的草稿设定' },
          });
        }
        return '较晚返回的正文';
      });
      const asset = fixture.assets.create({
        projectId: project.id,
        type: 'character',
        name: '小雨',
        brief: '黄雨衣女孩',
        design: '正式设定',
      });
      const drafts = new AssetDraftService(fixture.db);
      const initial = drafts.get({ assetId: asset.id });
      const draft = drafts.save({
        assetId: asset.id,
        expectedRevision: 0,
        content: initial.content,
      });
      await expect(
        authoring.generateImageCreationStage({
          projectId: project.id,
          assetId: asset.id,
          draftRevision: draft.revision,
          assetType: 'character',
          name: '小雨',
          stage: 'design',
          brief: '黄雨衣女孩',
        }),
      ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
      expect(fixture.db.list('asset_authoring_record')).toHaveLength(0);
      expect(fixture.db.list('job')).toHaveLength(0);
      expect(fixture.db.list('image_creation')).toHaveLength(0);
      expect(fixture.db.require<Asset>('asset', asset.id).design).toBe(
        changedRecord === 'asset' ? '请求期间修改的正式设定' : '正式设定',
      );
      expect(drafts.get({ assetId: asset.id }).content.design).toBe(
        changedRecord === 'draft' ? '请求期间修改的草稿设定' : '正式设定',
      );
    }),
);

test.each([
  ['empty', '', 'EMPTY_GENERATION'],
  ['whitespace', ' \n ', 'EMPTY_GENERATION'],
  ['oversized', '字'.repeat(64001), 'GENERATION_TOO_LARGE'],
])('image stages reject %s model text', async (_label, text, code) =>
  withContinuousFixture(async (fixture) => {
    const { authoring, project } = setupAuthoring(fixture, async () => text);
    const before = businessRecords(fixture);
    await expect(
      authoring.generateImageCreationStage({
        projectId: project.id,
        assetType: 'scene',
        name: '林间小屋',
        stage: 'design',
        brief: '一座静静立在树林中的小木屋。',
      }),
    ).rejects.toMatchObject({ code });
    expect(businessRecords(fixture)).toEqual(before);
  }),
);

test('image prompt assembly works without any configured text model and never calls the LLM', async () =>
  withContinuousFixture(async (fixture) => {
    const project = fixture.projects.save({ ...fixture.project, style: '统一水彩画风' });
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    let calls = 0;
    const authoring = new AuthoringService(fixture.db, fixture.projects, settings, {
      generate: async () => {
        calls += 1;
        throw new Error('图片模板组装不应调用文字模型。');
      },
    } as unknown as LlmClient);
    const before = businessRecords(fixture);
    const result = await authoring.generateImageCreationStage({
      projectId: project.id,
      assetType: 'scene',
      name: '林间小屋',
      stage: 'imagePrompt',
      brief: '森林深处的旧木屋',
      design: '木门半开，石阶上长满青苔，清晨的光从右侧照入。',
    });
    expect(result).toMatchObject({
      promptFormat: 'complete',
      templateVersionId: 'builtin:asset:scene:imagePrompt:v1',
    });
    expect(result.text).toContain('森林深处的旧木屋');
    expect(result.text).toContain('木门半开，石阶上长满青苔');
    expect(result.text).toContain('统一水彩画风');
    expect(result.text).not.toContain('你是图片提示词作者');
    expect(result.text).not.toContain('不返回 JSON');
    expect(calls).toBe(0);
    expect(businessRecords(fixture)).toEqual(before);
  }));

test('image assembly rejects empty or oversized templates without using the text model', async () =>
  withContinuousFixture(async (fixture) => {
    let calls = 0;
    const { authoring, project } = setupAuthoring(fixture, async () => {
      calls += 1;
      return '不应调用文字模型';
    });
    const templates = new AssetTemplateService(fixture.db);
    const empty = templates.create({
      name: '空正文图片模板',
      description: '',
      assetType: 'scene',
      stage: 'imagePrompt',
      systemPrompt: '{{output_requirements}}',
      taskPrompt: '{{asset_prompt}}',
    });
    await expect(
      authoring.generateImageCreationStage({
        projectId: project.id,
        assetType: 'scene',
        name: '木屋',
        stage: 'imagePrompt',
        design: '森林中的木屋',
        prompt: '',
        templateSelections: { imagePrompt: empty.versions[0].id },
      }),
    ).rejects.toMatchObject({ code: 'EMPTY_PROMPT' });
    await expect(
      authoring.generateImageCreationStage({
        projectId: project.id,
        assetType: 'scene',
        name: '木屋',
        stage: 'imagePrompt',
        design: '字'.repeat(64001),
      }),
    ).rejects.toMatchObject({ code: 'GENERATION_TOO_LARGE' });
    expect(calls).toBe(0);
    expect(fixture.db.list('asset')).toHaveLength(0);
  }));

test('builtin image template updates append a version while fixed historical versions keep their text', async () =>
  withContinuousFixture(async (fixture) => {
    const { authoring, project } = setupAuthoring(fixture, async () => {
      throw new Error('图片模板组装不应调用文字模型。');
    });
    const templates = new AssetTemplateService(fixture.db);
    const current = templates.resolve({
      projectId: project.id,
      assetType: 'scene',
      stage: 'imagePrompt',
    });
    const historical = fixture.db.put(
      'asset_template_version',
      current.version.id,
      {
        ...current.version,
        systemPrompt: '旧版固定的场景要求。{{output_requirements}}',
        taskPrompt: '{{asset_design}}',
      },
      current.version.revision,
    ).data;
    const result = await authoring.generateImageCreationStage({
      projectId: project.id,
      assetType: 'scene',
      name: '木屋',
      stage: 'imagePrompt',
      design: '森林中的木屋',
      templateSelections: { imagePrompt: historical.id },
    });
    expect(result.text).toBe('旧版固定的场景要求。\n\n森林中的木屋');
    expect(result.templateVersionId).toBe(historical.id);
    expect(
      fixture.db.require<AssetTemplateVersion>('asset_template_version', historical.id),
    ).toEqual(historical);
    const latest = templates.resolve({
      projectId: project.id,
      assetType: 'scene',
      stage: 'imagePrompt',
    });
    expect(latest.version.id).not.toBe(historical.id);
    expect(latest.version.version).toBe(historical.version + 1);
    expect(latest.version.systemPrompt).not.toContain('旧版固定的场景要求');
    expect(latest.version.systemPrompt).not.toContain('你是图片提示词作者');
  }));
