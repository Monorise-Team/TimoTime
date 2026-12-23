import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "./generated/prisma/client.js";

export * from "./generated/prisma/enums.js";
export { Prisma, PrismaClient } from "./generated/prisma/client.js";
export type * from "./generated/prisma/models.js";
export { uuidv7 } from "./ids.js";

/** Klient transakcji: to samo API co PrismaClient, bez metod sterujących połączeniem. */
export type Tx = Prisma.TransactionClient;

/**
 * Klient bazy timo_time. Serwer łączy się rolą timo_time_app (bez uprawnień właściciela tabel i bez
 * BYPASSRLS), więc wpisy czasu pracy są dostępne tylko przez withUser (ADR-0037).
 */
export function createDb(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

/** Kto działa: konto Monorise i jego firma, zawsze z tokenu albo sesji Core, nigdy z treści żądania. */
export interface Actor {
  organizationId: string;
  accountId: string;
  /** Tryb wsparcia (ADR-0119): baza odrzuca każdy zapis w transakcjach tej osoby. */
  readOnly?: boolean;
}

/** Transakcja tylko do odczytu, gdy tak ma działać osoba. Wołane jako pierwsze polecenie transakcji. */
async function applyAccessMode(tx: Pick<Tx, "$executeRaw">, actor: Actor): Promise<void> {
  if (actor.readOnly) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
}

/**
 * Działanie w imieniu osoby z firmy. Ustawia zmienne transakcji `app.organization_id` i `app.account_id`,
 * z których korzystają polityki RLS; po transakcji wartości znikają, więc nie przeciekają między
 * połączeniami z puli.
 */
export async function withUser<T>(db: PrismaClient, actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    await applyAccessMode(tx, actor);
    await tx.$executeRaw`SELECT set_config('app.organization_id', ${actor.organizationId}, true),
                                set_config('app.account_id', ${actor.accountId}, true)`;
    return fn(tx);
  });
}

/** Zakres odczytu wpisów zespołu przekazywany do polityki RLS `team_read_isolation`. */
export type TeamScope =
  { readonly type: "ALL" } | { readonly type: "EMPLOYEES"; readonly employeeIds: readonly string[] };

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, label: string): string {
  if (!UUID_REGEX.test(value)) {
    throw new Error(`Nieprawidłowy UUID w ${label}`);
  }
  return value;
}

/**
 * Działanie w imieniu osoby z uprawnieniem podglądu czasu pracy zespołu (`timotime.entries.read`).
 * Ustawia lokalne zmienne transakcji (`set_config(..., true)`): `app.organization_id`, `app.account_id`
 * oraz zakres zespołu (`app.team_scope = 'ALL'` albo `app.team_employee_ids`). Polityka RLS pozwala
 * wtedy odczytywać wpisy wskazanych pracowników tej samej firmy; zapisy nadal są ograniczone do
 * własnych wierszy właściciela (`owner_isolation`). Wartości pochodzą wyłącznie z danych po stronie serwera.
 */
export async function withTeamScope<T>(
  db: PrismaClient,
  actor: Actor,
  scope: TeamScope,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const organizationId = assertUuid(actor.organizationId, "actor.organizationId");
  const accountId = assertUuid(actor.accountId, "actor.accountId");
  const teamScope = scope.type === "ALL" ? "ALL" : "";
  const employeeIds =
    scope.type === "EMPLOYEES"
      ? [...new Set(scope.employeeIds.map((id) => assertUuid(id, "scope.employeeIds")))].join(",")
      : "";

  return db.$transaction(async (tx) => {
    await applyAccessMode(tx, actor);
    await tx.$executeRaw`SELECT set_config('app.organization_id', ${organizationId}, true),
                                set_config('app.account_id', ${accountId}, true),
                                set_config('app.team_scope', ${teamScope}, true),
                                set_config('app.team_employee_ids', ${employeeIds}, true)`;
    return fn(tx);
  });
}

/**
 * Eksport danych firmy (K-26, ADR-0120): odczyt wszystkich danych jednej firmy bez osoby. Transakcja jest tylko
 * do odczytu, a firmę wskazuje Core w odebranym zleceniu.
 */
export async function withCompanyExport<T>(
  db: PrismaClient,
  organizationId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const validOrganizationId = assertUuid(organizationId, "organizationId");
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SELECT set_config('app.organization_id', ${validOrganizationId}, true),
                                set_config('app.account_id', '', true),
                                set_config('app.team_scope', 'ALL', true),
                                set_config('app.team_employee_ids', '', true)`;
    return fn(tx);
  });
}

/**
 * Ustawia lokalne zmienne bieżącej transakcji (`app.organization_id`, `app.event_sync = 'on'`) na potrzeby
 * synchronizacji danych ze zdarzeń zewnętrznych (np. nieobecności HiraHR). Po zakończeniu transakcji
 * ustawienia znikają, więc nie przeciekają między połączeniami z puli.
 */
export async function applyEventSyncScope(tx: Pick<Tx, "$executeRaw">, organizationId: string): Promise<void> {
  const validOrganizationId = assertUuid(organizationId, "organizationId");
  await tx.$executeRaw`SELECT set_config('app.organization_id', ${validOrganizationId}, true),
                              set_config('app.event_sync', 'on', true)`;
}

/**
 * Ustawia bieżącą transakcję na usuwanie danych jednej osoby (K-26, ADR-0120). RLS pozwala wtedy czytać jej ewidencję,
 * usunąć z niej tekst i, gdy zlecenie w `person_removals` nie ma już terminu przechowywania, usunąć ją całą.
 * Bez zlecenia ustawienie nic nie daje. Obejmuje też synchronizację zdarzeń (nieobecności i czas na zadaniach).
 */
export async function applyPersonRemovalScope(
  tx: Pick<Tx, "$executeRaw">,
  organizationId: string,
  employeeId: string,
): Promise<void> {
  await applyEventSyncScope(tx, organizationId);
  await tx.$executeRaw`SELECT set_config('app.account_id', '', true),
                              set_config('app.removed_employee_id', ${assertUuid(employeeId, "employeeId")}, true)`;
}

/** Najdłuższe usuwanie jednej tabeli dużej firmy. Zlecenie z Core ma 30 minut na całość. */
const COMPANY_REMOVAL_TIMEOUT_MS = 10 * 60_000;

const companyLockKey = (organizationId: string) => `timotime:company:${assertUuid(organizationId, "organizationId")}`;

/**
 * Oznacza firmę jako usuwaną (K-26, ADR-0120). Czeka na trwające zapisy zdarzeń tej firmy, a następne już ją pomijają
 * (`isCompanyRemoved`). Bez tego wpisu RLS nie pozwala usunąć danych firmy.
 */
export async function markCompanyRemoved(
  db: PrismaClient,
  { organizationId, requestId }: { readonly organizationId: string; readonly requestId: string },
): Promise<void> {
  const lockKey = companyLockKey(organizationId);
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    await tx.$executeRaw`
      INSERT INTO "public"."company_removals" ("organization_id", "request_id")
      VALUES (${organizationId}::uuid, ${assertUuid(requestId, "requestId")}::uuid)
      ON CONFLICT DO NOTHING`;
  });
}

/** Czy dane firmy już usunięto. Blokada do końca transakcji sprawia, że usuwanie poczeka na jej zapisy. */
export async function isCompanyRemoved(
  tx: Pick<Tx, "$executeRaw" | "$queryRaw">,
  organizationId: string,
): Promise<boolean> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${companyLockKey(organizationId)}, 0))`;
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM "public"."company_removals" WHERE "organization_id" = ${organizationId}::uuid`;
  return rows.length > 0;
}

/**
 * Usuwanie wszystkich danych jednej firmy (K-26, ADR-0120). RLS pozwala wtedy tylko czytać i usuwać wiersze firmy
 * oznaczonej przez `markCompanyRemoved`.
 */
export async function withCompanyRemoval<T>(
  db: PrismaClient,
  organizationId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const validOrganizationId = assertUuid(organizationId, "organizationId");
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.organization_id', ${validOrganizationId}, true),
                                  set_config('app.account_id', '', true),
                                  set_config('app.company_removal', 'on', true)`;
      return fn(tx);
    },
    { timeout: COMPANY_REMOVAL_TIMEOUT_MS },
  );
}

/**
 * Harmonogram e-maili z raportem obecności i czasu na zadaniach (ADR-0115). Czyści firmę i osobę w transakcji
 * i ustawia `app.report_scheduler = 'true'`, więc RLS pozwala tylko odczytać ustawienia e-maili wszystkich firm
 * i zmienić okres ostatniej wysyłki (wyzwalacz blokuje resztę kolumn). Inne tabele domenowe są wtedy niewidoczne.
 */
export async function withReportScheduler<T>(db: PrismaClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.organization_id', '', true),
                                set_config('app.account_id', '', true),
                                set_config('app.report_scheduler', 'true', true)`;
    return fn(tx);
  });
}

/**
 * Otwiera transakcję synchronizacji zdarzeń dla wskazanej firmy (polityka RLS `absences_event_sync_isolation`).
 * Umożliwia odczyt i zapis nieobecności wyłącznie w obrębie jednej firmy.
 */
export async function withEventSync<T>(
  db: PrismaClient,
  organizationId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const validOrganizationId = assertUuid(organizationId, "organizationId");
  return db.$transaction(async (tx) => {
    await applyEventSyncScope(tx, validOrganizationId);
    return fn(tx);
  });
}

/** Zmienne transakcji dla jednej osoby z zespołu: firma i konto działającej osoby oraz pracownik, którego dotyczy zapis. */
async function applyEmployeeScope(tx: Pick<Tx, "$executeRaw">, actor: Actor, employeeId: string): Promise<void> {
  const organizationId = assertUuid(actor.organizationId, "actor.organizationId");
  const accountId = assertUuid(actor.accountId, "actor.accountId");
  const validEmployeeId = assertUuid(employeeId, "employeeId");
  await applyAccessMode(tx, actor);
  await tx.$executeRaw`SELECT set_config('app.organization_id', ${organizationId}, true),
                              set_config('app.account_id', ${accountId}, true),
                              set_config('app.team_scope', '', true),
                              set_config('app.team_employee_ids', ${validEmployeeId}, true)`;
}

/**
 * Rozpatrzenie jednej poprawki wpisu (ADR-0122) przez osobę z `timotime.entries.approve` w zakresie pracownika.
 * RLS pozwala wtedy zapisać tylko wpis z tej poprawki i tylko na wartości z tej poprawki, a potem jej decyzję.
 * Zakres uprawnienia sprawdza serwer przed wywołaniem.
 */
export async function withCorrectionDecision<T>(
  db: PrismaClient,
  actor: Actor,
  target: { readonly correctionId: string; readonly employeeId: string },
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const correctionId = assertUuid(target.correctionId, "target.correctionId");
  return db.$transaction(async (tx) => {
    await applyEmployeeScope(tx, actor, target.employeeId);
    await tx.$executeRaw`SELECT set_config('app.time_correction_id', ${correctionId}, true)`;
    return fn(tx);
  });
}

/**
 * Zatwierdzenie albo ponowne otwarcie miesiąca jednej osoby (ADR-0122). RLS pozwala wtedy czytać wpisy tej osoby,
 * zapisać jej miesiąc i zdarzenie w skrzynce nadawczej; wpisów w tej transakcji nie da się zmienić.
 * Zakres uprawnienia sprawdza serwer przed wywołaniem.
 */
export async function withTimesheetApproval<T>(
  db: PrismaClient,
  actor: Actor,
  employeeId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.$transaction(async (tx) => {
    await applyEmployeeScope(tx, actor, employeeId);
    await tx.$executeRaw`SELECT set_config('app.timesheet_approval', 'on', true)`;
    return fn(tx);
  });
}

/**
 * Wyłączna blokada czasu pracy jednej osoby do końca transakcji. Zatwierdzanie bierze ją przed odczytem wpisów,
 * żeby nikt nie zmienił wpisu między policzeniem a zamknięciem miesiąca (wyzwalacze wpisów i poprawek biorą
 * tę samą blokadę jako współdzieloną).
 */
export async function lockEmployeeTime(
  tx: Pick<Tx, "$executeRaw">,
  organizationId: string,
  employeeId: string,
): Promise<void> {
  const key = `${assertUuid(organizationId, "organizationId")}:${assertUuid(employeeId, "employeeId")}`.toLowerCase();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/**
 * Proces wysyłający zdarzenia ze skrzynki nadawczej do Core. Działa bez firmy i osoby: widzi zdarzenia wszystkich firm
 * i zmienia tylko stan wysyłki (wyzwalacz blokuje kopertę). Inne tabele są wtedy niewidoczne.
 */
export async function withOutboxWorker<T>(db: PrismaClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.organization_id', '', true),
                                set_config('app.account_id', '', true),
                                set_config('app.outbox_worker', 'true', true)`;
    return fn(tx);
  });
}
