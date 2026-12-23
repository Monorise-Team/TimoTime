import type { TimeEntry } from "@timotime/client";

/** Aktualny czas do licznika. Wołane w obsłudze zdarzeń i w efektach, nigdy w renderze. */
export function readClock(): number {
  return Date.now();
}

const two = (value: number): string => String(value).padStart(2, "0");

/** Czas trwania po polsku, jak w przeglądarce: „2 godz. 15 min”. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours} godz. ${minutes} min`;
  if (minutes > 0) return `${minutes} min`;
  return `${seconds} sek.`;
}

/** Bieżący licznik HH:MM:SS. */
export function formatLiveClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${two(Math.floor(seconds / 3600))}:${two(Math.floor((seconds % 3600) / 60))}:${two(seconds % 60)}`;
}

export function formatTime(iso: string): string {
  const date = new Date(iso);
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** Początek i koniec lokalnego dnia, w którym leży podana chwila. */
export function localDay(nowMs: number): { startMs: number; endMs: number } {
  const now = new Date(nowMs);
  return {
    startMs: new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(),
    endMs: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime(),
  };
}

/** Część czasu trwania wpisu przypadająca na podany lokalny dzień (podział o północy). */
export function durationWithinDay(entry: TimeEntry, nowMs: number, day: { startMs: number; endMs: number }): number {
  const start = Math.max(new Date(entry.startedAt).getTime(), day.startMs);
  const end = Math.min(entry.endedAt ? new Date(entry.endedAt).getTime() : nowMs, day.endMs);
  return Math.max(0, end - start);
}
