export interface ContinuousSettings {
  firstMode: 'T2VA' | 'I2VA';
  firstFrameVersionId?: string;
  initialAssetId?: string;
  motionIntent: string;
  targetSeconds?: number;
  planSource?: string;
}
export interface FramePoint {
  index: number;
  ptsUs: number;
  endUs: number;
}
export interface ClipSelection {
  resultId: string;
  inUs: number;
  outUs: number;
}
export interface FrameSource {
  kind: 'frame';
  shotId: string;
  segmentId: string;
  resultId: string;
  sourceRevision: number;
  sourceSignature: string;
  point: FramePoint;
  assetVersionId: string;
}
export interface FirstSource {
  mode: 'T2VA' | 'I2VA';
  brief: string;
  motionIntent: string;
  description: string;
  references: import('../../shared/domain').AssetRef[];
}
