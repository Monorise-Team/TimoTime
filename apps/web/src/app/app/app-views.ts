import { ApiError, type TimeEntry, type TimeEntryKind } from "@timotime/client";
import type { BadgeTone } from "@monorise-team/ui";
import { entryDurationMs, formatDuration, formatTime } from "@/lib/time-format";

export type AppView = "my-time" | "month" | "team" | "reports" | "settings";

export type MonthRoute =
  { readonly kind: "mine" } | { readonly kind: "team" } | { readonly kind: "person"; readonly employeeId: string };

export type SettingsSection = "appearance" | "report-email";

export const DEFAULT_SETTINGS_SECTION: SettingsSection = "appearance";

export const VIEW_HASHES: Record<AppView, string> = {
  "my-time": "#moj-czas",
  month: "#miesiac",
  team: "#zespol",
  reports: "#raporty",
  settings: "#ustawienia",
};

export const MONTH_TEAM_HASH = "#miesiac/zespol";

export function monthPersonHash(employeeId: string): string {
  return `${MONTH_TEAM_HASH}/${encodeURIComponent(employeeId)}`;
}

export const SETTINGS_SECTION_HASHES: Record<SettingsSection, string> = {
  appearance: "#ustawienia/wyglad",
  "report-email": "#ustawienia/e-mail-z-raportem",
};

const LEGACY_APPEARANCE_HASH = "#wyglad";

export interface SettingsSectionMeta {
  readonly id: SettingsSection;
  readonly label: string;
  readonly description: string;
  readonly href: string;
  readonly keywords: readonly string[];
  readonly shortcut?: string;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  {
    id: "appearance",
    label: "Wygląd",
    description: "Tylko dla Ciebie, w tej przeglądarce. Zmiany działają od razu.",
    href: SETTINGS_SECTION_HASHES.appearance,
    keywords: ["wyglad", "motyw", "ciemny", "jasny", "tapeta", "ustawienia"],
    shortcut: "g w",
  },
  {
    id: "report-email",
    label: "E-mail z raportem",
    description:
      "Tylko dla Ciebie. E-mail przychodzi o 9:00 czasu firmy z linkiem do raportu za poprzedni tydzień albo miesiąc i nie zawiera liczb ani nazwisk.",
    href: SETTINGS_SECTION_HASHES["report-email"],
    keywords: ["email", "e-mail", "raport", "powiadomienia", "wysylka", "ustawienia"],
  },
];

/** Zwraca sekcje ustawień widoczne dla bieżącej osoby (w kolejności wyświetlania). */
export function getVisibleSettingsSections(capabilities: { canViewReports?: boolean }): readonly SettingsSectionMeta[] {
  return SETTINGS_SECTIONS.filter((section) => {
    if (section.id === "report-email") return Boolean(capabilities.canViewReports);
    return true;
  });
}

export const DEFAULT_NO_ACCESS_MESSAGE = "TimoTime nie jest włączony dla Twojego konta. Poproś Ownera firmy o dostęp.";

export const AUTH_ERROR_MESSAGES: Record<string, string> = {
  expired: "Sesja logowania wygasła. Spróbuj zalogować się ponownie.",
  denied: "Logowanie zostało przerwane.",
  unavailable: "Serwer logowania Monorise jest chwilowo niedostępny.",
  failed: "Nie udało się dokończyć logowania. Spróbuj ponownie.",
};

export const KIND_TONES: Record<TimeEntryKind, BadgeTone> = {
  WORK: "success",
  BREAK: "warning",
  REMOTE: "accent",
  BUSINESS_TRIP: "neutral",
};

const START_TOAST_PREFIX: Record<TimeEntryKind, string> = {
  WORK: "Praca rozpoczęta",
  BREAK: "Przerwa rozpoczęta",
  REMOTE: "Praca zdalna rozpoczęta",
  BUSINESS_TRIP: "Wyjście służbowe rozpoczęte",
};

/** Aktualny czas do licznika. Wołane w obsłudze zdarzeń i w efektach, nigdy w renderze. */
export function readClock(): number {
  return Date.now();
}

export function isAccessDeniedError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    (error.code === "PRODUCT_ACCESS_REQUIRED" || error.code === "PERMISSION_DENIED" || error.status === 403)
  );
}

/**
 * Zamienia fragment adresu (`#moj-czas`, `#miesiac`, `#miesiac/zespol`, `#zespol`, `#raporty`,
 * `#ustawienia`, `#ustawienia/*`, `#wyglad`) na aktywny widok aplikacji.
 * Nieznany fragment albo widok bez wymaganego uprawnienia wraca do widoku „Mój czas” (lub pierwszego dostępnego).
 */
export function parseViewFromHash(
  hash: string,
  capabilities: {
    canViewTeam: boolean;
    canViewReports?: boolean;
    canTrackOwn?: boolean;
    canViewTeamMonths?: boolean;
  },
): AppView {
  const normalized = hash.trim().toLowerCase();
  const canViewMonth = (capabilities.canTrackOwn ?? true) || Boolean(capabilities.canViewTeamMonths);
  if (
    normalized === VIEW_HASHES.settings ||
    normalized.startsWith(`${VIEW_HASHES.settings}/`) ||
    normalized === LEGACY_APPEARANCE_HASH
  ) {
    return "settings";
  }
  if ((normalized === VIEW_HASHES.month || normalized.startsWith(`${VIEW_HASHES.month}/`)) && canViewMonth) {
    return "month";
  }
  if (normalized === VIEW_HASHES.team && capabilities.canViewTeam) return "team";
  if (normalized === VIEW_HASHES.reports && capabilities.canViewReports) return "reports";
  if (normalized === VIEW_HASHES["my-time"]) return "my-time";
  if (capabilities.canTrackOwn === false) {
    if (capabilities.canViewTeam) return "team";
    if (capabilities.canViewTeamMonths) return "month";
    if (capabilities.canViewReports) return "reports";
  }
  return "my-time";
}

const MONTH_PERSON_HASH_REGEX = /^#miesiac\/zespol\/([^/]+)\/?$/i;
const MONTH_TEAM_HASH_REGEX = /^#miesiac\/zespol\/?$/i;

/**
 * Rozpoznaje podwidok zakładki „Miesiąc” (`#miesiac`, `#miesiac/zespol`, `#miesiac/zespol/<employeeId>`).
 * Bez `canViewTeamMonths` zawsze zwraca własny miesiąc; bez `canTrackOwn` otwiera zespół.
 */
export function parseMonthRouteFromHash(
  hash: string,
  capabilities: { canTrackOwn: boolean; canViewTeamMonths: boolean },
): MonthRoute {
  if (!capabilities.canViewTeamMonths) return { kind: "mine" };
  const trimmed = hash.trim();
  const personMatch = MONTH_PERSON_HASH_REGEX.exec(trimmed);
  if (personMatch?.[1]) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(personMatch[1]);
    } catch {
      decoded = personMatch[1];
    }
    const employeeId = decoded.trim();
    if (employeeId) return { kind: "person", employeeId };
  }
  if (MONTH_TEAM_HASH_REGEX.test(trimmed)) return { kind: "team" };
  if (!capabilities.canTrackOwn) return { kind: "team" };
  return { kind: "mine" };
}

/**
 * Rozpoznaje aktywną sekcję w widoku „Ustawienia”. Nieznana sekcja albo sekcja bez wymaganego uprawnienia
 * wraca do domyślnej sekcji „Wygląd”.
 */
export function parseSettingsSectionFromHash(
  hash: string,
  capabilities: { canViewReports?: boolean },
): SettingsSection {
  const normalized = hash.trim().toLowerCase();
  if (normalized === SETTINGS_SECTION_HASHES["report-email"] && capabilities.canViewReports) {
    return "report-email";
  }
  return DEFAULT_SETTINGS_SECTION;
}

/** Tytuł powiadomienia po rozpoczęciu nowego wpisu (np. „Praca rozpoczęta o 09:02”). */
export function formatStartToastTitle(entry: Pick<TimeEntry, "kind" | "startedAt">): string {
  return `${START_TOAST_PREFIX[entry.kind]} o ${formatTime(entry.startedAt)}`;
}

/** Tytuł powiadomienia po zakończeniu bieżącego wpisu (np. „Zakończono: 1 godz. 12 min”). */
export function formatStopToastTitle(entry: TimeEntry, nowMs: number): string {
  return `Zakończono: ${formatDuration(entryDurationMs(entry, nowMs))}`;
}

export interface ReminderDeepLink {
  /** Docelowa zakładka listy wpisów („today” albo „week”). */
  readonly tab: "today" | "week";
  /** Wybrana data z przypomnienia (`?date=YYYY-MM-DD`). */
  readonly date: string | null;
  /** Identyfikator wpisu z przypomnienia o stoperze (`?entry=<id>`). */
  readonly entryId: string | null;
  /** Tydzień ISO z podsumowania tygodnia (`?week=YYYY-Www`). */
  readonly week: string | null;
}

const VALID_DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const VALID_ISO_WEEK_KEY = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;

function parseValidDateKey(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = VALID_DATE_KEY.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() + 1 !== month || probe.getUTCDate() !== day) {
    return null;
  }
  return trimmed;
}

/**
 * Odczytuje parametry głębokiego linku z przypomnień e-mail (`?date=YYYY-MM-DD`, `?entry=<id>`,
 * `?view=week&week=YYYY-Www`). Niepoprawne wartości są bezpiecznie ignorowane.
 */
export function parseReminderDeepLink(search: string): ReminderDeepLink {
  const params = new URLSearchParams(search);
  const date = parseValidDateKey(params.get("date"));
  const rawEntry = params.get("entry")?.trim() ?? "";
  const entryId = rawEntry.length > 0 && rawEntry.length <= 128 ? rawEntry : null;
  const rawWeek = params.get("week")?.trim() ?? "";
  const week = VALID_ISO_WEEK_KEY.test(rawWeek) ? rawWeek : null;
  const view = params.get("view")?.trim().toLowerCase();
  const tab: "today" | "week" = view === "week" || week !== null ? "week" : "today";
  return { tab, date, entryId, week };
}

function sanitizeReturnTo(location: { pathname: string; search: string; hash: string }): string {
  const pathname = location.pathname.startsWith("/") && !location.pathname.startsWith("//") ? location.pathname : "/";
  const params = new URLSearchParams(location.search);
  params.delete("auth_error");
  const cleanSearch = params.toString();
  const hash = location.hash.startsWith("#") ? location.hash : "";
  return `${pathname}${cleanSearch ? `?${cleanSearch}` : ""}${hash}`;
}

/**
 * Buduje adres `/api/auth/sign-in?returnTo=...` zachowujący bezpieczne parametry linku z e-maila
 * (z pominięciem `auth_error` i blokadą przekierowań na obce domeny).
 */
export function buildSignInHref(location: { pathname: string; search: string; hash: string }): string {
  return `/api/auth/sign-in?returnTo=${encodeURIComponent(sanitizeReturnTo(location))}`;
}

/**
 * Buduje adres `/api/auth/sign-in?prompt=select_account&returnTo=...` otwierający wybór konta
 * w MonoriseCore z powrotem do bieżącego widoku (bez `auth_error` i obcych domen).
 */
export function buildSwitchAccountHref(location: { pathname: string; search: string; hash: string }): string {
  return `/api/auth/sign-in?prompt=select_account&returnTo=${encodeURIComponent(sanitizeReturnTo(location))}`;
}
