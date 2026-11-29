/**
 * 各环节的输出约定。每条约定与对应结果解析器配套，界面说明与实际请求共用同一份文字。
 */
import type { Mode } from '../../../shared/domain';
import type { AssetTemplateStage } from '../../../shared/asset-template';

export const BILINGUAL_JSON = '只返回 JSON 对象，包含 zh、en 两个非空字符串。';

/** 关键帧取动作边界，不能用“刚开始做”把动作进行中的画面当作起始状态。 */
export const KEYFRAME_START_RULE =
  '起始关键帧是本镜头第一个新动作发生前的边界状态：只画出手、举起、移动或闪避之前已经成立的站位、关节姿态、持物位置与重心；不能画成这些动作刚开始或已经进行的姿态。总述中的快速节奏、开场交手、没有铺垫等要求不改变这个取帧位置；前面镜头已经造成的状态应当保留。';
export const KEYFRAME_END_RULE =
  '尾帧画本段最后一个镜头结束时、动作完成后的静态状态，保留已经形成的动作结果，不回退到起始姿态。';

/** 两步方式第一步：只写与模型无关的中文描述，结构与语言交给适配器处理。 */
export const DESCRIPTION_OUTPUT_CONTRACT =
  '只返回中文的本段视频描述正文：写清主体、环境、动作过程、镜头运动、声音与时间安排，只引用实际提供的图片。不写目标模型专用的字段名、结构或英文提示词，不返回 JSON，不添加解释。';

export const STORYBOARD_OUTPUT_CONTRACTS = {
  script: '用中文写一个完整、适合目标时长的简短故事脚本。直接返回脚本正文。',
  storyboardImage:
    BILINGUAL_JSON +
    KEYFRAME_START_RULE +
    '只有 shot.frame 为 end 或 target.kind 为 last_frame 时使用尾帧规则：' +
    KEYFRAME_END_RULE +
    '前后镜头只用于理解衔接，不画进图里。使用所提供的参考图顺序和角色/场景/道具设定，描述构图、景别、人物位置、光线和风格。不画成多格，不改变素材身份。',
  storyboardGrid:
    BILINGUAL_JSON +
    '为当前分镜段编写一张宫格故事板的图片提示词：按给定行列与格数排版，每格对应 storyboard_grid 中的一格并在左上角标序号；黑白铅笔素描、背景简洁、除序号外不写文字；依据参考图顺序保持角色、场景与道具身份。',
  storyboard:
    '只返回 JSON 数组，每项包含 title、description、shots、ambience、transition、seconds、assetNames。description 是本段故事的一两句简述；shots 是镜头数组，每项包含 start、end（秒）、text，声音写进 text 的动作里，从 0 开始首尾相接，最后一个 end 等于 seconds；ambience 是整段持续的环境声。assetNames 只能使用提供的本集素材名称。按叙事分镜，seconds 为本段生成时长（秒）；各段合计按模板要求，模板没有另行规定时接近目标时长，可浮动。每项对应一次视频生成，seconds 不超过 workflow_limits 的 maxSeconds，有 durationOptions 时只取其中的时长。',
  bRoll:
    '只返回 JSON 数组，每项对应一条 B-roll 设计：index（设计序号，与 b_roll_designs 一致）、title、description、shots、seconds、ambience、assetNames，可选 graphic。description 是直接供视频生成使用的一两句独立画面简述，写清实际人物、具体环境、构图和动作，不写画面风格、渲染方式、画质、画幅或角色基础声线；参考主线时必须把所需场景展开为具体画面，不写“以第几段中的背景”“沿用上一段场景”等段落引用，不写插入到哪里、接在哪句台词后或其他剪辑安排。sourceLine 和段落序号仅用于理解上下文与定位，不能作为画面描述。shots 是镜头数组，每项包含 start、end（秒）、text，从 0 开始首尾相接，最后一个 end 等于 seconds，声音写进 text 的动作里；角色说话只写角色名、台词与当下必要的情绪或表达方式，不复述角色基础声线、音色、年龄性别声型或固定语速设定；场景同样写成具体画面，不写段落引用或插入位置。同一 B-roll 段内，首个 shot 写明景别、机位、运镜和构图；后续 shot 与前一 shot 的拍摄方式相同时，只写人物动作、表情和台词，不重复未变的镜头方式，也不写“同上”或“镜头不变”；拍摄方式变化时才补充变化；每个 B-roll 段独立交代首次镜头方式，不跨段省略。ambience 是整段持续的环境声；assetNames 只能使用提供的本集素材名称；graphic 是剪辑时叠加的图文，格式 {"template":"card|corner|title","lines":["第一行","第二行"]}，不需要时省略。seconds 不超过 workflow_limits 的 maxSeconds，有 durationOptions 时只取其中的时长。',
  editNotes:
    '只返回 JSON 数组，每项一个剪辑占位：kind（环节名称，如冷开场）、title（一句话说明这里要什么画面）、hint（给剪辑的提示，取自剧本的动作或台词）、placement（start 放片头、end 放片尾、none 由剪辑决定）、seconds（建议时长）、suggestions（推荐素材 0–3 项，每项 segment（edit_segments 的 index）、start、end，单位秒，在该段视频内）。没有需要剪辑处理的设计时返回 []。',
  storyboardRewrite:
    '只返回 JSON 对象：{"shots":[{"start":0,"end":2,"text":"镜头内容"}],"ambience":"环境声"}。shots 是本段的镜头数组，从 0 开始首尾相接，最后一个 end 等于本段时长，声音写进 text 的动作里；ambience 是整段持续的环境声。不输出标题、简述、时长、衔接和素材名称。',
  assets:
    '只返回 JSON 数组。直接从故事脚本提取需要保持一致的角色、场景和关键道具；无需已有分镜。提供的素材中 scope 为 shared 的是共享库素材，scope 为 episode 的是本集已有素材，本集用到的写成 {"sharedAssetId": 其 id, "name": 原名称, "type": 原类型}，不改名、不改写其设定，同一事物已有素材时不另起新名重写。其余新素材每项包含 name、type(character/scene/prop)、prompt，名称不与已有素材重复；角色（character）使用 brief 描述外貌与用途，不输出 description；场景和道具使用 description，不输出 brief。prompt 为生成参考图的中文提示词，只写素材本身的外观、空间与构图，不写画风、渲染方式、画质和画幅（生成图片时按项目画风自动加上）。',
  translate: '只返回翻译后的提示词正文。',
  coverBrief:
    '只返回 JSON 对象：{"scene":"中文画面描述","characters":["角色名"],"headlines":[{"text":"LEO NEEDS OUT NOW!","emphasis":[3]}]}。characters 最多 3 个，只用本集角色清单里的原名；headlines 3–5 个；emphasis 为需要换强调色的词下标（按空格切分，从 0 开始）。',
  coverDesign:
    '只返回 JSON 对象：{"imagePrompt":"完整可直接发送给 AI 生图模型（GPT-Image / Nano Banana / Seedream 等）的成品海报中文生图提示词：包含画幅与安全区、系列画风、人物动作表情与道具构图、精确用双引号标出的画面文字（含品牌/角标/引题/4-9字大主标题及高亮关键词）、字体配色与光影融合细节","characters":["出场角色名"],"publish":{"title":"严格符合当前平台字数上限的发布标题","description":"严格符合当前平台字数与话题规范的简介正文"},"rationale":"一句话说明本平台设计思路"}。characters 最多 3 个；严格遵守 platform_spec 中的标题与简介字数上限。',
  coverDescription:
    '每种语言一段，段首单独一行写 === 语言代码 ===（如 === en ===），按要写的语言顺序排列；段内第一行只写视频标题，空一行后写简介正文。不返回 JSON，不用代码块，不添加解释或“标题：”之类的标签。',
  coverTranslation:
    '每种语言一段，段首单独一行写 === 语言代码 ===（如 === en ===），按要翻译的语言顺序排列；段内第一行只写视频标题，空一行后写简介正文。不返回 JSON，不用代码块，不添加解释或“标题：”之类的标签。',
  subtitleTranslation:
    '只返回 JSON 数组，每项包含输入的 id（数字）和 text（该句译文）。每个 id 必须恰好出现一次。',
  coverStyle: '只返回中文的画面风格描述正文，一段话，不返回 JSON，不添加解释。',
  workflowBinding:
    '只返回 JSON 对象：bindings 为绑定数组，warnings 为中文提示数组。每项绑定包含 source、nodeId、input，可附带 required、transform、referenceIndex、multiplier、offset、reason。',
} as const;

export const H3_FORMATS: Record<Mode, string> = {
  T2VA: 'integrated_multimodal_description → overall_soundscape → non_diegetic_music',
  I2VA: '首帧对齐指令 → integrated_multimodal_description → overall_soundscape → non_diegetic_music',
  FL2VA:
    '首尾帧对齐指令 → integrated_multimodal_description → overall_soundscape → non_diegetic_music',
  L2VA: '尾帧对齐指令 → integrated_multimodal_description → overall_soundscape → non_diegetic_music',
  Reference:
    'subject_definitions → summary → retention_analysis → detailed_description → overall_soundscape → non_diegetic_music',
};

export const CONTINUOUS_BILINGUAL_JSON =
  '只返回 JSON 对象，包含 zh、en 两个非空字符串，分别为中文理解版本与可直接提交的英文提示词。';

export const CONTINUOUS_OUTPUT_CONTRACTS = {
  'continuous:plan':
    '只返回 JSON 对象：{"segments":[{"title":"段落名称","description":"本段具体画面、动作、运镜及与前后段衔接","seconds":8}]}。至少一个段落，第一段 seconds 必须符合 workflow_limits 的最短、最长及可选时长；第二段起均为 I2VA 首帧续接，seconds 必须符合 continuation_workflow_limits 的限制，不能沿用首段时长。continuation_workflow_limits 为 null 时只能规划一段。有 target_seconds 时所有段落时长之和必须等于该目标。',
  'continuous:idea': '只返回中文的持续画面与运动描述正文。',
  'continuous:image': CONTINUOUS_BILINGUAL_JSON,
  'continuous:first': DESCRIPTION_OUTPUT_CONTRACT,
  'continuous:continue': DESCRIPTION_OUTPUT_CONTRACT,
} as const;

/** 两步方式第二步：适配器改写的输出与原有最终提示词一致，解析器同时兼容纯正文。 */
export const ADAPTER_REWRITE_OUTPUT_CONTRACT = CONTINUOUS_BILINGUAL_JSON;

export const ASSET_STAGE_OUTPUT_CONTRACTS: Record<AssetTemplateStage, string> = {
  design: '直接返回可自由编辑的美术设定正文，不返回 JSON，不添加解释或代码围栏。',
  imagePrompt:
    '直接返回可提交给图片模型的完整提示词正文，不返回 JSON，不添加解释或代码围栏。提示词包含所需画风、主体、展示方式与构图。',
};
