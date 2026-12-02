import { MAP_TEXT } from '@smuggler/content';
import { useEffect, useState } from 'react';
import { frameStats, type FrameStats } from './frame-stats';

const WINDOW_MS = 1000;
const UPDATE_MS = 500;

/**
 * Dev-only frame counter (rendered only when import.meta.env.DEV). Measures
 * the page's requestAnimationFrame rate, which is the rate MapLibre can
 * repaint at while panning or zooming.
 */
export function FpsMeter() {
  const [stats, setStats] = useState<FrameStats | null>(null);

  useEffect(() => {
    const stamps: number[] = [];
    let lastUpdate = 0;
    let raf = requestAnimationFrame(function tick(now) {
      stamps.push(now);
      while (stamps.length > 0 && (stamps[0] ?? now) < now - WINDOW_MS) stamps.shift();
      if (now - lastUpdate >= UPDATE_MS) {
        lastUpdate = now;
        setStats(frameStats(stamps));
      }
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="map-fps" aria-hidden="true">
      {stats ? MAP_TEXT.fps(stats.fps, stats.avgFrameMs, stats.maxFrameMs) : MAP_TEXT.fpsPending}
    </div>
  );
}
