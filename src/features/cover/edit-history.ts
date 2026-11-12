/**
 * 封面页的撤销/重做历史：保存每一步修改之前的内容快照。
 *
 * 连续的同类修改（如在同一个输入框里打字、一次拖动中的每一帧）合并为一步：
 * 与上一次修改同类且间隔不超过 MERGE_MS 时不另记快照。拖动开始、撤销和重做都会打断合并。
 */
const MERGE_MS = 1000;
const LIMIT = 100;

export class EditHistory<T> {
  private past: T[] = [];
  private future: T[] = [];
  private last: { group: string; at: number } | undefined;

  get canUndo() {
    return this.past.length > 0;
  }

  get canRedo() {
    return this.future.length > 0;
  }

  /** 记下修改前的内容。group 标识修改的类别，now 为毫秒时间。 */
  record(before: T, group: string, now: number) {
    const merge = !!this.last && this.last.group === group && now - this.last.at <= MERGE_MS;
    this.last = { group, at: now };
    if (merge) return;
    this.past = [...this.past.slice(-(LIMIT - 1)), before];
    this.future = [];
  }

  /** 清空撤销与重做：系列层面的操作之后，旧快照与模板对不上，不能再回到它们。 */
  clear() {
    this.past = [];
    this.future = [];
    this.last = undefined;
  }

  /** 之后的修改另起一步，不与之前的合并。 */
  breakGroup() {
    this.last = undefined;
  }

  /** 撤销：返回上一步的内容；current 进入重做栈。没有可撤销的步骤时返回 undefined。 */
  undo(current: T): T | undefined {
    const previous = this.past.at(-1);
    if (previous === undefined) return undefined;
    this.past = this.past.slice(0, -1);
    this.future = [current, ...this.future];
    this.last = undefined;
    return previous;
  }

  /** 重做：返回下一步的内容；current 回到撤销栈。 */
  redo(current: T): T | undefined {
    const next = this.future[0];
    if (next === undefined) return undefined;
    this.future = this.future.slice(1);
    this.past = [...this.past, current];
    this.last = undefined;
    return next;
  }
}
