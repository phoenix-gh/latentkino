/** 工具箱直接插入片段原文；视频描述额外复用项目分镜的景别、角度与运镜词库。 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useState, type ComponentProps } from 'react';
import { Textarea } from '../../components/ui/textarea';
import { unwrap } from '../../renderer/ui';
import { ReferenceDescriptionEditor, type CaretAnchor } from '../assets/ReferenceDescriptionEditor';
import { ShotTermPicker } from '../storyboard/ShotTermPicker';
import { SHOT_TERM_GROUPS, type ShotTerm } from '../storyboard/shot-terms';

function ToolPromptPicker({
  anchor,
  video,
  onClose,
  portalHost,
}: {
  anchor: CaretAnchor;
  video?: boolean;
  onClose: () => void;
  portalHost?: HTMLElement;
}) {
  const [terms, setTerms] = useState<ShotTerm[]>([]);
  const [message, setMessage] = useState(uiText('正在加载片段…'));
  useEffect(() => {
    let live = true;
    void unwrap(window.studio.promptFragments.list())
      .then((fragments) => {
        if (!live) return;
        setTerms(
          fragments
            .filter((fragment) => !fragment.builtin)
            .map((fragment) => ({
              label: fragment.name,
              insert: fragment.content,
              hint: fragment.content,
            })),
        );
        setMessage(uiText('暂无自定义提示词片段，可在设置中添加。'));
      })
      .catch((error: Error) => {
        if (live) setMessage(error.message);
      });
    return () => {
      live = false;
    };
  }, []);
  const fragments = { id: 'fragments', label: uiText('自定义片段'), terms };
  return (
    <ShotTermPicker
      anchor={anchor}
      label={uiText('插入提示词')}
      groups={video ? [...SHOT_TERM_GROUPS, fragments] : [fragments]}
      emptyMessage={message}
      onClose={onClose}
      portalHost={portalHost}
    />
  );
}

export function ToolVideoPromptInput(props: ComponentProps<typeof ReferenceDescriptionEditor>) {
  const [anchor, setAnchor] = useState<CaretAnchor>();
  return (
    <>
      <ReferenceDescriptionEditor {...props} onContextMenu={setAnchor} />
      {anchor && <ToolPromptPicker video anchor={anchor} onClose={() => setAnchor(undefined)} />}
    </>
  );
}

export function ToolImagePromptInput({
  onValueChange,
  ...props
}: Omit<ComponentProps<typeof Textarea>, 'onChange'> & { onValueChange: (value: string) => void }) {
  const [menu, setMenu] = useState<{ anchor: CaretAnchor; host?: HTMLElement }>();
  return (
    <>
      <Textarea
        {...props}
        onChange={(event) => onValueChange(event.target.value)}
        onContextMenu={(event) => {
          if (props.readOnly || props.disabled) return;
          event.preventDefault();
          const input = event.currentTarget;
          const position = { left: event.clientX, top: event.clientY, bottom: event.clientY };
          setMenu({
            host: input.closest<HTMLElement>('[role="dialog"]') ?? undefined,
            anchor: {
              position: () => position,
              subscribe: () => () => {},
              insert(text) {
                input.focus();
                input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
                onValueChange(input.value);
              },
            },
          });
        }}
      />
      {menu && (
        <ToolPromptPicker
          anchor={menu.anchor}
          portalHost={menu.host}
          onClose={() => setMenu(undefined)}
        />
      )}
    </>
  );
}
