/**
 * 按标注插入 B-roll：给每个带原句的 B-roll 素材找到原句在主线里说完的时刻，
 * 在那里切开 V1 上的主线片段，把 B-roll 插在两半之间。
 *
 * 插入时刻每次按当前时间轴重新计算，不存储：
 * 1. 字幕轨里与原句最匹配、且结束在某个主线片段范围内的字幕，取它的结束（视频里实际说完的时刻）；
 * 2. 没有匹配字幕时，取主线素材分镜镜头里写着原句的那个镜头的结束秒数；
 * 3. 都找不到，或时刻落在片段裁剪范围外的，列为未放置，由用户手动拖入。
 * 没有原句的 B-roll（如手动标成 B-roll 的段、未采用的版本）和同一段已在视频轨上的 B-roll 跳过，不计入结果。
 *
 * V1 插入后，切点之后开始的字幕、图文、上层视频和音轨片段整体后移插入的长度，与画面保持对齐；
 * 横跨切点的（如从头铺到尾的配乐、logo）保持不动。
 */
import {
  clipEndUs,
  clipSourceUs,
  clipSpeed,
  positionedClips,
  type EditClip,
  type EditSource,
} from './types';
import type { EditSubtitle } from './subtitles';
import type { EditGraphic } from './graphics';

// 原句里的词按顺序出现在候选文字中的比例达到这个值，就认为说的是这一句（容忍识别错一两个词）。
const MATCH_RATIO = 0.6;
// 不超过这么多词的短句，错一个词就可能是另一句话，要求每个词都按顺序出现。
const SHORT_LINE_WORDS = 4;

function speechWords(text: string) {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean);
}

// 最长公共子序列长度：要求词序一致，避免同样几个词打乱顺序也算匹配。
function commonSequence(left: string[], right: string[]) {
  const row = new Array<number>(right.length + 1).fill(0);
  for (const word of left) {
    let diagonal = 0;
    for (let index = 1; index <= right.length; index += 1) {
      const above = row[index];
      row[index] = word === right[index - 1] ? diagonal + 1 : Math.max(row[index], row[index - 1]);
      diagonal = above;
    }
  }
  return row[right.length];
}

/** 匹配程度（0–1）：原句的词按顺序出现在候选文字里的比例；不够匹配时为 0。 */
function speechScore(line: string, candidate: string) {
  const lineWords = speechWords(line);
  if (!lineWords.length) return 0;
  const score = commonSequence(lineWords, speechWords(candidate)) / lineWords.length;
  const needed = lineWords.length <= SHORT_LINE_WORDS ? 1 : MATCH_RATIO;
  return score >= needed ? score : 0;
}

/** 候选文字（字幕或镜头文字）里是否说了这句原句：忽略大小写、标点和撇号。 */
export function speechMatches(line: string, candidate: string): boolean {
  return speechScore(line, candidate) > 0;
}

interface Placement {
  clipId: string;
  /** 切点：主线素材内的时刻（微秒）。 */
  cutUs: number;
  source: EditSource;
}

function snapToFrame(clip: EditClip, cutUs: number, fps: number) {
  const frames = Math.round(((cutUs - clip.inUs) * fps) / 1e6);
  return clip.inUs + Math.round((frames * 1e6) / fps);
}

function clipEnd(clip: EditClip) {
  return clipEndUs(clip);
}

/** 先找最匹配的字幕（同分取最早），没有再找最匹配的分镜镜头。 */
function findCut(
  line: string,
  mainClips: EditClip[],
  sources: Map<string, EditSource>,
  subtitles: EditSubtitle[],
): { clip: EditClip; cutUs: number } | undefined {
  let best: { clip: EditClip; cutUs: number; score: number; atUs: number } | undefined;
  for (const subtitle of subtitles) {
    if (subtitle.track === 'translation') continue;
    const score = speechScore(line, subtitle.text);
    if (!score) continue;
    const clip = mainClips.find(
      (item) => subtitle.endUs > item.startUs && subtitle.endUs <= clipEnd(item),
    );
    if (!clip) continue;
    const better =
      !best || score > best.score || (score === best.score && subtitle.endUs < best.atUs);
    if (better)
      best = {
        clip,
        cutUs: clipSourceUs(clip, subtitle.endUs - clip.startUs),
        score,
        atUs: subtitle.endUs,
      };
  }
  if (best) return best;
  for (const clip of mainClips) {
    for (const spoken of sources.get(clip.sourceId)?.spokenLines ?? []) {
      const score = speechScore(line, spoken.text);
      if (!score || spoken.endUs <= clip.inUs || spoken.endUs > clip.outUs) continue;
      const atUs = clip.startUs + (spoken.endUs - clip.inUs) / clipSpeed(clip);
      const better = !best || score > best.score || (score === best.score && atUs < best.atUs);
      if (better) best = { clip, cutUs: spoken.endUs, score, atUs };
    }
  }
  return best;
}

export function insertBRoll(input: {
  clips: EditClip[];
  sources: EditSource[];
  subtitles: EditSubtitle[];
  graphics?: EditGraphic[];
  fps: number;
}): {
  clips: EditClip[];
  subtitles: EditSubtitle[];
  graphics: EditGraphic[];
  placed: string[];
  unplaced: string[];
} {
  const clips = positionedClips(input.clips);
  const graphics = input.graphics ?? [];
  const sources = new Map(input.sources.map((source) => [source.id, source]));
  const videoClips = clips.filter((clip) => clip.track === 'video');
  // 同一段的任何版本已在视频轨（含上层轨）上，就当作已经放好。
  const segmentsOnTimeline = new Set(
    clips
      .filter(
        (clip) => clip.track === 'video' || clip.track === 'video2' || clip.track === 'video3',
      )
      .map((clip) => sources.get(clip.sourceId))
      .map((source) => source?.segmentId ?? source?.id)
      .filter((key): key is string => !!key),
  );
  // 主线片段：V1 上不是 B-roll 的片段（包括导入的素材，字幕仍可匹配）。
  // 剪辑占位块没有素材，也不是主线。
  const mainClips = videoClips.filter(
    (clip) => !clip.note && sources.get(clip.sourceId)?.roll !== 'b-roll',
  );
  const placements: Placement[] = [];
  const placed: string[] = [];
  const unplaced: string[] = [];
  for (const source of input.sources) {
    if (source.kind !== 'video' || source.roll !== 'b-roll' || !source.sourceLine) continue;
    if (segmentsOnTimeline.has(source.segmentId ?? source.id)) continue;
    const cut = findCut(source.sourceLine, mainClips, sources, input.subtitles);
    const cutUs = cut ? snapToFrame(cut.clip, cut.cutUs, input.fps) : undefined;
    if (!cut || cutUs === undefined || cutUs <= cut.clip.inUs || cutUs > cut.clip.outUs) {
      unplaced.push(source.title);
      continue;
    }
    placements.push({ clipId: cut.clip.id, cutUs, source });
    placed.push(source.title);
  }
  if (!placements.length) return { clips, subtitles: input.subtitles, graphics, placed, unplaced };

  // 每处插入在原时间轴上的位置和长度，用来后移切点之后的其他内容。
  const insertions: { atUs: number; lengthUs: number }[] = [];
  const nextVideo = videoClips.flatMap((clip) => {
    const own = placements
      .filter((placement) => placement.clipId === clip.id)
      .sort((first, second) => first.cutUs - second.cutUs);
    if (!own.length) return [clip];
    const pieces: EditClip[] = [];
    let inUs = clip.inUs;
    for (const placement of own) {
      if (placement.cutUs > inUs)
        pieces.push({
          ...clip,
          id: pieces.length ? crypto.randomUUID() : clip.id,
          inUs,
          outUs: placement.cutUs,
        });
      inUs = placement.cutUs;
      const lengthUs = placement.source.defaultOutUs - placement.source.defaultInUs;
      insertions.push({ atUs: clip.startUs + placement.cutUs - clip.inUs, lengthUs });
      pieces.push({
        id: crypto.randomUUID(),
        sourceId: placement.source.id,
        track: 'video',
        inUs: placement.source.defaultInUs,
        outUs: placement.source.defaultOutUs,
        startUs: 0,
        volume: 1,
      });
    }
    if (clip.outUs > inUs) pieces.push({ ...clip, id: crypto.randomUUID(), inUs });
    return pieces;
  });
  const shiftOf = (startUs: number) =>
    insertions
      .filter((insertion) => insertion.atUs <= startUs)
      .reduce((sum, insertion) => sum + insertion.lengthUs, 0);
  const others = clips
    .filter((clip) => clip.track !== 'video')
    .map((clip) => {
      const shift = shiftOf(clip.startUs);
      return shift ? { ...clip, startUs: clip.startUs + shift } : clip;
    });
  const subtitles = input.subtitles.map((subtitle) => {
    const shift = shiftOf(subtitle.startUs);
    return shift
      ? { ...subtitle, startUs: subtitle.startUs + shift, endUs: subtitle.endUs + shift }
      : subtitle;
  });
  const shiftedGraphics = graphics.map((graphic) => {
    const shift = shiftOf(graphic.startUs);
    return shift
      ? { ...graphic, startUs: graphic.startUs + shift, endUs: graphic.endUs + shift }
      : graphic;
  });
  return {
    clips: positionedClips([...nextVideo, ...others]),
    subtitles,
    graphics: shiftedGraphics,
    placed,
    unplaced,
  };
}
