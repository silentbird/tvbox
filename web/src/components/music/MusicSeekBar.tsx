import { useMusicPlayer } from '../../lib/musicPlayerContext';
import { formatMusicTime } from './MusicCover';

export function MusicSeekBar() {
  const { positionSec, durationSec, seek } = useMusicPlayer();
  const elapsed = Math.max(0, Math.min(positionSec, durationSec));
  const pct = durationSec > 0 ? (elapsed / durationSec) * 100 : 0;
  return (
    <input
      className="pv-seek"
      type="range"
      aria-label="音乐播放进度"
      aria-valuetext={`${formatMusicTime(elapsed)} / ${formatMusicTime(durationSec)}`}
      min={0}
      max={Math.floor(durationSec)}
      value={Math.floor(elapsed)}
      disabled={durationSec <= 0}
      onChange={event => seek(event.currentTarget.valueAsNumber)}
      style={{ backgroundImage: `linear-gradient(to right, var(--pv-accent) ${pct}%, #ffffff26 ${pct}%)` }}
    />
  );
}
