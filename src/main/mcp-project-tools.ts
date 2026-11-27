/**
 * MCP 工具：项目管理与视频管理（查看、新建、更新、删除）。
 *
 * 名称、说明和参数校验在这里定义，执行转发给后台任务进程的 agent 路由。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  createProjectInputSchema,
  createVideoInputSchema,
  deleteProjectInputSchema,
  deleteVideoInputSchema,
  getProjectInputSchema,
  updateProjectInputSchema,
  updateVideoInputSchema,
} from '../features/agent/project-service';
import { EDITS_CONTENT, READ_ONLY, callAsJson, type StudioToolDependencies } from './mcp-tools';

const DESTRUCTIVE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const;

export function registerProjectTools(server: McpServer, dependencies: StudioToolDependencies) {
  server.registerTool(
    'get_project',
    {
      title: '读取项目详情',
      description:
        '读取单个项目的完整配置：id、revision、名称、简介、统一画风 style、默认创作方案、制作方式、默认画幅与分辨率、是否锁定画幅以及视频数量。修改或删除项目前调用以获取最新 revision。',
      inputSchema: getProjectInputSchema.shape,
      annotations: READ_ONLY,
    },
    (input) => callAsJson(dependencies, 'agent.getProject', input),
  );

  server.registerTool(
    'create_project',
    {
      title: '新建项目',
      description:
        '创建一个新项目，可设置名称、简介、统一画风 style、制作方式（storyboard 故事创作 / free 自由创作）、默认创作方案以及默认画幅/分辨率/帧率/目标时长。返回新建项目的 id 和 revision。',
      inputSchema: createProjectInputSchema.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.createProject', input),
  );

  server.registerTool(
    'update_project',
    {
      title: '更新项目配置',
      description:
        '修改已有项目的名称、简介、画风、默认创作方案（传空字符串恢复默认）、默认画幅/分辨率/帧率、画幅锁定状态，或在项目还没有视频时切换制作方式。expectedRevision 填 get_project 或 list_projects 返回的 revision。',
      inputSchema: updateProjectInputSchema.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.updateProject', input),
  );

  server.registerTool(
    'delete_project',
    {
      title: '删除项目',
      description:
        '彻底删除指定项目及其下全部视频、分镜、素材和专属文件，不可撤销；仅在用户明确要求删除项目时调用。项目下有未完成任务时会被拒绝。expectedRevision 填当前项目的 revision。',
      inputSchema: deleteProjectInputSchema.shape,
      annotations: DESTRUCTIVE,
    },
    (input) => callAsJson(dependencies, 'agent.deleteProject', input),
  );

  server.registerTool(
    'create_video',
    {
      title: '新建视频',
      description:
        '在指定项目下创建一个新视频（集），可设置标题、初始创意 brief、创作方案（留空跟随项目默认）以及画幅/分辨率/帧率/目标时长。制作方式继承所属项目。',
      inputSchema: createVideoInputSchema.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.createVideo', input),
  );

  server.registerTool(
    'update_video',
    {
      title: '更新视频信息与设置',
      description:
        '修改已有视频的标题、创意 brief、创作方案（传空字符串恢复跟随项目默认）、画幅比例、生成分辨率（480p/720p）或本集画风 visualStyle。expectedRevision 填 list_videos 或 get_video_context 返回的 revision。',
      inputSchema: updateVideoInputSchema.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.updateVideo', input),
  );

  server.registerTool(
    'delete_video',
    {
      title: '删除视频',
      description:
        '彻底删除指定视频及其下全部内容和专属文件（保留项目共享素材），不可撤销；仅在用户明确要求删除视频时调用。视频有未完成任务时会被拒绝。expectedRevision 填当前视频的 revision。',
      inputSchema: deleteVideoInputSchema.shape,
      annotations: DESTRUCTIVE,
    },
    (input) => callAsJson(dependencies, 'agent.deleteVideo', input),
  );
}
