import { uiText } from '../../renderer/i18n/text';
import { confirmAction } from '../../renderer/dialogs';
import { useEffect, useRef, useState } from 'react';
import { Box, Plug, Server, Workflow } from 'lucide-react';
import { DownloadSourceSettings } from './DownloadSourceSettings';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import type { Project, Settings, Workspace } from '../../shared/domain';
import { NoticeToast } from '../../renderer/NoticeToast';
import type { ViewProps } from '../../renderer/ui';
import { ComfySettings } from '../settings/ComfySettings';
import { WorkflowSettings, type PendingHubWorkflowImport } from '../settings/WorkflowSettings';
import '../settings/settings.css';

const SETTINGS_CATEGORIES = [
  { key: 'comfy', label: '服务连接', icon: Server },
  { key: 'workflow', label: '工作流', icon: Workflow },
  { key: 'plugins', label: '插件源', icon: Plug },
  { key: 'models', label: '模型源', icon: Box },
] as const;

type ComfyPageProps = ViewProps & {
  initialTab?: string;
  pendingHubImport?: PendingHubWorkflowImport;
  onHubImportHandled?: () => void;
  onCloud?: () => void;
  settings: Settings;
  project?: Project;
  workspace?: Workspace;
  setGuard?: (guard: ((next: () => void) => void) | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
};

async function confirmSettingsNavigation(hasUnsavedChanges: boolean) {
  return (
    !hasUnsavedChanges || (await confirmAction(uiText('当前设置有未保存修改，确认离开并放弃吗？')))
  );
}

/** ComfyUI 入口组合工作流与连接模块，并统一处理分类切换和离开页面时的草稿保护。 */
export function ComfyPage({
  initialTab = 'comfy',
  pendingHubImport,
  onHubImportHandled,
  onCloud,
  settings,
  project,
  workspace,
  setGuard,
  onDirtyChange,
  ...view
}: ComfyPageProps) {
  const [selectedTab, setSelectedTab] = useState(() => {
    return SETTINGS_CATEGORIES.some((category) => category.key === initialTab)
      ? initialTab
      : 'comfy';
  });
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const navigationCallbacks = useRef({ setGuard, onDirtyChange });
  navigationCallbacks.current = { setGuard, onDirtyChange };

  useEffect(() => {
    if (pendingHubImport) setSelectedTab('workflow');
  }, [pendingHubImport]);

  // 外壳刷新会传入新回调；保护状态仅随草稿变化更新，避免反复清空父级 dirty。
  useEffect(() => {
    navigationCallbacks.current.onDirtyChange?.(hasUnsavedChanges);
    navigationCallbacks.current.setGuard?.(
      hasUnsavedChanges
        ? async (next) => {
            if (await confirmSettingsNavigation(hasUnsavedChanges)) next();
          }
        : null,
    );
  }, [hasUnsavedChanges]);

  useEffect(() => {
    return () => {
      navigationCallbacks.current.setGuard?.(null);
      navigationCallbacks.current.onDirtyChange?.(false);
    };
  }, []);

  async function changeCategory(nextTab: string) {
    if (nextTab === selectedTab || !(await confirmSettingsNavigation(hasUnsavedChanges))) return;
    setHasUnsavedChanges(false);
    setSelectedTab(nextTab);
    showNotice('');
  }

  function showNotice(message: string) {
    // 连续测试同一连接时消息文本可能相同，仍需重新展示本次操作结果。
    setNotice((current) => ({ message, sequence: current.sequence + 1 }));
  }

  return (
    <section className="settings-page" aria-label={uiText('ComfyUI 模块')}>
      <div className="page-heading settings-page-heading">
        <div>
          <h1>ComfyUI</h1>
          <p>{uiText('管理工作流、服务连接及插件和模型的下载源。')}</p>
        </div>
      </div>
      {/* 移动焦点不代表放弃草稿；仅点击或按 Enter/Space 选择分类时执行一次离开确认。 */}
      <Tabs
        className="settings-shell"
        value={selectedTab}
        orientation="vertical"
        activationMode="manual"
        onValueChange={changeCategory}
      >
        <TabsList className="settings-navigation" aria-label={uiText('ComfyUI 分类')}>
          {SETTINGS_CATEGORIES.map(({ key, label, icon: Icon }) => (
            <TabsTrigger key={key} value={key} aria-label={uiText(label)}>
              <Icon aria-hidden="true" />
              <span>{uiText(label)}</span>
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="settings-content">
          {(['plugins', 'models'] as const).map((tab) => (
            <TabsContent key={tab} value={tab} className="settings-panel">
              <DownloadSourceSettings
                tab={tab}
                settings={settings}
                onNotice={showNotice}
                {...view}
              />
            </TabsContent>
          ))}
          <TabsContent value="comfy" className="settings-panel">
            <ComfySettings settings={settings} onCloud={onCloud} onNotice={showNotice} {...view} />
          </TabsContent>
          <TabsContent value="workflow" className="settings-panel">
            <WorkflowSettings
              settings={settings}
              project={project}
              workspace={workspace}
              pendingHubImport={pendingHubImport}
              onHubImportHandled={onHubImportHandled}
              onNotice={showNotice}
              {...view}
            />
          </TabsContent>
        </div>
      </Tabs>
      <NoticeToast key={notice.sequence} message={notice.message} />
    </section>
  );
}
