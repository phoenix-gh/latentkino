import { randomUUID } from 'node:crypto';
import { assert } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import type { PromptFragment } from './editor-types';

export class PromptFragmentService {
  constructor(private database: StudioDb) {}

  private ensureBuiltins() {
    const id = 'builtin:fragment:visual-style';
    if (!this.database.get('prompt_fragment', id)) {
      this.database.put(
        'prompt_fragment',
        id,
        {
          name: '项目统一画风',
          content: '整体视觉风格：{{visual_style}}。保持主体造型、材质与光线语言一致。',
          tags: ['画风', '一致性'],
          description: '使用当前项目统一画风，可复制后调整。',
          builtin: true,
        },
        0,
      );
    }
  }

  list(input: { search?: string } = {}): PromptFragment[] {
    this.ensureBuiltins();
    const search = input.search?.trim().toLocaleLowerCase() ?? '';
    return this.database
      .list<PromptFragment>('prompt_fragment')
      .filter(
        (fragment) =>
          !fragment.deleted &&
          (!search ||
            [fragment.name, fragment.description, fragment.content, ...fragment.tags]
              .join('\n')
              .toLocaleLowerCase()
              .includes(search)),
      );
  }

  save(input: {
    id?: string;
    name: string;
    content: string;
    tags?: string[];
    description?: string;
    expectedRevision?: number;
  }): PromptFragment {
    this.ensureBuiltins();
    const existing = input.id
      ? this.database.require<PromptFragment>('prompt_fragment', input.id)
      : undefined;
    assert(!existing?.builtin, 'BUILTIN_READONLY', '内置片段只读，请复制后修改。');
    assert(!existing?.deleted, 'NOT_FOUND', '片段已删除。');
    const name = input.name.trim();
    assert(name.length > 0 && name.length <= 100, 'INVALID_NAME', '片段名称须为 1 至 100 个字符。');
    assert(
      typeof input.content === 'string' && input.content.trim() && input.content.length <= 64_000,
      'INVALID_TEMPLATE',
      '片段正文不能为空，且不超过 64000 个字符。',
    );
    assert(
      !existing || Number.isInteger(input.expectedRevision),
      'INVALID_REVISION',
      '修改片段时需提供当前版本。',
    );
    return this.database.put(
      'prompt_fragment',
      input.id ?? randomUUID(),
      {
        name,
        content: input.content,
        tags: [...new Set((input.tags ?? []).map((tag) => tag.trim()).filter(Boolean))].slice(
          0,
          30,
        ),
        description: (input.description ?? '').slice(0, 2000),
        builtin: false,
      },
      existing ? input.expectedRevision : 0,
    ).data as PromptFragment;
  }

  remove(input: { id: string; expectedRevision: number }): { id: string } {
    const fragment = this.database.require<PromptFragment>('prompt_fragment', input.id);
    assert(!fragment.builtin, 'BUILTIN_READONLY', '内置片段不能删除。');
    assert(Number.isInteger(input.expectedRevision), 'INVALID_REVISION');
    this.database.put(
      'prompt_fragment',
      fragment.id,
      { ...fragment, deleted: true },
      input.expectedRevision,
    );
    return { id: fragment.id };
  }
}
