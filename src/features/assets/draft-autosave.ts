import type { AssetDraft, AssetEditableContent } from '../../shared/domain';
import { assetEditableContent } from '../../shared/asset-editing';

type DraftAccess = {
  load: () => Promise<AssetDraft>;
  save: (input: { expectedRevision: number; content: AssetEditableContent }) => Promise<AssetDraft>;
  onSaved?: (draft: AssetDraft) => void;
};

/** 草稿写入始终串行；生成和离开页面等待同一队列，迟到响应不会回填输入框。 */
export class AssetDraftAutosaver {
  private saved?: AssetDraft;
  private content?: AssetEditableContent;
  private initialization?: Promise<AssetDraft>;
  private request?: Promise<AssetDraft>;

  constructor(private access: DraftAccess) {}

  load(): Promise<AssetDraft> {
    if (!this.initialization) {
      this.initialization = this.access.load().then(
        (draft) => {
          this.saved = draft;
          this.content ??= structuredClone(draft.content);
          this.access.onSaved?.(draft);
          return draft;
        },
        (error) => {
          this.initialization = undefined;
          throw error;
        },
      );
    }
    return this.initialization;
  }

  update(content: AssetEditableContent) {
    this.content = structuredClone(assetEditableContent(content));
  }

  flush(): Promise<AssetDraft> {
    if (this.request) return this.request.then(() => this.flush());
    return this.startSave(true);
  }

  saveOnce(): Promise<AssetDraft> {
    if (this.request) return this.request;
    return this.startSave(false);
  }

  private startSave(includeNewEdits: boolean): Promise<AssetDraft> {
    this.request = this.persist(includeNewEdits).finally(() => {
      this.request = undefined;
    });
    return this.request;
  }

  async reload(): Promise<AssetDraft> {
    await this.request;
    const draft = await this.access.load();
    this.saved = draft;
    this.content = structuredClone(draft.content);
    this.initialization = Promise.resolve(draft);
    this.access.onSaved?.(draft);
    return draft;
  }

  private async persist(includeNewEdits: boolean): Promise<AssetDraft> {
    await this.load();
    while (
      JSON.stringify(assetEditableContent(this.content!)) !==
      JSON.stringify(assetEditableContent(this.saved!.content))
    ) {
      const submittedContent = structuredClone(this.content!);
      this.saved = await this.access.save({
        expectedRevision: this.saved!.revision,
        content: submittedContent,
      });
      this.access.onSaved?.(this.saved);
      if (!includeNewEdits) break;
    }
    return this.saved!;
  }
}
