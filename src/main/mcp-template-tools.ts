/**
 * MCP 工具：创作方案与提示词模板。
 *
 * 方案决定“项目 → 视频”制作流程各环节（剧本、分镜、素材、分镜图等）使用的模板。
 * 外部 agent 可以读取全部方案作为范例，复制出新方案后修改其中的模板；内置方案只读。
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { EDITS_CONTENT, READ_ONLY, callAsJson, type StudioToolDependencies } from './mcp-tools';

export function registerTemplateTools(server: McpServer, dependencies: StudioToolDependencies) {
  server.registerTool(
    'list_schemes',
    {
      title: '创作方案列表',
      description:
        '列出全部创作方案（内置和自定义）。方案决定项目制作流程中剧本、分镜、素材方案、分镜图、素材设计等环节使用的提示词模板。custom 为 true 的方案可以修改。',
      annotations: READ_ONLY,
    },
    () => callAsJson(dependencies, 'agent.listSchemes'),
  );

  server.registerTool(
    'get_scheme',
    {
      title: '方案详情',
      description:
        '查看一个方案实际使用的全部模板：每个环节的 operation、名称、模板 path，是否继承自“通用”方案，是否已修改；以及素材模板列表。用 get_template 读取具体内容。editable 为 true 时可以修改。',
      inputSchema: { schemeId: z.string().describe('list_schemes 返回的方案 id') },
      annotations: READ_ONLY,
    },
    (input) => callAsJson(dependencies, 'agent.getScheme', input),
  );

  server.registerTool(
    'get_template',
    {
      title: '读取模板',
      description:
        '读取一份模板：当前的系统提示词和任务提示词、默认内容、revision、可用占位符（只能使用列出的 {{占位符}}）和输出格式约定。需要固定返回结构的环节，模板中要保留 {{output_requirements}}。',
      inputSchema: { path: z.string().describe('get_scheme 返回的模板 path') },
      annotations: READ_ONLY,
    },
    (input) => callAsJson(dependencies, 'agent.getTemplate', input),
  );

  server.registerTool(
    'preview_template',
    {
      title: '预览模板',
      description:
        '用示例值渲染模板文字，返回实际发送给文字模型的 system 和 task。保存前用它检查占位符是否可用、内容是否通顺；占位符错误会直接报出。',
      inputSchema: {
        path: z.string().describe('模板 path，决定可用占位符'),
        systemPrompt: z.string(),
        taskPrompt: z.string(),
      },
      annotations: READ_ONLY,
    },
    (input) => callAsJson(dependencies, 'agent.previewTemplate', input),
  );

  server.registerTool(
    'create_scheme',
    {
      title: '新建创作方案',
      description:
        '从已有方案复制出一个新的自定义方案（复制来源当前生效的全部模板），返回新方案的详情，其中的模板 path 可直接用 save_template 修改。新方案的说明沿用来源，建议随后用 update_scheme_info 改成新方案的定位。',
      inputSchema: {
        name: z.string().min(1).max(80).describe('方案名称，不能与已有方案重名'),
        sourceSchemeId: z.string().describe('复制来源的方案 id，不确定时用通用方案'),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.createScheme', input),
  );

  server.registerTool(
    'save_template',
    {
      title: '保存模板',
      description:
        '保存自定义方案中某个环节的模板。expectedRevision 使用 get_template 返回的 revision；保存成功后 revision 会变化，再次保存前重新读取。只能修改自定义方案的模板。需要固定返回结构的环节如果缺少 {{output_requirements}}，会自动补在任务提示词末尾。',
      inputSchema: {
        path: z.string().describe('自定义方案中的模板 path'),
        systemPrompt: z.string(),
        taskPrompt: z.string(),
        expectedRevision: z.number().int().min(0).describe('get_template 返回的 revision'),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.saveTemplate', input),
  );

  server.registerTool(
    'update_scheme_info',
    {
      title: '修改方案信息',
      description:
        '修改自定义方案的名称或说明（说明最多 500 字，会显示在方案选择处）。expectedRevision 使用 list_schemes 或 get_scheme 返回的 revision。',
      inputSchema: {
        schemeId: z.string(),
        name: z.string().optional().describe('新名称，不改时不传'),
        description: z.string().optional().describe('新说明，不改时不传'),
        expectedRevision: z.number().int().min(0),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.updateSchemeInfo', input),
  );
}
