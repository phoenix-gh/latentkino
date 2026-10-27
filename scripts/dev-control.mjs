import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDevelopmentSession, requestDevelopmentControl } from './development/session.mjs';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const projectRoot = resolve(process.env.MK_STUDIO_DEV_PROJECT_ROOT ?? repositoryRoot);
const sessionDirectory = resolve(
  process.env.MK_STUDIO_DEV_SESSION_DIR ?? join(projectRoot, '.cache', 'development'),
);
const action = process.argv[2] ?? 'status';

try {
  if (!['status', 'restart', 'stop'].includes(action))
    throw new Error('开发命令只能是 status、restart 或 stop。');
  const session = await readDevelopmentSession(sessionDirectory);
  if (!session) throw new Error('当前没有受管开发会话，请先运行 npm start。');
  if (resolve(session.projectRoot) !== projectRoot) throw new Error('开发会话不属于当前项目。');
  const result = await requestDevelopmentControl(session, action);
  if (action === 'status') console.log(JSON.stringify(result, null, 2));
  else if (action === 'restart')
    console.log('已请求完整重启开发环境；如有未保存内容，请在应用中确认。取消会保留当前应用。');
  else console.log('已请求正常退出开发环境；如有未保存内容，请在应用中确认。');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
