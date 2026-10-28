import type { StudioDb } from '../../src/storage/database';
import { PromptOverrideService } from '../../src/features/prompts/overrides';
import { videoTemplatePath } from '../../src/features/prompts/scheme-templates';
import type { PromptPairTemplate } from '../../src/features/prompts/catalog';
import { adapterTemplatePath } from '../../src/features/prompts/adapter-templates';
import type { Mode } from '../../src/shared/domain';

/** 自定义某视频某环节使用的模板（即覆盖该视频方案下的内置文件，ADR-0003）。 */
export function saveVideoTemplate(
  db: StudioDb,
  input: PromptPairTemplate & { videoId: string; operation: string },
) {
  const overrides = new PromptOverrideService(db);
  const path = videoTemplatePath(db, input.videoId, input.operation);
  return overrides.save({
    path,
    systemPrompt: input.systemPrompt,
    taskPrompt: input.taskPrompt,
    expectedRevision: overrides.describe(path).revision,
  });
}

/** 自定义某种写法在某个生成方式下的改写模板；共用 rewrite.md 的写法会影响全部生成方式。 */
export function saveAdapterTemplate(
  db: StudioDb,
  input: PromptPairTemplate & { adapterId: string; mode: Mode },
) {
  const overrides = new PromptOverrideService(db);
  const path = adapterTemplatePath(input.adapterId, input.mode);
  return overrides.save({
    path,
    systemPrompt: input.systemPrompt,
    taskPrompt: input.taskPrompt,
    expectedRevision: overrides.describe(path).revision,
  });
}
