/**
 * 检查 src/prompts/builtin 下的内置提示词文件：格式正确、环节存在、占位符可用，
 * 避免改错文件后要到实际生成时才发现。
 */
import { describe, expect, test } from 'vitest';
import { BUILTIN_FILES, parseBuiltinFile } from '../../src/features/prompts/builtin-content';
import {
  ADAPTER_REWRITE_OPERATION_KEY,
  getOperation,
  operationVariableKeys,
} from '../../src/features/prompts/operations';
import { validateTemplateText } from '../../src/features/prompts/template-runtime';
import { GENERATION_MODES } from '../../src/shared/generation-modes';
import { readFileSync } from 'node:fs';
import { renderBuiltinPrompts } from '../../scripts/builtin-prompts.mjs';

const MODES = GENERATION_MODES.map(([mode]) => mode as string);

describe('文件格式', () => {
  test('解析元信息、两节正文，并统一 Windows 换行', () => {
    const file = parseBuiltinFile(
      'schemes/demo/script.md',
      '---\r\noperation: script\r\nmodes: [T2VA, I2VA]\r\n---\r\n\r\n## 系统提示词\r\n\r\n第一行\r\n第二行\r\n\r\n## 任务提示词\r\n\r\n{{brief}}\r\n',
    );
    expect(file.meta).toEqual({ operation: 'script', modes: ['T2VA', 'I2VA'] });
    expect(file.template).toEqual({ systemPrompt: '第一行\n第二行', taskPrompt: '{{brief}}' });
  });

  test('图片提示词模板只有一节“## 图片提示词”，正文整体作为提示词', () => {
    const file = parseBuiltinFile(
      'schemes/demo/asset-character-image-prompt.md',
      '---\noperation: asset:character:imagePrompt\n---\n\n## 图片提示词\n\n角色参考图\n\n画风：{{visual_style}}\n',
    );
    expect(file.template).toEqual({
      systemPrompt: '角色参考图\n\n画风：{{visual_style}}',
      taskPrompt: '',
    });
  });

  test.each([
    [
      '图片提示词模板写成两节',
      '---\noperation: asset:scene:imagePrompt\n---\n\n## 系统提示词\n\na\n\n## 任务提示词\n\nb',
    ],
    ['文字环节写成图片提示词', '---\noperation: script\n---\n\n## 图片提示词\n\na'],
    [
      '图片提示词前有多余内容',
      '---\noperation: asset:prop:imagePrompt\n---\n说明\n## 图片提示词\n\na',
    ],
  ])('%s时报错并指出文件', (_label, raw) => {
    expect(() => parseBuiltinFile('schemes/demo/bad.md', raw)).toThrow(/schemes\/demo\/bad\.md/);
  });

  test('只有元信息的文件没有正文', () => {
    expect(parseBuiltinFile('a/_scheme.md', '---\nname: 通用\n---\n').template).toBeUndefined();
  });

  test.each([
    ['缺少元信息', '## 系统提示词\n\na\n\n## 任务提示词\n\nb'],
    ['元信息未闭合', '---\nname: x\n## 系统提示词'],
    ['缺少任务节', '---\nname: x\n---\n\n## 系统提示词\n\na'],
    ['两节顺序颠倒', '---\nname: x\n---\n\n## 任务提示词\n\nb\n\n## 系统提示词\n\na'],
    ['正文前有多余内容', '---\nname: x\n---\n说明\n## 系统提示词\n\na\n\n## 任务提示词\n\nb'],
  ])('%s时报错并指出文件', (_label, raw) => {
    expect(() => parseBuiltinFile('schemes/demo/bad.md', raw)).toThrow(/schemes\/demo\/bad\.md/);
  });
});

test('生成的模块与 Markdown 文件一致（不一致时运行 npm run prompts:build）', () => {
  expect(readFileSync('src/prompts/builtin/files.generated.ts', 'utf8')).toBe(
    renderBuiltinPrompts(),
  );
});

describe('内置文件内容', () => {
  test('方案与工具模板中的镜头时间统一写成两位秒数，如 00-02s、02-03.5s', () => {
    // 剧本的“[00-02s] 名称”、分镜 motionIntent 的“00-02s：画面”共用这一种写法（ADR-0004）；
    // 模型适配器里的 00:00.000 是目标模型自己的格式，不在此列。
    const timeRange = /\d+(?:\.\d+)?\s*[-–~]\s*\d+(?:\.\d+)?\s*s\b/g;
    const canonical = /^\d{2}(?:\.\d)?-\d{2}(?:\.\d)?s$/;
    const files = BUILTIN_FILES.filter(
      (file) =>
        file.template && (file.path.startsWith('schemes/') || file.path.startsWith('tools/')),
    );
    for (const file of files) {
      const text = `${file.template!.systemPrompt}\n${file.template!.taskPrompt}`;
      for (const [range] of text.matchAll(timeRange))
        expect(range, `${file.path} 的时间写法`).toMatch(canonical);
      expect(text, `${file.path} 应给出具体时间示例`).not.toMatch(/\[起止秒数\]|\[镜头序号\]/);
    }
  });

  test('方案与工具中的每个模板都对应已登记的环节，占位符可用', () => {
    const templated = BUILTIN_FILES.filter(
      (file) => file.template && !file.path.startsWith('adapters/'),
    );
    expect(templated.length).toBeGreaterThan(0);
    for (const file of templated) {
      const operation = String(file.meta.operation ?? '');
      expect(getOperation(operation), `${file.path} 的 operation`).toBeDefined();
      const variables = operationVariableKeys(operation);
      expect(() => validateTemplateText(file.template!.systemPrompt, variables)).not.toThrow();
      expect(() => validateTemplateText(file.template!.taskPrompt, variables)).not.toThrow();
    }
  });

  test('适配器目录只包含说明、共用改写模板或按生成类型命名的模板', () => {
    const variables = operationVariableKeys(ADAPTER_REWRITE_OPERATION_KEY);
    for (const file of BUILTIN_FILES.filter((entry) => entry.path.startsWith('adapters/'))) {
      const name = file.path.split('/').at(-1)!.replace(/\.md$/, '');
      expect(['_adapter', 'rewrite', ...MODES], file.path).toContain(name);
      if (name === '_adapter') continue;
      expect(file.template, file.path).toBeDefined();
      validateTemplateText(file.template!.systemPrompt, variables);
      validateTemplateText(file.template!.taskPrompt, variables);
    }
  });

  test('通用与广告方案提供宫格故事板模板，并使用格数与行列占位符', () => {
    for (const directory of ['schemes/general', 'schemes/ad']) {
      const file = BUILTIN_FILES.find((item) => item.path === `${directory}/storyboard-grid.md`);
      expect(file?.meta.operation).toBe('storyboardGrid');
      const text = `${file?.template?.systemPrompt}\n${file?.template?.taskPrompt}`;
      for (const placeholder of ['storyboard_grid', 'grid_rows', 'grid_cols', 'panel_count'])
        expect(text).toContain(`{{${placeholder}}}`);
    }
    expect(operationVariableKeys(ADAPTER_REWRITE_OPERATION_KEY)).toContain('storyboard_grid');
  });

  test('内置构图是一段纯文字，编号与目录、类型对应，方案默认构图都存在', () => {
    const compositions = BUILTIN_FILES.filter((file) => file.path.startsWith('compositions/'));
    expect(compositions.length).toBeGreaterThan(0);
    for (const file of compositions) {
      const [, assetType, name] = file.path.replace(/\.md$/, '').split('/');
      expect(file.meta.id, file.path).toBe(`builtin:composition:${assetType}:${name}`);
      expect(file.meta.assetType, file.path).toBe(assetType);
      expect(file.template, file.path).toBeUndefined();
      expect(file.text, file.path).toBeTruthy();
    }
    const ids = new Set(compositions.map((file) => file.meta.id));
    for (const scheme of BUILTIN_FILES.filter((file) => file.path.endsWith('/_scheme.md'))) {
      for (const assetType of ['character', 'scene', 'prop']) {
        const id = scheme.meta[`${assetType}Composition`];
        if (id) expect(ids, `${scheme.path} ${assetType}`).toContain(id);
      }
    }
  });

  test('图片提示词模板只有一份并引用构图，构图占位符只用于图片提示词环节', () => {
    const imagePrompts = BUILTIN_FILES.filter((file) =>
      String(file.meta.operation ?? '').endsWith(':imagePrompt'),
    );
    expect(imagePrompts.length).toBeGreaterThan(0);
    for (const file of imagePrompts) {
      expect(String(file.meta.template).split(':'), file.path).toHaveLength(4);
      expect(`${file.template?.systemPrompt}\n${file.template?.taskPrompt}`, file.path).toContain(
        '{{composition}}',
      );
    }
    expect(operationVariableKeys('asset:character:imagePrompt')).toContain('composition');
    expect(operationVariableKeys('asset:character:design')).not.toContain('composition');
    expect(() =>
      validateTemplateText('{{composition}}', operationVariableKeys('script')),
    ).toThrow();
  });

  test('每个方案目录都有 _scheme.md', () => {
    const schemeDirectories = new Set(
      BUILTIN_FILES.filter((file) => file.path.startsWith('schemes/')).map((file) =>
        file.path.split('/').slice(0, 2).join('/'),
      ),
    );
    for (const directory of schemeDirectories) {
      expect(BUILTIN_FILES.map((file) => file.path)).toContain(`${directory}/_scheme.md`);
    }
  });
});

test('分镜规划模板按结构化镜头输出，不再写 motionIntent 时间线', () => {
  const storyboards = BUILTIN_FILES.filter((file) => file.path.endsWith('/storyboard.md'));
  expect(storyboards.length).toBeGreaterThanOrEqual(4);
  for (const file of storyboards) {
    const text = JSON.stringify(file.template);
    expect(text, file.path).toContain('shots');
    expect(text, file.path).not.toContain('motionIntent');
    // 声音写进镜头文字，整段环境声单独一个字段。
    expect(text, file.path).not.toContain('sfx');
    expect(text, file.path).toContain('ambience');
  }
  const contract = getOperation('storyboard')?.outputContract ?? '';
  expect(contract).toContain('shots');
  expect(contract).not.toContain('motionIntent');
  expect(contract).not.toContain('sfx');
  expect(contract).toContain('ambience');
});

test('素材提取不把画风写进素材的 prompt，画风在生成图片时由图片模板加上', () => {
  const extractions = BUILTIN_FILES.filter((file) => file.path.endsWith('/assets.md'));
  expect(extractions.length).toBeGreaterThanOrEqual(4);
  for (const file of extractions) {
    const text = JSON.stringify(file.template);
    expect(text, file.path).not.toContain('{{visual_style}}');
  }
  const contract = getOperation('assets')?.outputContract ?? '';
  expect(contract).toContain('不写画风');
});

test('内置模板的举例不取自正在测试的作品，避免模型照搬', () => {
  // 测试用的作品里的角色、道具和地点；举例用中性的说法或“某某”。
  const testedWorkTerms = [
    '栗栗',
    '大嘴',
    '浣熊',
    '松果',
    '断崖',
    '崖边',
    '林间出口',
    '鳄鱼',
    '树根',
    // 英语情景剧试做的第一集：一家四口给妈妈做生日蛋糕。
    // Max、Sam 会误命中 MiniMax、Sample 这类词，不列入。
    'Lily',
    'Emma',
    '蛋糕',
    '食谱',
    'pinch',
    '面粉',
    '烤箱',
    '料理岛',
    '泡打粉',
    '恐龙',
    '发夹',
    '开衫',
    '缺牙',
    '雀斑',
  ];
  for (const file of BUILTIN_FILES) {
    const text = JSON.stringify(file);
    for (const term of testedWorkTerms) expect(text, `${file.path}: ${term}`).not.toContain(term);
  }
});

test('冒险连续剧：伪装角色写真身，结尾揭示要写明露出来的是什么', () => {
  const file = (path: string) =>
    JSON.stringify(BUILTIN_FILES.find((item) => item.path.endsWith(path))!.template);
  expect(file('adventure-serial/assets.md')).toContain('写它的真身');
  expect(file('adventure-serial/asset-character-design.md')).toContain('写它的真身');
  expect(file('adventure-serial/script.md')).toContain('写明露出来的是什么');
});

test('系列角色先设计后写剧本：提取素材只挑系列角色，没有的才新建，新建的只写外形和尺寸', () => {
  const file = (path: string) =>
    JSON.stringify(BUILTIN_FILES.find((item) => item.path.endsWith(path))!.template);
  for (const scheme of ['adventure-serial', 'anime-series']) {
    const assets = file(`${scheme}/assets.md`);
    expect(assets, scheme).toContain('没有的才新建');
    expect(assets, scheme).toContain('新建条目只写外形和尺寸，不写招牌能力和性格');
    expect(assets, scheme).not.toContain('一句话性格');
    // 角色设定按素材范围区分：共享库里的系列角色写全套，本集配角只写外形。
    const design = file(`${scheme}/asset-character-design.md`);
    expect(design, scheme).toContain('{{asset_scope}}');
    expect(design, scheme).toContain('素材范围是“本集素材”');
    expect(design, scheme).not.toContain('这两项写“无”');
  }
});

test('英语情景剧：剧本用英文台词嵌入目标表达，分镜一镜一人说话、台词写原文并按语速给时长', () => {
  const file = (path: string) =>
    JSON.stringify(BUILTIN_FILES.find((item) => item.path.endsWith(path))!.template);
  const script = file('english-sitcom/script.md');
  expect(script).toContain('目标表达');
  expect(script).toContain('台词用英文');
  expect(script).toContain('词汇卡');
  const storyboard = file('english-sitcom/storyboard.md');
  expect(storyboard).toContain('一个镜头只有一个人说话');
  expect(storyboard).toContain('台词原文照抄');
  expect(storyboard).toContain('每秒约 2 个英文单词');
  expect(storyboard).toContain('不出现字幕');
  // 角色固有的声音由改写环节从角色特点和参考音色带上，分镜台词前不再重复声音描述。
  expect(storyboard).toContain('不写角色固有的声音');
  expect(storyboard).not.toContain('慈祥的老年女声');
  // 角色设定只写看得见的部分，性格和声音写在角色特点里，不进入出图提示词。
  const design = file('english-sitcom/asset-character-design.md');
  expect(design).toContain('锁定特征');
  expect(design).not.toContain('声音：');
  expect(design).not.toContain('性格：');
});

test('英语情景剧按行业分工：剧本按场景写、不定镜头和时长，分镜负责拆镜头并照抄台词', () => {
  const file = (path: string) =>
    JSON.stringify(BUILTIN_FILES.find((item) => item.path.endsWith(path))!.template);
  const script = file('english-sitcom/script.md');
  // 剧本：场景标题、动作、角色名和台词；景别、机位、时长留给分镜。
  expect(script).toContain('场景标题');
  expect(script).toContain('不写景别');
  expect(script).not.toMatch(/\[\d{2}-\d{2}s\]/);
  const storyboard = file('english-sitcom/storyboard.md');
  // 分镜：拆镜头、定景别和时长，标明对应剧本第几场，台词和剧情不改。
  expect(storyboard).toContain('把剧本的每一场拆成镜头');
  expect(storyboard).toContain('对应剧本第几场');
  expect(storyboard).toContain('不改剧情和台词');
});

test('英语情景剧剧本优先用已有场景，剧情需要时可以写新地点和客串角色，由素材方案补建', () => {
  const script = JSON.stringify(
    BUILTIN_FILES.find((item) => item.path.endsWith('english-sitcom/script.md'))!.template,
  );
  expect(script).toContain('优先使用已有场景');
  expect(script).toContain('剧情需要时可以写新地点');
  expect(script).toContain('素材方案');
  expect(script).not.toContain('名称与已有场景素材一致');
  expect(script).not.toContain('本集需要新角色时只加一个');
});

test('视频改写模板从角色特点（traits）取角色的尺寸与表演信息，不再读简述', () => {
  for (const path of [
    'adapters/generic-video/rewrite.md',
    'adapters/minimax-h3/rewrite.md',
    'adapters/minimax-h3/Reference.md',
  ]) {
    const text = JSON.stringify(BUILTIN_FILES.find((item) => item.path === path)!.template);
    expect(text, path).toContain('角色特点（traits）');
    expect(text, path).not.toContain('该素材简述写明的尺寸');
  }
});

test('视频提示词改写和翻译保留台词原文，不把英文台词译成中文', () => {
  const file = (path: string) =>
    JSON.stringify(BUILTIN_FILES.find((item) => item.path === path)!.template);
  expect(file('adapters/generic-video/rewrite.md')).toContain('引号里的台词保留原文');
  expect(file('tools/translate.md')).toContain('引号里的台词保留原文');
});

test('原创只指不照搬现有作品，真实动物照实写物种，描述里不写“原创”', () => {
  const paths = [
    'adventure-serial/assets.md',
    'adventure-serial/asset-character-design.md',
    'anime-series/assets.md',
    'anime-series/asset-character-design.md',
  ];
  for (const path of paths) {
    const text = JSON.stringify(BUILTIN_FILES.find((item) => item.path.endsWith(path))!.template);
    expect(text, path).toContain('真实动物照实写物种');
    expect(text, path).toContain('描述里不写“原创”');
  }
});

test('分镜规划只在开场镜头交代站位，后面的镜头只写发生的事', () => {
  const storyboards = BUILTIN_FILES.filter((file) => file.path.endsWith('/storyboard.md'));
  for (const file of storyboards) {
    const text = JSON.stringify(file.template);
    expect(text, file.path).not.toContain('入场的一侧留出空间');
    expect(text, file.path).not.toContain('谁在哪里');
    expect(text, file.path).toContain('不再重复');
    // 开场镜头只写画面里看得见的，不再用“镜头外”交代画外站位。
    expect(text, file.path).not.toContain('镜头外');
    // 景别只写名称和运镜，不写“全身入画”“占画面高度几分之一”这类构图说明。
    expect(text, file.path).not.toContain('画面高度的四分之一');
    expect(text, file.path).not.toContain('景别能装下所有角色');
  }
  const keyframes = BUILTIN_FILES.filter((file) => file.path.endsWith('/storyboard-image.md'));
  for (const file of keyframes) {
    expect(JSON.stringify(file.template), file.path).not.toContain('shot.previous');
  }
});

test('分镜规划不写顺理成章的事，开场时已经在动的角色不先摆静止站位', () => {
  const storyboards = BUILTIN_FILES.filter(
    (file) => file.path.startsWith('schemes/') && file.path.endsWith('/storyboard.md'),
  );
  expect(storyboards.length).toBeGreaterThan(0);
  for (const file of storyboards) {
    expect(JSON.stringify(file.template), file.path).toContain('自然会发生的事不写');
  }
  const adventure = JSON.stringify(
    BUILTIN_FILES.find((item) => item.path.endsWith('adventure-serial/storyboard.md'))!.template,
  );
  expect(adventure).toContain('开场时角色已经在动');
  expect(adventure).toContain('没有脸朝方向的形态不写朝向');
  expect(adventure).not.toContain('还保持这个形态');
});

test('冒险连续剧按场次分段，一场太长才在场内的停顿处断开', () => {
  const text = JSON.stringify(
    BUILTIN_FILES.find((item) => item.path.endsWith('adventure-serial/storyboard.md'))!.template,
  );
  expect(text).not.toContain('换地点就开新的一段');
  expect(text).not.toContain('每段装到接近单次生成上限再开下一段');
  expect(text).toContain('一场戏放进一个分镜段');
  expect(text).toContain('不同的场不拼进同一段');
  expect(text).toContain('在场内断开');
  expect(text).toContain('结尾的揭示和角色到达那里的镜头放在同一段');
  expect(text).toContain('段内换了地点的镜头');
});

test('分镜模板不要求写“停住”“定住”：动作做完自然停在结果姿态，只有结尾需要时写定格', () => {
  const adventure = JSON.stringify(
    BUILTIN_FILES.find((item) => item.path.endsWith('adventure-serial/storyboard.md'))!.template,
  );
  expect(adventure).not.toContain('→ 停住');
  expect(adventure).not.toContain('然后停住');
  expect(adventure).not.toContain('并停住');
  expect(adventure).not.toContain('保持结束姿态');
  const storyboards = BUILTIN_FILES.filter(
    (file) => file.path.startsWith('schemes/') && file.path.endsWith('/storyboard.md'),
  );
  for (const file of storyboards)
    expect(JSON.stringify(file.template), file.path).toContain('不写“停住”“定住”');
});

test('字幕翻译模板带入本集角色并要求角色名保持原文不音译', () => {
  const file = BUILTIN_FILES.find((item) => item.path === 'tools/subtitle-translation.md')!;
  expect(file.template?.systemPrompt).toContain('保持原文写法，不音译');
  expect(file.template?.taskPrompt).toContain('{{episode_characters}}');
  expect(operationVariableKeys('subtitleTranslation')).toContain('episode_characters');
});
