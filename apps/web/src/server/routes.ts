/**
 * Katalog ścieżek API TimoTime (`/api/v1/*`): jedno źródło prawdy dla generatora OpenAPI 3.1
 * (`openapi.ts`) i testów zgodności z kontraktem produktu (ADR-0044, ADR-0046).
 *
 * Moduł celowo nie importuje `server-only` i używa wyłącznie składni usuwalnej typów TypeScript,
 * dzięki czemu Node 24 uruchamia generator OpenAPI bez dodatkowego kompilatora.
 */
import {
  API_PREFIX,
  ApproveTimesheetsInput,
  ApproveTimesheetsResult,
  CORRECTION_LOOKBACK_MONTHS,
  CreateTimeCorrectionInput,
  DecideTimeCorrectionInput,
  Health,
  MAX_ENTRIES_RANGE_DAYS,
  Me,
  ReconciliationReport,
  ReopenTimesheetInput,
  ReportEmailSettings,
  StartTimeEntryInput,
  StopTimeEntryInput,
  TaskTimeList,
  TeamCurrentList,
  TeamTimeEntriesList,
  TeamTimesheetList,
  TimeCorrection,
  TimeEntriesList,
  TimeEntry,
  Timesheet,
  UpdateReportEmailInput,
  type ErrorCode,
} from "@timotime/contracts";
import { z } from "zod";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type RouteTag = "System" | "Session" | "Time" | "Team" | "Timesheets" | "Reports";

/**
 * Wymagane uwierzytelnienie trasy:
 * - `false`: publiczna (bez tokenu i bez sesji),
 * - `"session"`: wyłącznie sesja BFF przeglądarki w ciasteczku `HttpOnly`,
 * - `"user"`: token użytkownika `Bearer` (aplikacja mobilna) albo sesja BFF przeglądarki.
 */
export type RouteAuth = false | "session" | "user";

export interface TagDefinition {
  name: RouteTag;
  description: string;
}

export const TAGS: readonly TagDefinition[] = [
  { name: "System", description: "Stan usługi TimoTime." },
  { name: "Session", description: "Dane zalogowanej osoby, firmy i możliwości widoczne w przeglądarce (BFF)." },
  { name: "Time", description: "Rejestracja i odczyt własnych wpisów czasu pracy." },
  { name: "Team", description: "Widok kierownika: bieżący status i wpisy zespołu w zakresie uprawnień." },
  {
    name: "Timesheets",
    description:
      "Miesiąc czasu pracy (K-11, ADR-0122): podsumowanie dzień po dniu, poprawki wpisów, zatwierdzanie i ponowne otwarcie.",
  },
  {
    name: "Reports",
    description:
      "Raport obecności i czasu na zadaniach z KivoTasks (K-10, ADR-0115): widok, pliki XLSX, PDF i CSV oraz e-mail z linkiem.",
  },
];

export type SuccessStatus = 200 | 201 | 204;
export type ErrorStatus = 401 | 403 | 404 | 409 | 422 | 429 | 500 | 503;
export type RouteErrors = Partial<Record<ErrorStatus, readonly ErrorCode[]>>;

export interface ParameterDefinition {
  name: string;
  in: "path" | "query";
  required: boolean;
  description: string;
  schema: z.ZodType;
}

export interface RouteDefinition {
  method: HttpMethod;
  /** Ścieżka w formacie OpenAPI (np. `/api/v1/time/entries`). */
  path: string;
  operationId: string;
  tag: RouteTag;
  summary: string;
  description?: string;
  auth: RouteAuth;
  /** Kod odpowiedzi sukcesu. */
  successStatus: SuccessStatus;
  /** Czy odpowiedź sukcesu jest owinięta w kopertę `{ data, meta, error }` (nie dotyczy 204). */
  envelope: boolean;
  /** Parametry ścieżki (`path`) i zapytania (`query`). */
  parameters?: readonly ParameterDefinition[];
  /** Nazwa i schemat treści żądania (dla POST/PUT/PATCH). */
  requestBodySchemaName?: string;
  requestBodySchema?: z.ZodType;
  requestBodyRequired?: boolean;
  requestBodyDescription?: string;
  /** Nazwa schematu danych w `components/schemas` (brak przy 204). */
  dataSchemaName?: string;
  dataSchema?: z.ZodType;
  /** Nazwa schematu odpowiedzi w `components/schemas` dla odpowiedzi z kopertą (np. `MeResponse`). */
  responseSchemaName?: string;
  /** Odpowiedź sukcesu jako plik poza kopertą JSON (np. `text/csv`). */
  binaryResponse?: { readonly contentTypes: readonly string[] };
  responseDescription: string;
  errors: RouteErrors;
}

/** Otwarty wpis czasu pracy zalogowanej osoby albo `null`, gdy aktualnie nic nie trwa. */
export const CurrentTimeEntry = TimeEntry.nullable();

const DateRangeParamSchema = z.string().min(1);

const RANGE_PARAMETERS: readonly ParameterDefinition[] = [
  {
    name: "from",
    in: "query",
    required: false,
    description:
      `Początek przedziału dat w formacie ISO 8601 (YYYY-MM-DD lub pełny znacznik czasu UTC). ` +
      `Domyślnie początek dzisiejszego dnia w UTC; maksymalna rozpiętość przedziału to ${MAX_ENTRIES_RANGE_DAYS} dni.`,
    schema: DateRangeParamSchema,
  },
  {
    name: "to",
    in: "query",
    required: false,
    description:
      `Koniec przedziału dat w formacie ISO 8601 (YYYY-MM-DD lub pełny znacznik czasu UTC). ` +
      `Domyślnie koniec dzisiejszego dnia w UTC; data końcowa nie może być wcześniejsza niż początkowa.`,
    schema: DateRangeParamSchema,
  },
];

const DATE_PARAM_SCHEMA = z.iso.date();
const PERIOD_PARAM_SCHEMA = z.string().regex(/^\d{4}-(W\d{2}|\d{2})$/);

const TASK_TIME_PARAMETERS: readonly ParameterDefinition[] = [
  {
    name: "from",
    in: "query",
    required: true,
    description: `Pierwszy dzień (YYYY-MM-DD, dzień w strefie czasowej firmy); maksymalnie ${MAX_ENTRIES_RANGE_DAYS} dni.`,
    schema: DATE_PARAM_SCHEMA,
  },
  {
    name: "to",
    in: "query",
    required: true,
    description: "Ostatni dzień włącznie (YYYY-MM-DD); nie może być wcześniejszy niż `from`.",
    schema: DATE_PARAM_SCHEMA,
  },
];

const PERIOD_PARAMETERS: readonly ParameterDefinition[] = [
  {
    name: "period",
    in: "query",
    required: false,
    description:
      "Tydzień ISO od poniedziałku (np. `2026-W51`) albo miesiąc kalendarzowy (np. `2026-12`) w strefie czasowej firmy. " +
      "Domyślnie bieżący tydzień.",
    schema: PERIOD_PARAM_SCHEMA,
  },
];

const RECONCILIATION_DESCRIPTION =
  "Dla każdej osoby w zakresie uprawnienia `timotime.reports.reconciliation` (`ORGANIZATION` albo poddrzewo jednostek " +
  "`UNIT`, jak widok zespołu): czas pracy z TimoTime (`WORK`, `REMOTE`, `BUSINESS_TRIP`, bez `BREAK`, podzielony na dni " +
  "w strefie firmy), dzienne sumy czasu na zadaniach z KivoTasks i różnica, a w rozbiciu na dni oznaczenia: praca bez " +
  "czasu na zadaniach, czas na zadaniach ponad czas pracy i nieobecność z HiraHR (bez rodzaju). Osoby bez danych " +
  "w okresie nie pojawiają się w raporcie.";

const MONTH_PARAMETER: ParameterDefinition = {
  name: "month",
  in: "path",
  required: true,
  description: "Miesiąc kalendarzowy w strefie czasowej firmy (np. `2026-11`); przyszły daje `422`.",
  schema: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
};
const EMPLOYEE_ID_PARAMETER: ParameterDefinition = {
  name: "employeeId",
  in: "path",
  required: true,
  description: "Pracownik z zakresu uprawnienia; osoba spoza zakresu daje `404`.",
  schema: z.uuid(),
};
const CORRECTION_ID_PARAMETER: ParameterDefinition = {
  name: "correctionId",
  in: "path",
  required: true,
  description: "Identyfikator poprawki.",
  schema: z.uuid(),
};

const USER_ERRORS = {
  401: ["UNAUTHENTICATED"],
  403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
  422: ["VALIDATION_FAILED"],
  500: ["INTERNAL_ERROR"],
  503: ["INTERNAL_ERROR"],
} as const satisfies RouteErrors;

const APPROVE_SCOPE_DESCRIPTION =
  "Wymaga `timotime.entries.approve`, w zakresie całej firmy albo poddrzewa jednostek. Własny miesiąc i własne " +
  "poprawki rozpatruje tylko osoba z zakresem całej firmy (`canDecide`).";

const XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const TIMESHEET_EXPORT_PARAMETERS: readonly ParameterDefinition[] = [
  MONTH_PARAMETER,
  {
    name: "rows",
    in: "query",
    required: false,
    description: "Jeden wiersz na osobę (`SUMMARY`, domyślnie) albo na osobę i dzień (`DAYS`).",
    schema: z.enum(["SUMMARY", "DAYS"]),
  },
];

const TIMESHEET_EXPORT_AUDIT_DESCRIPTION =
  "Wymaga też `timotime.reports.export` i zapisuje w dzienniku Core akcję `timotime.timesheet.exported` z formatem, " +
  "bez danych z pliku. " +
  APPROVE_SCOPE_DESCRIPTION;

const RECONCILIATION_EXPORT_AUDIT_DESCRIPTION =
  "Wymaga dodatkowo uprawnienia `timotime.reports.export` i zapisuje w dzienniku Core (`core:audit.write`) akcję " +
  "`timotime.report.reconciliation_exported`: kto, kiedy, za jaki okres, format, rodzaj zakresu i liczbę osób, " +
  "bez danych z raportu.";

export const ROUTES = {
  getHealth: {
    method: "GET",
    path: `${API_PREFIX}/health`,
    operationId: "getHealth",
    tag: "System",
    summary: "Stan usługi TimoTime",
    description: "Publiczna kontrola zdrowia serwera API bez sprawdzania bazy danych i MonoriseCore.",
    auth: false,
    successStatus: 200,
    envelope: true,
    dataSchemaName: "Health",
    dataSchema: Health,
    responseSchemaName: "HealthResponse",
    responseDescription: "Usługa działa.",
    errors: {
      500: ["INTERNAL_ERROR"],
    },
  },
  getMe: {
    method: "GET",
    path: `${API_PREFIX}/me`,
    operationId: "getMe",
    tag: "Session",
    summary: "Zalogowana osoba, firma i możliwości w TimoTime",
    description:
      "Zwraca profil osoby, firmy i listę dostępnych aplikacji (`apps`, ADR-0118) pobrane z MonoriseCore " +
      "(`GET /core/v1/me`) oraz pole `capabilities` wyliczone z migawki uprawnień produktu `timotime`. " +
      "Dostępne wyłącznie przez sesję BFF przeglądarki (ciasteczko); aplikacja mobilna z tokenem Bearer " +
      "otrzymuje `403 PERMISSION_DENIED`, bo pobiera profil bezpośrednio z Core API. Pole `support` ma tylko " +
      "operator Monorise w trybie wsparcia (ADR-0119).",
    auth: "session",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "Me",
    dataSchema: Me,
    responseSchemaName: "MeResponse",
    responseDescription: "Profil zalogowanej osoby, firma i możliwości w interfejsie.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getCurrentTimeEntry: {
    method: "GET",
    path: `${API_PREFIX}/time/current`,
    operationId: "getCurrentTimeEntry",
    tag: "Time",
    summary: "Bieżący otwarty wpis czasu pracy",
    description:
      "Zwraca aktualnie otwarty wpis zalogowanej osoby (`endedAt: null`) albo `null`. " +
      "Wymaga aktywnego dostępu do produktu `timotime` i uprawnienia `timotime.entries.read_own`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "CurrentTimeEntry",
    dataSchema: CurrentTimeEntry,
    responseSchemaName: "CurrentTimeEntryResponse",
    responseDescription: "Otwarty wpis czasu pracy albo null.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  startTimeEntry: {
    method: "POST",
    path: `${API_PREFIX}/time/start`,
    operationId: "startTimeEntry",
    tag: "Time",
    summary: "Rozpoczęcie nowego wpisu czasu pracy",
    description:
      "Otwiera nowy wpis czasu pracy wybranego rodzaju (`WORK`, `BREAK`, `REMOTE`, `BUSINESS_TRIP`). " +
      "Jeśli osoba ma już otwarty wpis, najpierw zamyka go w tej samej transakcji. Równoczesne wywołania " +
      "startu bez otwartego wpisu zwracają `409 CONFLICT`. Wymaga dostępu do produktu `timotime` i uprawnienia " +
      "`timotime.entries.write_own`.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "StartTimeEntryInput",
    requestBodySchema: StartTimeEntryInput,
    requestBodyRequired: true,
    requestBodyDescription: "Rodzaj nowego wpisu oraz opcjonalna notatka (do 500 znaków).",
    dataSchemaName: "TimeEntry",
    dataSchema: TimeEntry,
    responseSchemaName: "TimeEntryResponse",
    responseDescription: "Utworzony, otwarty wpis czasu pracy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  stopTimeEntry: {
    method: "POST",
    path: `${API_PREFIX}/time/stop`,
    operationId: "stopTimeEntry",
    tag: "Time",
    summary: "Zakończenie bieżącego wpisu czasu pracy",
    description:
      "Zamyka bieżący otwarty wpis zalogowanej osoby. Jeśli brak otwartego wpisu, zwraca `409 CONFLICT`. " +
      "Treść żądania jest opcjonalna (puste ciało lub `{}`). Wymaga dostępu do produktu `timotime` i uprawnienia " +
      "`timotime.entries.write_own`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    requestBodySchemaName: "StopTimeEntryInput",
    requestBodySchema: StopTimeEntryInput,
    requestBodyRequired: false,
    requestBodyDescription: "Opcjonalna notatka nadpisująca notatkę zamykanego wpisu (do 500 znaków).",
    dataSchemaName: "TimeEntry",
    dataSchema: TimeEntry,
    responseSchemaName: "TimeEntryResponse",
    responseDescription: "Zamknięty wpis czasu pracy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listTimeEntries: {
    method: "GET",
    path: `${API_PREFIX}/time/entries`,
    operationId: "listTimeEntries",
    tag: "Time",
    summary: "Własne wpisy czasu pracy w przedziale dat",
    description:
      `Zapytanie zakresowe (bez stronicowania kursorowego): zwraca wszystkie własne wpisy nakładające się na ` +
      `przedział [from, to] (maksymalnie ${MAX_ENTRIES_RANGE_DAYS} dni, domyślnie dzisiejszy dzień w UTC), ` +
      `łącznie ze zmianami nocnymi i wpisami nadal otwartymi. Wymaga dostępu do produktu \`timotime\` i uprawnienia ` +
      `\`timotime.entries.read_own\`.`,
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: RANGE_PARAMETERS,
    dataSchemaName: "TimeEntriesList",
    dataSchema: TimeEntriesList,
    responseSchemaName: "TimeEntriesListResponse",
    responseDescription: "Własne wpisy czasu pracy oraz wyliczone granice przedziału [from, to].",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getTeamCurrentEntries: {
    method: "GET",
    path: `${API_PREFIX}/team/current`,
    operationId: "getTeamCurrentEntries",
    tag: "Team",
    summary: "Kto z zespołu aktualnie pracuje i kto jest dzisiaj nieobecny",
    description:
      "Bieżący stan otwartych wpisów oraz dzisiejszych zatwierdzonych nieobecności (z HiraHR, bez rodzaju nieobecności) " +
      "pracowników objętych zakresem uprawnienia `timotime.entries.read` (`ORGANIZATION` albo poddrzewo jednostek `UNIT`; " +
      "zapytanie nie jest stronicowane kursorowo). Dane pracownika pochodzą z Core Directory, a baza wymusza separację firmy przez RLS (`withTeamScope`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "TeamCurrentList",
    dataSchema: TeamCurrentList,
    responseSchemaName: "TeamCurrentListResponse",
    responseDescription:
      "Lista aktualnie otwartych wpisów oraz dzisiejszych nieobecności pracowników w zakresie kierownika.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listTeamTimeEntries: {
    method: "GET",
    path: `${API_PREFIX}/team/entries`,
    operationId: "listTeamTimeEntries",
    tag: "Team",
    summary: "Wpisy czasu pracy i nieobecności zespołu w przedziale dat",
    description:
      `Zapytanie zakresowe (bez stronicowania kursorowego): zwraca wpisy czasu pracy oraz zatwierdzone nieobecności ` +
      `(z HiraHR, bez rodzaju nieobecności) pracowników z zakresu uprawnienia \`timotime.entries.read\` nakładające się na ` +
      `przedział [from, to] (maksymalnie ${MAX_ENTRIES_RANGE_DAYS} dni, domyślnie dzisiejszy dzień w UTC), łącznie ze ` +
      `zmianami nocnymi i wpisami otwartymi. Wymaga dostępu do produktu \`timotime\` i uprawnienia \`timotime.entries.read\`.`,
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: RANGE_PARAMETERS,
    dataSchemaName: "TeamTimeEntriesList",
    dataSchema: TeamTimeEntriesList,
    responseSchemaName: "TeamTimeEntriesListResponse",
    responseDescription: "Wpisy czasu pracy, nieobecności zespołu oraz wyliczone granice przedziału [from, to].",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listMyTaskTime: {
    method: "GET",
    path: `${API_PREFIX}/time/task-time`,
    operationId: "listMyTaskTime",
    tag: "Time",
    summary: "Własny czas na zadaniach z KivoTasks w przedziale dni",
    description:
      "Dzienne sumy czasu zalogowanej osoby na zadaniach w KivoTasks (K-10, ADR-0115), odebrane z kanału zdarzeń Core. " +
      "Zwraca tylko dni z zapisaną sumą (także 0 po usunięciu wpisów). Wymaga dostępu do produktu `timotime` " +
      "i uprawnienia `timotime.entries.read_own`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: TASK_TIME_PARAMETERS,
    dataSchemaName: "TaskTimeList",
    dataSchema: TaskTimeList,
    responseSchemaName: "TaskTimeListResponse",
    responseDescription: "Dzienne sumy czasu na zadaniach w przedziale.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getMyTimesheet: {
    method: "GET",
    path: `${API_PREFIX}/time/months/{month}`,
    operationId: "getMyTimesheet",
    tag: "Timesheets",
    summary: "Własny miesiąc czasu pracy",
    description:
      "Dni miesiąca w strefie firmy z czasem pracy bez przerw, normą z wymiaru pracy i kalendarza firmy, nadgodzinami, " +
      "godzinami nocnymi (21:00 do 7:00), dniami wolnymi i nieobecnościami z HiraHR (bez rodzaju), a do tego wpisy " +
      "i poprawki. Zatwierdzony miesiąc pochodzi z zapisanego zatwierdzenia. Wymaga `timotime.entries.read_own`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [MONTH_PARAMETER],
    dataSchemaName: "Timesheet",
    dataSchema: Timesheet,
    responseSchemaName: "TimesheetResponse",
    responseDescription: "Miesiąc zalogowanej osoby.",
    errors: { ...USER_ERRORS, 404: ["NOT_FOUND"] },
  },
  createTimeCorrection: {
    method: "POST",
    path: `${API_PREFIX}/time/corrections`,
    operationId: "createTimeCorrection",
    tag: "Timesheets",
    summary: "Zgłoszenie poprawki własnego wpisu",
    description:
      "Dodanie (`ADD`), zmiana (`CHANGE`) albo usunięcie (`REMOVE`) zakończonego wpisu, z powodem. Wpis zmienia się " +
      `dopiero po przyjęciu. Poprawka sięga najwyżej ${CORRECTION_LOOKBACK_MONTHS} miesięcy wstecz. Zatwierdzony ` +
      "miesiąc, nakładanie się wpisów, trwający wpis i druga poprawka tego samego wpisu dają `409`. Wymaga " +
      "`timotime.entries.write_own`.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateTimeCorrectionInput",
    requestBodySchema: CreateTimeCorrectionInput,
    requestBodyRequired: true,
    requestBodyDescription: "Poprawka i jej powód.",
    dataSchemaName: "TimeCorrection",
    dataSchema: TimeCorrection,
    responseSchemaName: "TimeCorrectionResponse",
    responseDescription: "Zgłoszona poprawka.",
    errors: { ...USER_ERRORS, 404: ["NOT_FOUND"], 409: ["CONFLICT"] },
  },
  withdrawTimeCorrection: {
    method: "POST",
    path: `${API_PREFIX}/time/corrections/{correctionId}/withdraw`,
    operationId: "withdrawTimeCorrection",
    tag: "Timesheets",
    summary: "Wycofanie własnej poprawki",
    description: "Tylko poprawka, która czeka na decyzję; inna daje `409`. Wymaga `timotime.entries.write_own`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [CORRECTION_ID_PARAMETER],
    dataSchemaName: "TimeCorrection",
    dataSchema: TimeCorrection,
    responseSchemaName: "TimeCorrectionResponse",
    responseDescription: "Wycofana poprawka.",
    errors: { ...USER_ERRORS, 404: ["NOT_FOUND"], 409: ["CONFLICT"] },
  },
  listTeamTimesheets: {
    method: "GET",
    path: `${API_PREFIX}/team/months/{month}`,
    operationId: "listTeamTimesheets",
    tag: "Timesheets",
    summary: "Miesiąc zespołu",
    description:
      "Stan miesiąca, sumy, liczba czekających poprawek i przeszkody w zatwierdzeniu (`blockers`) osób z zakresu: " +
      "pracujących z kontem Monorise oraz byłych, które mają dane w tym miesiącu. " +
      APPROVE_SCOPE_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [MONTH_PARAMETER],
    dataSchemaName: "TeamTimesheetList",
    dataSchema: TeamTimesheetList,
    responseSchemaName: "TeamTimesheetListResponse",
    responseDescription: "Osoby z zakresu według nazwiska.",
    errors: USER_ERRORS,
  },
  exportTeamTimesheets: {
    method: "GET",
    path: `${API_PREFIX}/team/months/{month}/csv`,
    operationId: "exportTeamTimesheets",
    tag: "Timesheets",
    summary: "Plik CSV z miesiącem zespołu",
    description:
      "Plik dla polskiego Excela (UTF-8 z BOM, średnik, minuty) ze stanem miesiąca każdej osoby. " +
      TIMESHEET_EXPORT_AUDIT_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: false,
    parameters: TIMESHEET_EXPORT_PARAMETERS,
    binaryResponse: { contentTypes: ["text/csv"] },
    responseDescription: "Plik CSV do pobrania (`Content-Disposition: attachment`).",
    errors: USER_ERRORS,
  },
  exportTeamTimesheetsXlsx: {
    method: "GET",
    path: `${API_PREFIX}/team/months/{month}/xlsx`,
    operationId: "exportTeamTimesheetsXlsx",
    tag: "Timesheets",
    summary: "Plik Excel (XLSX) z miesiącem zespołu",
    description:
      "Arkusz Excel ze stanem miesiąca każdej osoby, datami, godzinami i autofiltrem. " +
      TIMESHEET_EXPORT_AUDIT_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: false,
    parameters: TIMESHEET_EXPORT_PARAMETERS,
    binaryResponse: { contentTypes: [XLSX_CONTENT_TYPE] },
    responseDescription: "Plik XLSX do pobrania (`Content-Disposition: attachment`).",
    errors: USER_ERRORS,
  },
  exportTeamTimesheetsPdf: {
    method: "GET",
    path: `${API_PREFIX}/team/months/{month}/pdf`,
    operationId: "exportTeamTimesheetsPdf",
    tag: "Timesheets",
    summary: "Plik PDF z miesiącem zespołu",
    description:
      "Tabela A4 poziomo ze stanem miesiąca każdej osoby, powtarzanym nagłówkiem i stopką. " +
      TIMESHEET_EXPORT_AUDIT_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: false,
    parameters: TIMESHEET_EXPORT_PARAMETERS,
    binaryResponse: { contentTypes: ["application/pdf"] },
    responseDescription: "Plik PDF do pobrania (`Content-Disposition: attachment`).",
    errors: USER_ERRORS,
  },
  approveTimesheets: {
    method: "POST",
    path: `${API_PREFIX}/team/months/{month}/approve`,
    operationId: "approveTimesheets",
    tag: "Timesheets",
    summary: "Zatwierdzenie miesiąca jednej osoby albo wielu naraz",
    description:
      "Każda osoba ma osobny wynik (`outcome`), więc przeszkoda u jednej nie zatrzymuje pozostałych. Zatwierdzić można " +
      "zakończony miesiąc osoby z wymiarem pracy, bez trwającego wpisu i bez czekających poprawek. Zatwierdzenie zamyka " +
      "wpisy miesiąca i wysyła zdarzenie `timotime.timesheet.approved`. " +
      APPROVE_SCOPE_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [MONTH_PARAMETER],
    requestBodySchemaName: "ApproveTimesheetsInput",
    requestBodySchema: ApproveTimesheetsInput,
    requestBodyRequired: true,
    requestBodyDescription: "Osoby do zatwierdzenia.",
    dataSchemaName: "ApproveTimesheetsResult",
    dataSchema: ApproveTimesheetsResult,
    responseSchemaName: "ApproveTimesheetsResultResponse",
    responseDescription: "Wynik każdej osoby.",
    errors: USER_ERRORS,
  },
  getTeamTimesheet: {
    method: "GET",
    path: `${API_PREFIX}/team/months/{month}/employees/{employeeId}`,
    operationId: "getTeamTimesheet",
    tag: "Timesheets",
    summary: "Miesiąc jednej osoby z zespołu",
    description: "Dni, wpisy i poprawki, w tym samym kształcie co własny miesiąc. " + APPROVE_SCOPE_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [MONTH_PARAMETER, EMPLOYEE_ID_PARAMETER],
    dataSchemaName: "Timesheet",
    dataSchema: Timesheet,
    responseSchemaName: "TimesheetResponse",
    responseDescription: "Miesiąc wskazanej osoby.",
    errors: { ...USER_ERRORS, 404: ["NOT_FOUND"] },
  },
  reopenTimesheet: {
    method: "POST",
    path: `${API_PREFIX}/team/months/{month}/employees/{employeeId}/reopen`,
    operationId: "reopenTimesheet",
    tag: "Timesheets",
    summary: "Ponowne otwarcie zatwierdzonego miesiąca",
    description:
      "Odblokowuje wpisy miesiąca. Powód trafia do dziennika firmy w Core (`timotime.timesheet.reopened`), a zdarzenie " +
      "o tej samej nazwie go nie zawiera. Miesiąc, który nie jest zatwierdzony, daje `409`. " +
      APPROVE_SCOPE_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [MONTH_PARAMETER, EMPLOYEE_ID_PARAMETER],
    requestBodySchemaName: "ReopenTimesheetInput",
    requestBodySchema: ReopenTimesheetInput,
    requestBodyRequired: true,
    requestBodyDescription: "Powód ponownego otwarcia.",
    dataSchemaName: "Timesheet",
    dataSchema: Timesheet,
    responseSchemaName: "TimesheetResponse",
    responseDescription: "Otwarty miesiąc.",
    errors: { ...USER_ERRORS, 404: ["NOT_FOUND"], 409: ["CONFLICT"] },
  },
  decideTimeCorrection: {
    method: "POST",
    path: `${API_PREFIX}/team/corrections/{correctionId}/decision`,
    operationId: "decideTimeCorrection",
    tag: "Timesheets",
    summary: "Przyjęcie albo odrzucenie poprawki",
    description:
      "Przyjęcie (`ACCEPT`) zapisuje wpis dokładnie na wartości z poprawki; odrzucenie (`REJECT`) wymaga powodu. " +
      "Rozpatrzona poprawka, zatwierdzony miesiąc i nakładanie się wpisów dają `409`. " +
      APPROVE_SCOPE_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [CORRECTION_ID_PARAMETER],
    requestBodySchemaName: "DecideTimeCorrectionInput",
    requestBodySchema: DecideTimeCorrectionInput,
    requestBodyRequired: true,
    requestBodyDescription: "Decyzja i powód odrzucenia.",
    dataSchemaName: "TimeCorrection",
    dataSchema: TimeCorrection,
    responseSchemaName: "TimeCorrectionResponse",
    responseDescription: "Rozpatrzona poprawka.",
    errors: { ...USER_ERRORS, 404: ["NOT_FOUND"], 409: ["CONFLICT"] },
  },
  getReconciliationReport: {
    method: "GET",
    path: `${API_PREFIX}/reports/reconciliation`,
    operationId: "getReconciliationReport",
    tag: "Reports",
    summary: "Raport „Obecność a czas na zadaniach” za tydzień albo miesiąc",
    description: RECONCILIATION_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: PERIOD_PARAMETERS,
    dataSchemaName: "ReconciliationReport",
    dataSchema: ReconciliationReport,
    responseSchemaName: "ReconciliationReportResponse",
    responseDescription: "Raport z sumami osób i okresu oraz rozbiciem na dni.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  exportReconciliationReport: {
    method: "GET",
    path: `${API_PREFIX}/reports/reconciliation/csv`,
    operationId: "exportReconciliationReport",
    tag: "Reports",
    summary: "Plik CSV raportu „Obecność a czas na zadaniach”",
    description:
      "Ten sam raport w pliku CSV dla polskiego Excela (UTF-8 z BOM, średnik, jeden wiersz na osobę i dzień, minuty). " +
      RECONCILIATION_EXPORT_AUDIT_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: false,
    parameters: PERIOD_PARAMETERS,
    binaryResponse: { contentTypes: ["text/csv"] },
    responseDescription: "Plik CSV do pobrania (`Content-Disposition: attachment`).",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  exportReconciliationXlsx: {
    method: "GET",
    path: `${API_PREFIX}/reports/reconciliation/xlsx`,
    operationId: "exportReconciliationXlsx",
    tag: "Reports",
    summary: "Plik Excel (XLSX) raportu „Obecność a czas na zadaniach”",
    description:
      "Ten sam raport w arkuszu Excel (jeden wiersz na osobę i dzień, daty, format godzin i autofiltr). " +
      RECONCILIATION_EXPORT_AUDIT_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: false,
    parameters: PERIOD_PARAMETERS,
    binaryResponse: { contentTypes: [XLSX_CONTENT_TYPE] },
    responseDescription: "Plik XLSX do pobrania (`Content-Disposition: attachment`).",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  exportReconciliationPdf: {
    method: "GET",
    path: `${API_PREFIX}/reports/reconciliation/pdf`,
    operationId: "exportReconciliationPdf",
    tag: "Reports",
    summary: "Plik PDF raportu „Obecność a czas na zadaniach”",
    description:
      "Ten sam raport w pliku PDF (A4 poziomo, jeden wiersz na osobę i dzień, powtarzany nagłówek i stopka). " +
      RECONCILIATION_EXPORT_AUDIT_DESCRIPTION,
    auth: "user",
    successStatus: 200,
    envelope: false,
    parameters: PERIOD_PARAMETERS,
    binaryResponse: { contentTypes: ["application/pdf"] },
    responseDescription: "Plik PDF do pobrania (`Content-Disposition: attachment`).",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getReportEmail: {
    method: "GET",
    path: `${API_PREFIX}/me/report-email`,
    operationId: "getReportEmail",
    tag: "Reports",
    summary: "Ustawienie e-maila z raportem",
    description:
      "Własne ustawienie e-maila z linkiem do raportu albo `null` (domyślnie wyłączony). Wymaga uprawnienia " +
      "`timotime.reports.reconciliation`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "ReportEmailSettingsOrNull",
    dataSchema: ReportEmailSettings.nullable(),
    responseSchemaName: "ReportEmailSettingsOrNullResponse",
    responseDescription: "Ustawienie e-maila albo null.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateReportEmail: {
    method: "PUT",
    path: `${API_PREFIX}/me/report-email`,
    operationId: "updateReportEmail",
    tag: "Reports",
    summary: "Włączenie albo zmiana e-maila z raportem",
    description:
      "Co tydzień w wybrany dzień tygodnia (`WEEKLY`, `weekday` 1–7) albo co miesiąc w wybrany dzień (`MONTHLY`, " +
      "`monthDay` 1–28), o 9:00 w strefie czasowej firmy, za poprzedni tydzień albo miesiąc. E-mail idzie przez " +
      "powiadomienia Core w kategorii `timotime.reports` i zawiera tylko link do raportu, bez liczb i nazwisk. " +
      "Wymaga uprawnienia `timotime.reports.reconciliation`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    requestBodySchemaName: "UpdateReportEmailInput",
    requestBodySchema: UpdateReportEmailInput,
    requestBodyRequired: true,
    requestBodyDescription: "Częstotliwość i dzień wysyłki.",
    dataSchemaName: "ReportEmailSettings",
    dataSchema: ReportEmailSettings,
    responseSchemaName: "ReportEmailSettingsResponse",
    responseDescription: "Zapisane ustawienie e-maila.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteReportEmail: {
    method: "DELETE",
    path: `${API_PREFIX}/me/report-email`,
    operationId: "deleteReportEmail",
    tag: "Reports",
    summary: "Wyłączenie e-maila z raportem",
    description: "Usuwa własne ustawienie e-maila. Wymaga uprawnienia `timotime.reports.reconciliation`.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    responseDescription: "E-mail z raportem wyłączony.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
} as const satisfies Record<string, RouteDefinition>;

export const ROUTE_LIST: readonly RouteDefinition[] = Object.values(ROUTES);
