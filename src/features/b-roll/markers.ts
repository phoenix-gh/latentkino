/**
 * 剧本里的 B-roll 设计标记：在要插入处的台词下一行，单独一行写
 *   【B-roll】类型：一句话设计
 * 剧本只给出设计，具体怎么拍由“生成 B-roll”交给 LLM。这里负责读出各条标记，
 * 并给出去掉标记行的正文（分镜等环节只拍正文）。
 *
 * 插入点由标记的位置决定：标记上方、同一场内最近的一句台词就是原句，剪辑时插在这句说完处；
 * 上方没有台词时（如场首空镜）没有原句，剪辑时手动放。原句由代码读出，不交给 LLM 改写。
 */

export interface BRollMarker {
  /** 在剧本中出现的顺序，从 0 起。 */
  index: number;
  kind: string;
  design: string;
  /** “类型：设计”，重新生成时按它对应已有的 B-roll 分镜段。 */
  key: string;
  scene?: string;
  sourceLine?: string;
}

const MARKER = /^【\s*b-?roll\s*】\s*(.*)$/i;
const KIND_AND_DESIGN = /^([^:：]{1,12})[:：]\s*(.+)$/;
const SCENE_HEADING = /^第\s*[\d一二三四五六七八九十百]+\s*场/;
// 同一行写“角色名: 台词”的写法。
const INLINE_DIALOGUE = /^([^:：【(（]{1,20})[:：]\s*(.+)$/;
const PARENTHETICAL = /^[(（].*[)）]$/;
// 角色名一行：短、不带句子标点。
const NAME_LINE = /^[^.!?。！？，,：:；;"“”【】]{1,24}$/;

const DEFAULT_KIND = '其他';

function markerParts(body: string) {
  const match = KIND_AND_DESIGN.exec(body);
  if (match) return { kind: match[1].trim(), design: match[2].trim() };
  return { kind: DEFAULT_KIND, design: body.trim() };
}

export function isBRollMarkerLine(line: string) {
  return MARKER.test(line.trim());
}

export function parseBRollMarkers(script: string): BRollMarker[] {
  const markers: BRollMarker[] = [];
  let scene: string | undefined;
  let lastLine: string | undefined;
  // 上一行是角色名（中间可隔括号提示），下一行就是台词。
  let expectDialogue = false;
  for (const raw of script.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const marker = MARKER.exec(line);
    if (marker) {
      const { kind, design } = markerParts(marker[1]);
      if (!design) continue;
      const item: BRollMarker = {
        index: markers.length,
        kind,
        design,
        key: `${kind}：${design}`,
      };
      if (scene) item.scene = scene;
      if (lastLine) item.sourceLine = lastLine;
      markers.push(item);
      continue;
    }
    const sceneHeading = SCENE_HEADING.exec(line);
    if (sceneHeading) {
      scene = sceneHeading[0].replace(/\s+/g, ' ');
      lastLine = undefined;
      expectDialogue = false;
      continue;
    }
    if (/^【.*】$/.test(line) || PARENTHETICAL.test(line)) continue;
    if (expectDialogue) {
      lastLine = line;
      expectDialogue = false;
      continue;
    }
    const inline = INLINE_DIALOGUE.exec(line);
    if (inline) {
      lastLine = inline[2].trim();
      continue;
    }
    // 角色名行等待下一行台词；其他是动作描述，不改变最近的台词。
    expectDialogue = NAME_LINE.test(line);
  }
  return markers;
}

/** 去掉 B-roll 标记行的剧本正文，交给分镜、素材等 LLM 环节。 */
export function storyText(script: string): string {
  return script
    .split(/\r?\n/)
    .filter((line) => !isBRollMarkerLine(line))
    .join('\n');
}
