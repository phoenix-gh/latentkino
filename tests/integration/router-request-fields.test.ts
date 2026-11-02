/**
 * 可取消的生成接口在路由层登记 requestId，再只把业务需要的字段交给 service。
 * service 使用严格校验，界面以后多传的字段不能让请求被整体拒绝。
 */
import { afterEach, expect, test, vi } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { createRouter } from '../../src/runner/router';
import { AuthoringService } from '../../src/features/authoring/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import { ContinuousAuthoringService } from '../../src/features/continuous/authoring';
import { StoryboardContinuation } from '../../src/features/storyboard/continuation';

afterEach(() => {
  vi.restoreAllMocks();
});

test('图片创作生成只把业务字段交给 service，requestId 和多余字段不会传下去', async () =>
  withContinuousFixture(async (fixture) => {
    const stage = vi
      .spyOn(AuthoringService.prototype, 'generateImageCreationStage')
      .mockResolvedValue({ text: '设定' });
    const app = createRouter(fixture.db, fixture.root, Buffer.alloc(32, 7), () => {});
    const input = {
      projectId: fixture.project.id,
      assetType: 'character' as const,
      name: '小红',
      stage: 'design' as const,
      brief: '黄色雨衣',
      design: '',
      prompt: '',
      templateSelections: { design: 'builtin:asset:character:design' },
      assetId: 'asset-1',
      draftRevision: 2,
    };

    await app.routes.authoring.generateImageCreationStage({
      ...input,
      requestId: 'request-1',
      unexpected: true,
    } as Parameters<typeof app.routes.authoring.generateImageCreationStage>[0]);

    expect(stage).toHaveBeenCalledWith(input);
  }));

test('素材设定、分镜图提示词、续接和分段提示词生成同样只传业务字段', async () =>
  withContinuousFixture(async (fixture) => {
    const assetStage = vi
      .spyOn(AuthoringService.prototype, 'generateAssetStage')
      .mockResolvedValue({} as never);
    const storyboardPrompt = vi
      .spyOn(StoryboardService.prototype, 'generatePrompt')
      .mockResolvedValue({} as never);
    const continuousGenerate = vi
      .spyOn(ContinuousAuthoringService.prototype, 'generate')
      .mockResolvedValue({ applied: true, content: {} });
    const segmentPrompts = vi
      .spyOn(AuthoringService.prototype, 'generatePrompts')
      .mockResolvedValue({} as never);
    const ensure = vi
      .spyOn(StoryboardContinuation.prototype, 'ensure')
      .mockResolvedValue({} as never);
    const app = createRouter(fixture.db, fixture.root, Buffer.alloc(32, 7), () => {});
    const extra = { requestId: 'request-1', unexpected: true };
    const assetInput = {
      videoId: fixture.video.id,
      assetId: 'asset-1',
      stage: 'imagePrompt' as const,
      draftRevision: 3,
    };
    const shotInput = { videoId: fixture.video.id, shotId: 'shot-1', expectedRevision: 4 };
    const continuousInput = {
      videoId: fixture.video.id,
      operation: 'continuous:continue' as const,
      segmentId: 'segment-1',
      workflowId: 'workflow-1',
      step: 'adapt' as const,
    };
    const segmentInput = {
      videoId: fixture.video.id,
      segmentId: 'segment-1',
      step: 'adapt' as const,
      workflowId: 'workflow-1',
      direct: true,
    };

    await app.routes.authoring.generateAssetStage({ ...assetInput, ...extra } as never);
    await app.routes.storyboard.generatePrompt({ ...shotInput, ...extra } as never);
    await app.routes.continuous.generate({ ...continuousInput, ...extra } as never);
    await app.routes.authoring.generatePrompts({ ...segmentInput, ...extra } as never);

    expect(assetStage).toHaveBeenCalledWith(assetInput);
    expect(storyboardPrompt).toHaveBeenCalledWith(shotInput);
    expect(continuousGenerate).toHaveBeenCalledWith(continuousInput);
    expect(segmentPrompts).toHaveBeenCalledWith(segmentInput);
    expect(ensure).toHaveBeenCalledWith({ videoId: fixture.video.id, segmentId: 'segment-1' });
  }));
