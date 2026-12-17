'use client';

import { Volume1, Volume2, VolumeX } from 'lucide-react';
import slider from '../Slider.module.css';
import styles from './SubtitleVolume.module.css';

export default function SubtitleVolume({ volume, onVolumeChange, onToggleMute, onScrubEnd }) {
  const percent = Math.round(volume * 100) + '%';
  const Speaker = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  const action = volume === 0 ? 'เปิดเสียง' : 'ปิดเสียง';

  return (
    <div className={styles.volume}>
      <button type="button" onClick={onToggleMute} aria-label={action}
        title={action + ' (M)'} data-muted={volume === 0}>
        <Speaker size={16} aria-hidden="true" />
      </button>
      <label className={styles.level}>
        <input
          className={slider.slider} type="range" min={0} max={1} step={0.01}
          aria-label="ระดับเสียง" aria-valuetext={percent}
          value={volume} style={{ '--level': percent }}
          onChange={event => onVolumeChange(event.currentTarget.valueAsNumber)}
          onPointerUp={onScrubEnd}
        />
        <span aria-hidden="true">{percent}</span>
      </label>
    </div>
  );
}
