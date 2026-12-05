import { uiText } from '../../renderer/i18n/text';
import { confirmAction } from '../../renderer/dialogs';
import { useEffect, useRef, useState } from 'react';
import {
  BrainCircuit,
  AudioLines,
  Bot,
  Captions,
  HardDrive,
  Image,
  Info,
  MessageSquareText,
  Palette,
  UserRound,
  Video,
} from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import type { Settings } from '../../shared/domain';
import { NoticeToast } from '../../renderer/NoticeToast';
import type { ViewProps } from '../../renderer/ui';
import { PromptSettings } from '../prompts/PromptSettings';
import { StylePresets } from '../styles/StylePresets';
import { MediaStorageSettings } from './MediaStorageSettings';
import { SubtitleModelSettings } from './SubtitleModelSettings';
import { ProviderSettings } from './ProviderSettings';
import { SettingsSectionHeading } from './SettingsSectionHeading';
import { ImageGenerationSettings } from './ImageGenerationSettings';
import { GenerationDefaults } from './GenerationDefaults';
import { H3PromptSettings } from './H3PromptSettings';
import { SpeechGenerationSettings } from './SpeechGenerationSettings';
import { AgentConnectionSettings } from './AgentConnectionSettings';
import { AboutUpdateSettings } from './AboutUpdateSettings';
import { AccountSettings } from './AccountSettings';
import './settings.css';

const SETTINGS_CATEGORIES = [
  { key: 'account', label: '账号与订阅', icon: UserRound },
  { key: 'llm', label: 'LLM 提供商', icon: BrainCircuit },
  { key: 'images', label: '图片生成', icon: Image },
  { key: 'videos', label: '视频生成', icon: Video },
  { key: 'speech', label: '语音生成', icon: AudioLines },
  { key: 'prompts', label: '提示词模板', icon: MessageSquareText },
  { key: 'styles', label: '视频风格', icon: Palette },
  { key: 'subtitles', label: '字幕识别', icon: Captions },
  { key: 'storage', label: '存储', icon: HardDrive },
  { key: 'agent', label: '外部 Agent', icon: Bot },
  { key: 'about', label: '关于与更新', icon: Info },
] as const;

type SettingsPageProps = ViewProps & {
  initialTab?: string;
  settings: Settings;
  setGuard?: (guard: ((next: () => void) => void) | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
};

async function confirmSettingsNavigation(hasUnsavedChanges: boolean) {
  return (
    !hasUnsavedChanges || (await confirmAction(uiText('当前设置有未保存修改，确认离开并放弃吗？')))
  );
}

/** 设置入口只组合配置模块，并统一处理分类切换和离开页面时的草稿保护。 */
export function SettingsPage({
  initialTab = 'llm',
  settings,
  setGuard,
  onDirtyChange,
  ...view
}: SettingsPageProps) {
  const [selectedTab, setSelectedTab] = useState(() => {
    if (initialTab === 'h3') return 'prompts';
    return SETTINGS_CATEGORIES.some((category) => category.key === initialTab) ? initialTab : 'llm';
  });
  useEffect(() => {
    const resolved =
      initialTab === 'h3'
        ? 'prompts'
        : SETTINGS_CATEGORIES.some((category) => category.key === initialTab)
          ? initialTab
          : 'llm';
    setSelectedTab(resolved);
  }, [initialTab]);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const navigationCallbacks = useRef({ setGuard, onDirtyChange });
  navigationCallbacks.current = { setGuard, onDirtyChange };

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
    <section className="settings-page" aria-label={uiText('应用设置')}>
      <div className="page-heading settings-page-heading">
        <div>
          <h1>{uiText('设置')}</h1>
          <p>{uiText('配置模型、生成默认、提示词、视频风格与存储。')}</p>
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
        <TabsList className="settings-navigation" aria-label={uiText('设置分类')}>
          {SETTINGS_CATEGORIES.map(({ key, label, icon: Icon }) => (
            <TabsTrigger key={key} value={key} aria-label={uiText(label)}>
              <Icon aria-hidden="true" />
              <span>{uiText(label)}</span>
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="settings-content">
          <TabsContent value="account" className="settings-panel">
            <AccountSettings onNotice={showNotice} />
          </TabsContent>
          <TabsContent value="llm" className="settings-panel">
            <ProviderSettings settings={settings} onNotice={showNotice} {...view} />
          </TabsContent>
          <TabsContent value="images" className="settings-panel">
            <ImageGenerationSettings
              settings={settings}
              onDirtyChange={setHasUnsavedChanges}
              onNotice={showNotice}
              {...view}
            />
          </TabsContent>
          <TabsContent value="videos" className="settings-panel">
            <SettingsSectionHeading
              title={uiText('视频生成')}
              description={uiText('设置视频模型与工作流的默认使用方式。')}
            />
            <GenerationDefaults
              settings={settings}
              onDirtyChange={setHasUnsavedChanges}
              {...view}
            />
            <H3PromptSettings settings={settings} onNotice={showNotice} {...view} />
          </TabsContent>
          <TabsContent value="speech" className="settings-panel">
            <SpeechGenerationSettings settings={settings} onNotice={showNotice} {...view} />
          </TabsContent>
          <TabsContent value="prompts" className="settings-panel settings-prompt-panel">
            <SettingsSectionHeading
              title={uiText('提示词模板')}
              description={uiText('管理创作方案、模型适配与各环节的编写规则。')}
            />
            <PromptSettings onDirtyChange={setHasUnsavedChanges} {...view} />
          </TabsContent>
          <TabsContent value="styles" className="settings-panel">
            <StylePresets
              presets={settings.stylePresets ?? []}
              onDirtyChange={setHasUnsavedChanges}
              {...view}
            />
          </TabsContent>
          <TabsContent value="subtitles" className="settings-panel">
            <SubtitleModelSettings settings={settings} onNotice={showNotice} {...view} />
          </TabsContent>
          <TabsContent value="storage" className="settings-panel">
            <MediaStorageSettings mediaRoot={settings.mediaRoot} onNotice={showNotice} {...view} />
          </TabsContent>
          <TabsContent value="agent" className="settings-panel">
            <AgentConnectionSettings onNotice={showNotice} {...view} />
          </TabsContent>
          <TabsContent value="about" className="settings-panel">
            <AboutUpdateSettings onNotice={showNotice} />
          </TabsContent>
        </div>
      </Tabs>
      <NoticeToast key={notice.sequence} message={notice.message} />
    </section>
  );
}
