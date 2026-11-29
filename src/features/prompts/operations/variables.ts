/**
 * 提示词变量字典：每个占位符的名称、说明、来源与格式只在这里定义一次。
 * 同名变量在不同环节族里的语义差异，用 familyDetails 显式声明，不在调用处按前缀分支。
 */
import type { OperationFamily } from './types';

export type VariableFormat = 'json' | 'number' | 'fixedDecimal' | 'text';

export interface VariableDetail {
  label: string;
  description: string;
  source: string;
}

export interface VariableDefinition extends VariableDetail {
  /** 环节变量清单中的简短标签；环节可单独覆盖。 */
  shortLabel?: string;
  format: VariableFormat;
  /** 含义随环节、资产类型或生成类型变化，编辑器需展示当前适用的变体。 */
  contextual?: true;
  familyDetails?: Partial<Record<OperationFamily, VariableDetail>>;
}

export const VARIABLE_FORMAT_LABELS: Record<VariableFormat, string> = {
  json: 'JSON',
  number: '数值',
  fixedDecimal: '两位小数文字',
  text: '纯文字',
};

export const VARIABLES = {
  context_json: {
    label: '完整任务上下文',
    description:
      '包含当前视频创意、规格、画风、已有脚本、分镜（仅标题、描述、运动、时长与素材名）和项目素材；分镜图片只含当前镜头与参考素材，翻译只含原文与语言。',
    source: '当前视频和所属项目的实际资料',
    shortLabel: '完整任务上下文 JSON',
    format: 'json',
    contextual: true,
    familyDetails: {
      asset: {
        label: '完整资产上下文',
        description:
          '仅包含当前项目背景与当前资产的描述、美术设定和提示词草稿，以及明确传入的视频背景。',
        source: '当前资产与所属项目',
      },
      continuous: {
        label: '持续镜头任务上下文',
        description: '包含生成计划、当前段序号、运动意图、时长、实际 AssetRef 引用和续接来源。',
        source: '当前持续镜头视频与段落',
      },
      adapter: {
        label: '当前段落上下文',
        description:
          '包含脚本、分镜、本段涉及的素材、当前段、前后段摘要与 input_manifest，仅供理解，不重新设计本段。',
        source: '当前视频、当前段及实际输入图片',
      },
    },
  },
  character_json: {
    label: '当前角色信息',
    description:
      '当前资产为角色时提供名称、简述与美术设定（不含图片提示词）；场景和道具为 JSON null。',
    source: '当前正在编辑的资产',
    shortLabel: '角色信息 JSON（当前角色）',
    format: 'json',
    contextual: true,
  },
  reference_assets: {
    label: '实际引用图片',
    description: '当前模式实际选中的引用图片清单，编号与请求一致。',
    source: '当前任务的图片引用',
    shortLabel: '当前引用图片 JSON',
    format: 'json',
    contextual: true,
    familyDetails: {
      continuous: {
        label: '实际图片引用',
        description:
          '当前任务实际选中的 AssetRef 数组，每项含 assetVersionId、role、slot；不是图片编号说明。',
        source: '当前持续镜头段落的引用',
      },
    },
  },
  reference_audios: {
    label: '参考音频',
    description:
      '参考生视频本段带入的角色音色清单，每项含 audio（<Audio N>）、speaker（Sx）、subject（<Subject N>）、角色名、音色描述与语言；工作流不接收参考音频时为空数组。',
    source: '角色默认音色与段落音色设置',
    shortLabel: '参考音频 JSON',
    format: 'json',
    contextual: true,
  },
  first_frame: {
    label: '首帧图片',
    description: 'I2VA/FL2VA 提供实际首帧，其余模式为 JSON null。',
    source: '当前任务的首帧输入',
    shortLabel: '首帧图片 JSON',
    format: 'json',
    contextual: true,
    familyDetails: {
      continuous: {
        label: '实际首帧引用',
        description:
          'I2VA 使用实际首帧 AssetRef（assetVersionId、role、slot），其他模式为 JSON null。',
        source: '当前持续镜头段落的首帧',
      },
    },
  },
  last_frame: {
    label: '尾帧图片',
    description: 'L2VA/FL2VA 提供实际尾帧，其余模式为 JSON null。',
    source: '当前任务的尾帧输入',
    shortLabel: '尾帧图片 JSON',
    format: 'json',
    contextual: true,
  },
  target_seconds: {
    label: '全片目标时长（秒）',
    description:
      '整条视频的目标总时长（数字）；时长设为自动时为空，此时用 target_duration。当前段时长请使用 segment_seconds。',
    source: '视频规格或持续镜头设置',
    shortLabel: '目标时长（秒）',
    format: 'number',
  },
  target_duration: {
    label: '全片目标时长',
    description:
      '整条视频目标时长的文字说明：固定时写成“40 秒”，时长设为自动时写成“不限，按剧情需要决定”。',
    source: '视频规格',
    shortLabel: '目标时长',
    format: 'text',
  },
  video_target_seconds: {
    label: '全片目标时长（秒）',
    description: '全片目标时长，仅作为当前段的背景。',
    source: '视频规格',
    shortLabel: '整条视频目标时长（秒）',
    format: 'number',
  },
  segment_seconds: {
    label: '当前段时长（秒）',
    description: '当前任务实际使用的段落秒数。',
    source: '当前段落与工作流限制',
    shortLabel: '当前段落时长（秒）',
    format: 'number',
  },
  segment_seconds_fixed: {
    label: '当前段时长（两位小数）',
    description: '当前段实际秒数，格式为 5.00。',
    source: '当前段落',
    shortLabel: '当前时长（两位小数）',
    format: 'fixedDecimal',
  },
  composition: {
    label: '构图',
    description:
      '素材所选构图的文字，原样填入，不展开其中的占位符；选择“无”时为空，独占一行时整行删除。',
    source: '素材的构图选择（内置构图或我的构图）',
    format: 'text',
  },
  image_size: {
    label: '出图尺寸',
    description:
      '本次出图选择的比例、朝向与像素尺寸，如“3:2 横幅 · 1536 × 1024”；由模型决定时写“由模型决定”，未选择时为空，独占一行时整行删除。',
    source: '图片创作中选择的图片尺寸',
    format: 'text',
  },
  video_aspect_ratio: {
    label: '视频画幅',
    description: '素材所属视频的画幅，如 16:9；项目级素材为空，独占一行时整行删除。',
    source: '素材所属视频的规格',
    format: 'text',
  },
  asset_design: {
    label: '美术设定',
    description: '已保存或本次预览草稿中的自由文本美术设定。',
    source: '当前资产的美术设定',
    format: 'text',
  },
  asset_description: {
    label: '资产描述',
    description: '用户对当前资产的简单描述和补充要求。',
    source: '当前资产的描述草稿',
    format: 'text',
  },
  asset_prompt: {
    label: '图片提示词',
    description: '当前资产的完整图片提示词草稿。',
    source: '当前资产的提示词',
    format: 'text',
  },
  project_background: {
    label: '项目背景',
    description: '项目描述中的世界观与必要背景。',
    source: '所属项目的描述',
    format: 'text',
  },
  output_requirements: {
    label: '输出格式要求',
    description: '当前操作固定的输出格式约定。',
    source: '当前环节的格式契约',
    shortLabel: '该环节输出格式要求',
    format: 'text',
  },
  project_name: {
    label: '项目名称',
    description: '当前对象所属项目的名称。',
    source: '所属项目',
    shortLabel: '项目名称',
    format: 'text',
  },
  visual_style: {
    label: '视觉风格',
    description: '资产采用项目统一画风；视频采用当前视频与项目的有效画风。',
    source: '项目画风或视频有效画风',
    shortLabel: '当前视频视觉风格',
    format: 'text',
    familyDetails: {
      asset: {
        label: '项目统一画风',
        description: '资产设计与图片提示词统一采用所属项目设置的画风。',
        source: '所属项目的画风设置',
      },
    },
  },
  asset_name: {
    label: '资产名称',
    description: '当前正在编辑的资产名称。',
    source: '当前资产',
    format: 'text',
  },
  asset_scope: {
    label: '素材范围',
    description: '共享素材或本集素材；还没存成素材的图片创作按共享素材处理。',
    source: '当前资产是否属于某一集',
    format: 'text',
  },
  asset_type: {
    label: '资产类型',
    description: 'character 表示角色，scene 表示场景，prop 表示道具。',
    source: '当前资产类型',
    format: 'text',
  },
  video_title: {
    label: '视频名称',
    description: '当前正在制作的视频名称，可作为创作背景或标题。',
    source: '当前视频的名称',
    shortLabel: '视频名称',
    format: 'text',
  },
  brief: {
    label: '创意描述',
    description: '整条视频的创意描述；当前段请使用 shot_description 或 source_description。',
    source: '当前视频的创意描述',
    shortLabel: '创意描述',
    format: 'text',
  },
  video_brief: {
    label: '全片创意',
    description: '完整视频的创意背景，帮助当前段保持叙事连贯。',
    source: '当前视频的创意描述',
    shortLabel: '整条视频创意（背景）',
    format: 'text',
  },
  aspect_ratio: {
    label: '画面比例',
    description: '画面宽高比例，例如 16:9 或 9:16。',
    source: '当前视频规格',
    shortLabel: '视频比例',
    format: 'text',
  },
  width: {
    label: '画面宽度',
    description: '视频画面宽度，单位为像素。',
    source: '当前视频规格的宽度',
    shortLabel: '画面宽度',
    format: 'number',
  },
  height: {
    label: '画面高度',
    description: '视频画面高度，单位为像素。',
    source: '当前视频规格的高度',
    shortLabel: '画面高度',
    format: 'number',
  },
  fps: {
    label: '视频帧率',
    description: '每秒画面帧数，用于理解视频规格。',
    source: '当前视频规格的帧率',
    shortLabel: '视频帧率',
    format: 'number',
  },
  video_spec: {
    label: '视频规格',
    description: '包含画面比例、宽高、帧率与目标秒数的规格对象。',
    source: '当前视频的规格设置',
    shortLabel: '视频规格 JSON',
    format: 'json',
  },
  script: {
    label: '已有故事脚本',
    description: '当前视频已保存的脚本文字；尚无脚本时为空文字。',
    source: '当前视频的故事脚本阶段',
    shortLabel: '已有故事脚本',
    format: 'text',
  },
  storyboard: {
    label: '已有分镜',
    description: '已保存的分镜数组，包含镜头描述、时长与素材名称。',
    source: '当前视频的分镜阶段',
    shortLabel: '已有分镜 JSON',
    format: 'json',
  },
  assets: {
    label: '项目素材资料',
    description:
      '可用资产的名称、类型与简述，用于保持身份、场景与道具一致；段落提示词只含本段引用或分镜点名的素材。',
    source: '当前视频工作区中的素材',
    shortLabel: '项目素材 JSON',
    format: 'json',
  },
  segment: {
    label: '当前段落',
    description: '当前待生成段落的编号、描述、时长、模式和引用清单。',
    source: '当前选中的生成段落',
    shortLabel: '当前段落 JSON',
    format: 'json',
  },
  shot_description: {
    label: '当前镜头描述',
    description: '本次需要呈现的画面和动作描述，避免把全片内容重复写入一段。',
    source: '当前段落的描述或视频创意',
    shortLabel: '当前镜头描述',
    format: 'text',
  },
  generation_mode: {
    label: '生成类型',
    description: '本次实际使用的 T2VA、I2VA、FL2VA、L2VA 或 Reference 类型。',
    source: '当前段落与生成设置',
    shortLabel: '当前生成类型',
    format: 'text',
  },
  mode_requirements: {
    label: '生成类型要求',
    description: '当前生成类型对文字、首尾帧或参考图片的输入约束。',
    source: '工作站内置的生成类型规则',
    shortLabel: '当前类型要求',
    format: 'text',
  },
  h3_format: {
    label: 'H3 输出结构',
    description: '当前 H3 生成类型需要遵循的字段和段落结构。',
    source: '工作站内置的 H3 格式约定',
    shortLabel: 'H3 输出结构',
    format: 'text',
  },
  generation_plan: {
    label: '顺序生成计划',
    description:
      '当前视频已经规划的持续镜头任务数组，每项包含 index、title、description、seconds。',
    source: '当前视频中已纳入计划的段落',
    format: 'json',
  },
  segment_index: {
    label: '当前段序号',
    description: '当前段在视频中的位置，从 1 开始计数。',
    source: '当前段落的排列顺序',
    format: 'number',
  },
  edit_segments: {
    label: '本集视频段清单',
    description:
      '剪辑可用的主线视频段：index（从 1 起）、title、seconds（视频时长）、adopted（是否已有采用的视频）、shots（各镜头的 start、end 秒和文字）。',
    source: '当前视频的段落与分镜段',
    shortLabel: '视频段清单 JSON',
    format: 'json',
  },
  b_roll_designs: {
    label: 'B-roll 设计清单',
    description:
      '剧本里各条【B-roll】标记：index（序号）、kind（类型）、design（一句话设计）、scene（所在场次）、sourceLine（插在这句台词之后）。',
    source: '剧本中的 B-roll 标记',
    shortLabel: 'B-roll 设计清单 JSON',
    format: 'json',
  },
  workflow_limits: {
    label: '工作流时长限制',
    description: '本次工作流的最短、最长和可选时长；未指定工作流时为 JSON null。',
    source: '当前有效视频工作流的时长配置',
    shortLabel: '视频工作流时长限制 JSON',
    format: 'json',
  },
  creative: {
    label: '全片原始创意',
    description: '用户输入的完整视频创意，供计划和当前段理解整体意图。',
    source: '当前视频保存的创意描述',
    format: 'text',
  },
  motion_intent: {
    label: '镜头运动意图',
    description: '全片持续镜头的动作与运镜方向，保持各段运动连续。',
    source: '当前视频的持续镜头运动意图',
    format: 'text',
  },
  adopted_seconds: {
    label: '已采用总时长',
    description: '当前视频各段已采用片段的时长之和，单位为秒。',
    source: '当前视频各段的已采用剪辑范围',
    format: 'number',
  },
  previous_prompt: {
    label: '前段最终提示词',
    description: '续接来源段落当前提交语言的提示词；没有前段时为空文字。',
    source: '当前段续接来源对应的前段',
    format: 'text',
  },
  source_frame: {
    label: '续接来源帧',
    description:
      '包含来源段、结果、素材版本、来源签名与时间点的 FrameSource 对象；没有续接来源时为 JSON null。',
    source: '当前段明确选择的续接来源帧',
    format: 'json',
  },
  subtitle_lines: {
    label: '待翻译字幕',
    description: '按时间排列的字幕数组，每项包含编号 id 和原声台词 text。',
    source: '成片剪辑中本批已识别的台词',
    format: 'json',
  },
  source_prompt: {
    label: '待翻译提示词',
    description: '需要翻译的原始提示词，保留动作、镜头和引用关系。',
    source: '本次翻译操作提交的提示词',
    shortLabel: '待翻译提示词',
    format: 'text',
  },
  source_language: {
    label: '原文语言',
    description: '本次翻译的来源语言，例如中文或英文。',
    source: '当前翻译操作的语言选择',
    shortLabel: '原文语言',
    format: 'text',
  },
  target_language: {
    label: '目标语言',
    description: '本次翻译要输出的语言，例如英文。',
    source: '当前翻译操作的语言选择',
    shortLabel: '目标语言',
    format: 'text',
  },
  workflow_json: {
    label: '工作流内容',
    description: '待分析的 ComfyUI API 工作流，常见凭据字段已隐藏。',
    source: '当前选择的工作流配置',
    shortLabel: '已隐藏常见凭据字段的工作流 JSON',
    format: 'json',
  },
  output_type: {
    label: '工作流输出类型',
    description: '工作流生成 image 图片或 video 视频。',
    source: '当前工作流的输出配置',
    shortLabel: '工作流输出类型',
    format: 'text',
  },
  binding_sources: {
    label: '可绑定参数',
    description: '当前工作站支持绑定到工作流输入的统一参数名称。',
    source: '工作站参数绑定协议',
    shortLabel: '支持的统一参数名称',
    format: 'text',
  },
  storyboard_grid: {
    label: '宫格故事板',
    description:
      '当前分镜段按时间线解析出的格：rows、cols 与 panels（序号、起止秒、画面）；视频请求中另带故事板的图片编号 number，没有宫格时为 JSON null。',
    source: '当前分镜段的动作说明时间线',
    shortLabel: '宫格故事板 JSON',
    format: 'json',
    contextual: true,
  },
  grid_rows: {
    label: '宫格行数',
    description: '宫格故事板的行数，按格数固定排版。',
    source: '当前分镜段的格数',
    format: 'number',
  },
  grid_cols: {
    label: '宫格列数',
    description: '宫格故事板的列数，按格数固定排版。',
    source: '当前分镜段的格数',
    format: 'number',
  },
  panel_count: {
    label: '宫格格数',
    description: '时间线中“00-02s：画面”的行数，每行一格。',
    source: '当前分镜段的动作说明时间线',
    format: 'number',
  },
  storyboard_rules: {
    label: '分镜设计规则',
    description:
      '当前方案“分镜设计”模板的系统提示词（已填好变量，不含整集分镜的输出要求），重写一段镜头时沿用同一套写法。',
    source: '当前视频生效的分镜设计模板',
    format: 'text',
  },
  board_segment: {
    label: '待重写的分镜段',
    description:
      '本段的标题、简述、时长、参考素材名称和现有镜头；简述是用户改过的内容，镜头按它修改。',
    source: '当前分镜段',
    format: 'text',
  },
  neighbor_shots: {
    label: '前后段衔接镜头',
    description: '上一段最后一个镜头和下一段第一个镜头的文字；没有上一段或下一段时写明。',
    source: '相邻的分镜段',
    format: 'text',
  },
  board_outline: {
    label: '全片分镜段概要',
    description: '全片各分镜段当前的标题和简述（制作中的版本，不是剧本），标出正在重写的一段。',
    source: '当前视频的分镜段',
    format: 'text',
  },
  source_description: {
    label: '待改写的中文描述',
    description:
      '两步方式第一步写出（或用户编辑）的本段中文描述；为空时使用镜头描述。适配器据此改写为最终提示词。',
    source: '当前段落的中文描述',
    shortLabel: '待改写的中文描述',
    format: 'text',
  },
  cover_template: {
    label: '封面系列模板',
    description: '本项目封面的固定文字（品牌标题、副标题、等级角标）与画面风格描述。',
    source: '项目的封面系列模板',
    shortLabel: '封面系列模板 JSON',
    format: 'json',
  },
  platform_spec: {
    label: '目标平台规范',
    description: '目标发布平台的画幅、构图留白、标题/简介字数限制与文风要求。',
    source: '封面页当前选择的发布平台',
    shortLabel: '发布平台规范 JSON',
    format: 'json',
  },
  design_preset_prompt: {
    label: '封面设计预设提示词',
    description:
      '用户在封面页选择的封面设计风格预设（可编辑自定义），指导 LLM 撰写完整生图提示词。',
    source: '封面页当前选用的封面设计预设',
    shortLabel: '封面设计预设提示词',
    format: 'text',
  },
  user_instruction: {
    label: '用户补充要求',
    description: '用户在封面页临时输入的风格、构图或文案偏好；未填时为“无”。',
    source: '封面页 AI 策划补充要求输入框',
    shortLabel: '用户补充要求',
    format: 'text',
  },
  cover_headline: {
    label: '本集封面标题',
    description: '封面上当前的本集标题文字（全大写），写视频标题时可参考它的角度。',
    source: '当前视频的封面',
    format: 'text',
  },
  description_guide: {
    label: '系列简介要求',
    description: '封面系列模板里填写的简介要求：频道名、标题格式、固定句子或一段以前的简介范例。',
    source: '项目的封面系列模板',
    format: 'text',
  },
  description_languages: {
    label: '简介语言',
    description: '要写或要翻译成的标题和简介语言，代码加名称，如 en（英语）、ja（日语）。',
    source: '「发布视频」页选的语言',
    format: 'text',
  },
  main_language: {
    label: '原文语言',
    description: '翻译简介时的原文语言（主语言），代码加名称，如 zh-Hans（简体中文）。',
    source: '「发布视频」页的主语言',
    format: 'text',
  },
  main_title: {
    label: '原文标题',
    description: '主语言的发布标题，翻译成其他语言时的原文。',
    source: '当前视频封面里主语言的标题',
    format: 'text',
  },
  main_description: {
    label: '原文简介',
    description: '主语言的视频简介，翻译成其他语言时的原文。',
    source: '当前视频封面里主语言的简介',
    format: 'text',
  },
  episode_characters: {
    label: '本集角色',
    description: '本集可用角色的名称与简述，封面方案只能从这里选出场角色。',
    source: '当前视频工作区中的角色素材',
    shortLabel: '本集角色 JSON',
    format: 'json',
  },
} satisfies Record<string, VariableDefinition>;

export type VariableKey = keyof typeof VARIABLES;

export const VARIABLE_KEYS = Object.keys(VARIABLES) as VariableKey[];

export function isVariableKey(key: string): key is VariableKey {
  return Object.hasOwn(VARIABLES, key);
}

/** 按环节族取变量说明；未声明差异时使用通用说明。 */
export function variableDetail(key: string, family?: OperationFamily): VariableDetail | undefined {
  if (!isVariableKey(key)) return undefined;
  const definition: VariableDefinition = VARIABLES[key];
  return (family && definition.familyDetails?.[family]) || definition;
}
