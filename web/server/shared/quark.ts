export interface QuarkPlayback {
  key: string;
  original: boolean;
  height?: number;
  sizeBytes?: number;
  bytesPerSecond?: number;
}

export interface QuarkStream {
  url: string;
  format: string;
  height: number;
  sizeBytes: number;
  durationSec: number;
  bytesPerSecond: number;
}

// 同一文件只向下切档。优先选带宽预算内分辨率最高的版本，没有合适档位时选最低码率。
export function selectQuarkStream(
  streams: QuarkStream[], budget = 200 * 1024, currentRate = 0, duration = 0,
): QuarkStream | undefined {
  const eligible = streams.filter(s =>
    (!duration || !s.durationSec || Math.abs(s.durationSec - duration) <= Math.max(8, duration * 0.01)) &&
    (!currentRate || s.bytesPerSecond < currentRate * 0.95));
  const sorted = eligible.sort((a, b) => b.height - a.height || a.bytesPerSecond - b.bytesPerSecond);
  return sorted.find(s => s.bytesPerSecond <= budget) ??
    sorted.sort((a, b) => a.bytesPerSecond - b.bytesPerSecond)[0];
}
