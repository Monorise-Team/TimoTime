import type { TimeEntry } from "@timotime/client";

const HOUR_MS = 3_600_000;
const PROBE_OFFSET_MS = 6 * HOUR_MS;
const DATE_KEY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_KEY_REGEX = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

export interface ZonedDateTimeParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly dateKey: string;
  readonly timeKey: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function pad4(value: number): string {
  return String(value).padStart(4, "0");
}

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

/** Odczytuje datę i godzinę chwili UTC w strefie IANA firmy (`timeZone`). */
export function getZonedParts(instant: string | Date, timeZone: string): ZonedDateTimeParts {
  const date = typeof instant === "string" ? new Date(instant) : instant;
  const parts = getFormatter(timeZone).formatToParts(date);
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "hour":
        hour = Number(part.value) % 24;
        break;
      case "minute":
        minute = Number(part.value);
        break;
      case "second":
        second = Number(part.value);
        break;
    }
  }

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateKey: `${pad4(year)}-${pad2(month)}-${pad2(day)}`,
    timeKey: `${pad2(hour)}:${pad2(minute)}`,
  };
}

/** Data kalendarzowa `YYYY-MM-DD` w strefie firmy. */
export function formatZonedDate(iso: string, timeZone: string): string {
  return getZonedParts(iso, timeZone).dateKey;
}

/** Godzina `HH:MM` w strefie firmy. */
export function formatZonedTime(iso: string, timeZone: string): string {
  return getZonedParts(iso, timeZone).timeKey;
}

/** Krótka data `DD.MM` w strefie firmy. */
export function formatZonedShortDate(iso: string, timeZone: string): string {
  const parts = getZonedParts(iso, timeZone);
  return `${pad2(parts.day)}.${pad2(parts.month)}`;
}

/** Data i godzina `DD.MM.YYYY, HH:MM` w strefie firmy. */
export function formatZonedDateTime(iso: string, timeZone: string): string {
  const parts = getZonedParts(iso, timeZone);
  return `${pad2(parts.day)}.${pad2(parts.month)}.${pad4(parts.year)}, ${parts.timeKey}`;
}

/** Przesuwa datę kalendarzową `YYYY-MM-DD` o `deltaDays` dni (bez zależności od strefy). */
export function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const match = DATE_KEY_REGEX.exec(dateKey);
  if (!match) {
    throw new RangeError(`Nieprawidłowa data: "${dateKey}" (oczekiwano YYYY-MM-DD)`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return `${pad4(shifted.getUTCFullYear())}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

function offsetAtMs(utcMs: number, timeZone: string): number {
  const wholeSecondsMs = Math.floor(utcMs / 1000) * 1000;
  const parts = getZonedParts(new Date(wholeSecondsMs), timeZone);
  const asUtcMs = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtcMs - wholeSecondsMs;
}

/**
 * Zamienia lokalną datę (`YYYY-MM-DD`) i godzinę (`HH:MM` lub `HH:MM:SS`) w strefie firmy na ISO UTC.
 * Przy zmianie czasu nie rzuca wyjątku i daje określony wynik:
 * - podwójna godzina jesienią wybiera wcześniejsze wystąpienie (czas letni),
 * - nieistniejąca godzina wiosną przesuwa się do przodu o lukę zmiany czasu.
 */
export function zonedDateTimeToIso(dateKey: string, timeKey: string, timeZone: string): string {
  const dateMatch = DATE_KEY_REGEX.exec(dateKey);
  if (!dateMatch) {
    throw new RangeError(`Nieprawidłowa data: "${dateKey}" (oczekiwano YYYY-MM-DD)`);
  }
  const timeMatch = TIME_KEY_REGEX.exec(timeKey);
  if (!timeMatch) {
    throw new RangeError(`Nieprawidłowa godzina: "${timeKey}" (oczekiwano HH:MM)`);
  }

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = timeMatch[3] ? Number(timeMatch[3]) : 0;

  const wallUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const approx = wallUtc - offsetAtMs(wallUtc, timeZone);

  const offsetEarly = offsetAtMs(approx - PROBE_OFFSET_MS, timeZone);
  const offsetLate = offsetAtMs(approx + PROBE_OFFSET_MS, timeZone);

  const candEarly = wallUtc - offsetEarly;
  const candLate = wallUtc - offsetLate;

  const matches = (utcMs: number): boolean => {
    const parts = getZonedParts(new Date(utcMs), timeZone);
    return (
      parts.year === year &&
      parts.month === month &&
      parts.day === day &&
      parts.hour === hour &&
      parts.minute === minute &&
      parts.second === second
    );
  };

  if (matches(candEarly)) return new Date(candEarly).toISOString();
  if (matches(candLate)) return new Date(candLate).toISOString();
  return new Date(candEarly).toISOString();
}

export interface ResolvedZonedRange {
  readonly startedAt: string;
  readonly endedAt: string;
  readonly endsNextDay: boolean;
  readonly endDateKey: string;
}

/**
 * Wylicza chwile UTC dla formularza wpisu w strefie firmy. Gdy godzina zakończenia jest wcześniejsza
 * niż rozpoczęcia albo jej równa, wpis kończy się następnego dnia.
 */
export function resolveZonedRange(
  dateKey: string,
  startTime: string,
  endTime: string,
  timeZone: string,
): ResolvedZonedRange {
  const endsNextDay = endTime <= startTime;
  const endDateKey = endsNextDay ? addDaysToDateKey(dateKey, 1) : dateKey;
  return {
    startedAt: zonedDateTimeToIso(dateKey, startTime, timeZone),
    endedAt: zonedDateTimeToIso(endDateKey, endTime, timeZone),
    endsNextDay,
    endDateKey,
  };
}

/** Zwraca wpisy nakładające się na podany dzień kalendarzowy w strefie firmy. */
export function entriesForZonedDay(
  entries: readonly TimeEntry[],
  dateKey: string,
  timeZone: string,
  nowMs?: number,
): TimeEntry[] {
  const dayStartMs = Date.parse(zonedDateTimeToIso(dateKey, "00:00", timeZone));
  const dayEndMs = Date.parse(zonedDateTimeToIso(addDaysToDateKey(dateKey, 1), "00:00", timeZone));
  const fallbackNowMs = nowMs ?? Date.now();

  return entries.filter((entry) => {
    const startMs = Date.parse(entry.startedAt);
    if (entry.endedAt === null) {
      return startMs < dayEndMs && (startMs >= dayStartMs || fallbackNowMs > dayStartMs);
    }
    const endMs = Date.parse(entry.endedAt);
    if (endMs <= startMs) {
      return startMs >= dayStartMs && startMs < dayEndMs;
    }
    return startMs < dayEndMs && endMs > dayStartMs;
  });
}
