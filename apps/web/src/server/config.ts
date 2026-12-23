import "server-only";

const list = (value: string | undefined, fallback = "") =>
  (value ?? fallback)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

const parseIntervalMs = (value: string | undefined, fallback: number): number => {
  if (value === undefined || value.trim() === "") return fallback;
  const trimmed = value.trim();
  if (!/^(0|[1-9][0-9]*)$/.test(trimmed)) return 0;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : 0;
};

/** Domyślny interwał zadania przypomnień o czasie pracy w ms (co 5 minut). */
export const DEFAULT_REMINDERS_INTERVAL_MS = 5 * 60_000;

/** Co ile domyślnie sprawdzać zlecenia usunięcia danych osób (15 sekund). */
export const DEFAULT_PERSON_REMOVALS_INTERVAL_MS = 15_000;

/** Co ile domyślnie pytać Core o zlecone eksporty danych firmy (5 minut); zwykle budzi je zdarzenie. */
export const DEFAULT_DATA_EXPORTS_INTERVAL_MS = 5 * 60_000;
/** Co ile domyślnie pytać Core o zlecone usunięcia danych firm (5 minut); zwykle budzi je zdarzenie. */
export const DEFAULT_DATA_DELETIONS_INTERVAL_MS = 5 * 60_000;

/** Ustawienia serwera ze zmiennych środowiskowych (lokalnie `.env.local`, tworzy go `pnpm setup:env`). */
export const config = {
  /** Baza timo_time, rola aplikacji timo_time_app (bez omijania RLS). */
  get databaseUrl() {
    return process.env.DATABASE_URL ?? "";
  },
  /** Dodatkowe adresy aplikacji, które mogą wołać API z tokenem. */
  get allowedOrigins() {
    return list(process.env.TIMOTIME_ALLOWED_ORIGINS);
  },

  // ── Logowanie przez MonoriseCore (ADR-0095) ────────────────────────────────────────────────────────
  /** Serwer logowania Core (wystawca tokenów), np. https://auth.monorise.studio. */
  get coreAuthUrl() {
    return process.env.CORE_AUTH_URL ?? "http://localhost:3100";
  },
  /** Core API, np. https://api.monorise.studio. */
  get coreApiUrl() {
    return process.env.CORE_API_URL ?? "http://localhost:3200";
  },
  /** Aplikacja w przeglądarce (BFF), np. https://timo-time.monorise.studio. */
  get appUrl() {
    return process.env.TIMOTIME_APP_URL ?? "http://timo-time.localhost:3300";
  },
  /** API TimoTime, odbiorca tokenów z Core, np. https://time.monorise.studio. */
  get apiUrl() {
    return process.env.TIMOTIME_API_URL ?? "http://time.localhost:3300";
  },
  get oauthClientId() {
    return process.env.TIMOTIME_OAUTH_CLIENT_ID ?? "timotime-web";
  },
  /** Sekret klienta z Core (lokalnie z `pnpm oauth:seed` w MonoriseCore). */
  get oauthClientSecret() {
    return process.env.TIMOTIME_OAUTH_CLIENT_SECRET ?? "";
  },
  /** Sekret szyfrujący sesje (co najmniej 32 znaki); przy wymianie „nowy,stary”. */
  get sessionSecrets() {
    return list(process.env.TIMOTIME_SESSION_SECRET);
  },
  /** Klucze publiczne Core wpisane na stałe (JWKS w JSON) zamiast pobierania z Core: testy. */
  get coreJwks() {
    return process.env.TIMOTIME_CORE_JWKS ?? "";
  },
  /** Interwał odpytywania kanału zdarzeń Core w ms (0 wyłącza; domyślnie 5000 w development, 0 poza nim). */
  get eventFeedIntervalMs() {
    const fallback = process.env.NODE_ENV === "development" ? 5000 : 0;
    return parseIntervalMs(process.env.TIMOTIME_EVENT_FEED_INTERVAL_MS, fallback);
  },
  /** Interwał zadania przypomnień o czasie pracy w ms (0 wyłącza; domyślnie co 5 minut). */
  get remindersIntervalMs() {
    return parseIntervalMs(process.env.TIMOTIME_REMINDERS_INTERVAL_MS, DEFAULT_REMINDERS_INTERVAL_MS);
  },
  /** Co ile sprawdzać e-maile z raportem obecności i czasu na zadaniach (ADR-0115); `0` wyłącza. */
  get reportEmailsIntervalMs() {
    return parseIntervalMs(process.env.TIMOTIME_REPORT_EMAILS_INTERVAL_MS, DEFAULT_REMINDERS_INTERVAL_MS);
  },
  /** Co ile ponawiać wysyłkę zdarzeń do Core w ms (0 wyłącza; domyślnie 5000 w development, 0 poza nim). */
  get outboxIntervalMs() {
    const fallback = process.env.NODE_ENV === "development" ? 5000 : 0;
    return parseIntervalMs(process.env.TIMOTIME_OUTBOX_INTERVAL_MS, fallback);
  },
  /** Co ile sprawdzać zlecenia usunięcia danych osób w ms (K-26, ADR-0120); `0` wyłącza. */
  get personRemovalsIntervalMs() {
    return parseIntervalMs(process.env.TIMOTIME_PERSON_REMOVALS_INTERVAL_MS, DEFAULT_PERSON_REMOVALS_INTERVAL_MS);
  },
  /** Co ile pytać Core o zlecone eksporty danych firmy w ms (K-26, ADR-0120); `0` wyłącza. */
  get dataExportsIntervalMs() {
    return parseIntervalMs(process.env.TIMOTIME_DATA_EXPORTS_INTERVAL_MS, DEFAULT_DATA_EXPORTS_INTERVAL_MS);
  },
  /** Co ile pytać Core o zlecone usunięcia danych firm w ms (K-26, ADR-0120); `0` wyłącza. */
  get dataDeletionsIntervalMs() {
    return parseIntervalMs(process.env.TIMOTIME_DATA_DELETIONS_INTERVAL_MS, DEFAULT_DATA_DELETIONS_INTERVAL_MS);
  },
};
