import type { VariableKey } from './variables';

/** 环节族决定变量语义差异与默认来源规则，不代表界面分组。 */
export type OperationFamily = 'storyboard' | 'continuous' | 'asset' | 'tool' | 'adapter';

/** 环节产出的内容类型；后续模型适配据此判断是否需要改写，本期只记录。 */
export type OperationProduces = 'text' | 'imageDescription' | 'videoDescription';

export interface PromptPairTemplate {
  systemPrompt: string;
  taskPrompt: string;
}

/** 变量名与该环节变量清单中显示的简短标签。 */
export type OperationVariable = readonly [key: VariableKey, shortLabel: string];

export interface OperationDefinition {
  key: string;
  label: string;
  family: OperationFamily;
  produces: OperationProduces;
  variables: readonly OperationVariable[];
  /** 与结果解析器配套的输出约定，通过 {{output_requirements}} 进入请求。 */
  outputContract: string;
  /** 代码内置的默认模板；资产环节的默认模板由资产模板库提供。 */
  defaults?: PromptPairTemplate;
}
