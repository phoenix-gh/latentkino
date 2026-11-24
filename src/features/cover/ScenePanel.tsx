/**
 * 左侧栏“画面”：AI 方案、画面描述、出场角色（从本集角色里点选，最多 3 个）、版式与生成画面。
 * 本集标题在画布上直接改，标题备选在它的属性里。点选版式时画布上的文字随之重新摆放。
 */
import { uiText } from '../../renderer/i18n/text';
import { ImagePlus, LayoutTemplate, WandSparkles } from 'lucide-react';
import { Button, Field } from '../../renderer/ui';
import { Textarea } from '../../components/ui/textarea';
import { LayoutPreview } from './LayoutPreview';
import { COVER_LAYOUTS, type CoverLayoutId, type VideoCover } from '../../shared/cover';

/** 出场角色上限：生图参考图有限，与后台一致。 */
const MAX_CHARACTERS = 3;

export function ScenePanel(props: {
  cover: VideoCover;
  /** 本集可用的角色名（去重）。 */
  characterOptions: string[];
  busy: boolean;
  pending: string;
  generating: boolean;
  generateError?: string;
  onUpdate: (patch: Partial<VideoCover>) => void;
  onToggleCharacter: (name: string) => void;
  onWriteBrief: () => void;
  onGenerateImage: () => void;
  /** 套用版式：记下版式并重新摆放内置文字。 */
  onApplyLayout: (layout: CoverLayoutId) => void;
}) {
  const { cover, busy, pending } = props;
  // AI 方案可能给出清单里没有的名字，也列出来（选中状态），方便取消。
  const options = [
    ...props.characterOptions,
    ...cover.characterNames.filter((name) => !props.characterOptions.includes(name)),
  ];
  const full = cover.characterNames.length >= MAX_CHARACTERS;
  return (
    <div className="cover-side-section">
      <Button
        loading={pending === 'brief'}
        disabled={busy}
        title={uiText('AI 读本集剧本，写画面描述和标题备选')}
        onClick={props.onWriteBrief}
      >
        <WandSparkles size={15} />
        {uiText('编写方案')}
      </Button>
      <Field label={uiText('画面描述')}>
        <Textarea
          rows={4}
          value={cover.scene}
          placeholder={uiText('点“编写方案”生成，或直接描述封面画面（不写文字内容）。')}
          onChange={(event) => props.onUpdate({ scene: event.target.value })}
        />
      </Field>
      <div className="cover-field-block">
        <span className="cover-field-label">{uiText('出场角色')}</span>
        {options.length ? (
          <div className="cover-chips" role="group" aria-label={uiText('出场角色')}>
            {options.map((name) => {
              const chosen = cover.characterNames.includes(name);
              return (
                <button
                  type="button"
                  key={name}
                  aria-pressed={chosen}
                  disabled={!chosen && full}
                  onClick={() => props.onToggleCharacter(name)}
                >
                  {name}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="cover-muted">{uiText('本集还没有角色素材。')}</p>
        )}
        <p className="cover-muted">
          {uiText('最多 {0} 个；生成画面时带上角色图片作参考。', MAX_CHARACTERS)}
        </p>
      </div>
      <span className="cover-field-label">{uiText('版式')}</span>
      <div className="cover-layouts" role="group" aria-label={uiText('版式')}>
        {(Object.keys(COVER_LAYOUTS) as CoverLayoutId[]).map((layout) => (
          <button
            type="button"
            key={layout}
            aria-label={uiText(COVER_LAYOUTS[layout].label)}
            aria-pressed={cover.layout === layout}
            title={uiText(
              '套用这个版式：文字摆到对应位置，生成画面时{0}',
              COVER_LAYOUTS[layout].emptyArea,
            )}
            onClick={() => props.onApplyLayout(layout)}
          >
            <LayoutPreview layout={layout} label={uiText(COVER_LAYOUTS[layout].label)} />
            <span>{uiText(COVER_LAYOUTS[layout].label)}</span>
          </button>
        ))}
      </div>
      <div className="cover-chips">
        <button
          type="button"
          title={uiText('手动挪动后，按当前版式把品牌标题、副标题、角标和本集标题摆回原位')}
          onClick={() => props.onApplyLayout(cover.layout)}
        >
          <LayoutTemplate size={13} />
          {uiText('按版式重排')}
        </button>
      </div>
      <span
        className="cover-block-control"
        title={
          props.generateError ?? (!cover.scene.trim() ? uiText('请先填写画面描述。') : undefined)
        }
      >
        <Button
          loading={pending === 'image' || props.generating}
          disabled={busy || props.generating || !cover.scene.trim()}
          onClick={props.onGenerateImage}
        >
          <ImagePlus size={15} />
          {props.generating ? uiText('画面生成中…') : uiText('生成画面')}
        </Button>
      </span>
      <p className="cover-muted">{uiText('生成的画面在右侧挑选：点画布空白处即可看到。')}</p>
    </div>
  );
}
