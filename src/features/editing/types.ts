import type { Entity, VideoSpec } from '../../shared/domain';
export type EditTrack = 'video' | 'music' | 'sfx';
export interface EditClip {
  id: string;
  sourceId: string;
  track: EditTrack;
  inUs: number;
  outUs: number;
  startUs: number;
  volume: number;
}
export interface EditSource extends Entity {
  videoId: string;
  fileId: string;
  title: string;
  kind: 'video' | 'audio';
  durationUs: number;
  hasAudio: boolean;
  resultId?: string;
  segmentId?: string;
  defaultInUs: number;
  defaultOutUs: number;
}
export interface EditDocument extends Entity {
  videoId: string;
  spec: VideoSpec;
  clips: EditClip[];
  sourceSignature: string;
}
export interface EditOutput extends Entity {
  videoId: string;
  editId: string;
  editRevision: number;
  signature: string;
  purpose: 'preview' | 'export';
  status: 'running' | 'succeeded' | 'failed' | 'interrupted';
  fileId?: string;
  error?: string;
  durationUs?: number;
}
export function editDuration(clips: EditClip[]) {
  return clips.filter((c) => c.track === 'video').reduce((n, c) => n + c.outUs - c.inUs, 0);
}
export function positionedClips(clips: EditClip[]) {
  let at = 0;
  return clips.map((c) => {
    if (c.track !== 'video') return c;
    const next = { ...c, startUs: at };
    at += c.outUs - c.inUs;
    return next;
  });
}
export function editContent(doc: Pick<EditDocument, 'clips' | 'spec'>) {
  return JSON.stringify({ spec: doc.spec, clips: positionedClips(doc.clips) });
}
// Preserve source in-points (including VFR timestamps), but make each video
// duration an integer number of output frames so concatenation and audio agree.
export function quantizedClips(
  clips: EditClip[],
  fps: number,
  sources: Pick<EditSource, 'id' | 'durationUs'>[],
) {
  return positionedClips(
    clips.map((c) => {
      if (c.track !== 'video') return c;
      const source = sources.find((s) => s.id === c.sourceId),
        available = source
          ? Math.floor(((source.durationUs - c.inUs) * fps) / 1e6 + 0.0001)
          : Infinity;
      const frames = Math.min(available, Math.max(1, Math.round(((c.outUs - c.inUs) * fps) / 1e6)));
      return {
        ...c,
        outUs: Math.min(
          source?.durationUs ?? Infinity,
          c.inUs + Math.round((Math.max(0, frames) * 1e6) / fps),
        ),
      };
    }),
  );
}
