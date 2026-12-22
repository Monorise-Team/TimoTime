/**
 * Typowany klient API TimoTime dla przeglądarki i telefonu (Expo). Przeglądarka używa
 * ciasteczka sesji (BFF, ADR-0050), aplikacja na telefon tokenu z systemowego sejfu (`getToken`).
 */
import {
  API_PREFIX,
  type ApiErrorBody,
  type ApiResponse,
  type ApproveTimesheetsInput,
  type ApproveTimesheetsResult,
  type CreateTimeCorrectionInput,
  type DecideTimeCorrectionInput,
  type ErrorCode,
  type Me,
  type ReconciliationQuery,
  type ReconciliationReport,
  type ReopenTimesheetInput,
  type ReportEmailSettings,
  type StartTimeEntryInput,
  type StopTimeEntryInput,
  type TaskTimeList,
  type TaskTimeQuery,
  type TeamCurrentList,
  type TeamTimeEntriesList,
  type TeamTimesheetList,
  type TimeCorrection,
  type TimeEntriesList,
  type TimeEntriesQuery,
  type TimeEntry,
  type Timesheet,
  type TimesheetExportQuery,
  type UpdateReportEmailInput,
} from "@timotime/contracts";

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: ApiErrorBody["details"];

  constructor(status: number, body: ApiErrorBody) {
    super(body.message);
    this.name = "ApiError";
    this.code = body.code;
    this.status = status;
    this.details = body.details;
  }
}

export interface ClientOptions {
  /** Adres serwera, np. `https://time.monorise.studio`; pusty w przeglądarce (ten sam adres). */
  baseUrl?: string;
  /** Token aplikacji na telefon; przeglądarka go nie ma (ciasteczko). */
  getToken?: () => string | null | Promise<string | null>;
  fetch?: typeof fetch;
}

export type TimoTimeClient = ReturnType<typeof createClient>;

export function createClient({ baseUrl = "", getToken, fetch: fetchImpl = fetch }: ClientOptions = {}) {
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const token = getToken ? await getToken() : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${API_PREFIX}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: getToken ? "omit" : "same-origin",
      });
    } catch {
      throw new ApiError(0, { code: "INTERNAL_ERROR", message: "Brak połączenia z serwerem TimoTime", details: [] });
    }
    if (response.status === 204) return undefined as T;
    const payload = (await response.json().catch(() => null)) as ApiResponse<T> | null;
    if (!response.ok || !payload || payload.error) {
      throw new ApiError(
        response.status,
        payload?.error ?? { code: "INTERNAL_ERROR", message: `Błąd serwera (${response.status})`, details: [] },
      );
    }
    return payload.data as T;
  }

  return {
    session: {
      me: () => request<Me>("GET", "/me"),
      /**
       * Wylogowanie w przeglądarce (BFF): serwer kończy sesję i unieważnia token w Core. Odpowiedź to
       * przekierowanie, którego nie śledzimy; potem wystarczy ponownie zapytać o `me`.
       */
      signOut: async () => {
        await fetchImpl(`${baseUrl}/api/auth/sign-out`, {
          method: "POST",
          credentials: "same-origin",
          redirect: "manual",
        });
      },
    },
    time: {
      current: () => request<TimeEntry | null>("GET", "/time/current"),
      start: (input: StartTimeEntryInput) => request<TimeEntry>("POST", "/time/start", input),
      stop: (input?: StopTimeEntryInput) => request<TimeEntry>("POST", "/time/stop", input ?? {}),
      entries: (range?: TimeEntriesQuery) => {
        const params = new URLSearchParams();
        if (range?.from) params.set("from", range.from);
        if (range?.to) params.set("to", range.to);
        const query = params.toString();
        return request<TimeEntriesList>("GET", `/time/entries${query ? `?${query}` : ""}`);
      },
      /** Własne dzienne sumy czasu na zadaniach z KivoTasks (K-10, ADR-0115), dni `YYYY-MM-DD` włącznie. */
      taskTime: (range: TaskTimeQuery) =>
        request<TaskTimeList>(
          "GET",
          `/time/task-time?${new URLSearchParams({ from: range.from, to: range.to }).toString()}`,
        ),
      /** Własny miesiąc (`2026-11`) z dniami, wpisami i poprawkami (K-11, ADR-0122). */
      month: (month: string) => request<Timesheet>("GET", `/time/months/${month}`),
      createCorrection: (input: CreateTimeCorrectionInput) =>
        request<TimeCorrection>("POST", "/time/corrections", input),
      withdrawCorrection: (correctionId: string) =>
        request<TimeCorrection>("POST", `/time/corrections/${correctionId}/withdraw`),
    },
    reports: {
      /** Raport „Obecność a czas na zadaniach” za tydzień (`2026-W51`) albo miesiąc (`2026-12`). */
      reconciliation: (query?: ReconciliationQuery) =>
        request<ReconciliationReport>(
          "GET",
          `/reports/reconciliation${query?.period ? `?period=${encodeURIComponent(query.period)}` : ""}`,
        ),
      /** Adres pliku CSV raportu do pobrania w przeglądarce (ciasteczko sesji). */
      reconciliationCsvUrl: (query?: ReconciliationQuery) =>
        `${baseUrl}${API_PREFIX}/reports/reconciliation/csv${query?.period ? `?period=${encodeURIComponent(query.period)}` : ""}`,
      /** Ustawienie e-maila z raportem albo `null` (wyłączony). */
      email: () => request<ReportEmailSettings | null>("GET", "/me/report-email"),
      setEmail: (input: UpdateReportEmailInput) => request<ReportEmailSettings>("PUT", "/me/report-email", input),
      disableEmail: () => request<void>("DELETE", "/me/report-email"),
    },
    team: {
      current: () => request<TeamCurrentList>("GET", "/team/current"),
      entries: (range?: TimeEntriesQuery) => {
        const params = new URLSearchParams();
        if (range?.from) params.set("from", range.from);
        if (range?.to) params.set("to", range.to);
        const query = params.toString();
        return request<TeamTimeEntriesList>("GET", `/team/entries${query ? `?${query}` : ""}`);
      },
      /** Miesiąc osób w zakresie `timotime.entries.approve` (K-11, ADR-0122). */
      months: (month: string) => request<TeamTimesheetList>("GET", `/team/months/${month}`),
      month: (month: string, employeeId: string) =>
        request<Timesheet>("GET", `/team/months/${month}/employees/${employeeId}`),
      approve: (month: string, input: ApproveTimesheetsInput) =>
        request<ApproveTimesheetsResult>("POST", `/team/months/${month}/approve`, input),
      reopen: (month: string, employeeId: string, input: ReopenTimesheetInput) =>
        request<Timesheet>("POST", `/team/months/${month}/employees/${employeeId}/reopen`, input),
      decideCorrection: (correctionId: string, input: DecideTimeCorrectionInput) =>
        request<TimeCorrection>("POST", `/team/corrections/${correctionId}/decision`, input),
      /** Adres pliku CSV z miesiącem zespołu do pobrania w przeglądarce (ciasteczko sesji). */
      monthCsvUrl: (month: string, rows: TimesheetExportQuery["rows"] = "SUMMARY") =>
        `${baseUrl}${API_PREFIX}/team/months/${month}/csv?rows=${rows}`,
    },
  };
}

export {
  TIME_ENTRY_KIND_LABELS,
  TIME_ENTRY_KINDS,
  type Capabilities,
  type Me,
  type ReconciliationDay,
  type ReconciliationFlag,
  type ReconciliationPerson,
  type ReconciliationQuery,
  type ReconciliationReport,
  type ReconciliationTotals,
  type ReportEmailFrequency,
  type ReportEmailSettings,
  type StartTimeEntryInput,
  type StopTimeEntryInput,
  type ApproveTimesheetsInput,
  type ApproveTimesheetsResult,
  type CreateTimeCorrectionInput,
  type DecideTimeCorrectionInput,
  type ReopenTimesheetInput,
  type TaskTimeDay,
  type TaskTimeList,
  type TaskTimeQuery,
  type TeamAbsence,
  type TeamCurrentList,
  type TeamEmployee,
  type TeamTimeEntriesList,
  type TeamTimeEntry,
  type TeamTimesheet,
  type TeamTimesheetList,
  type TimeCorrection,
  type TimeCorrectionAction,
  type TimeCorrectionStatus,
  type TimeEntriesList,
  type TimeEntriesQuery,
  type TimeEntry,
  type TimeEntryKind,
  type Timesheet,
  type TimesheetBlocker,
  type TimesheetDay,
  type TimesheetExportQuery,
  type TimesheetState,
  type TimesheetTotals,
  type UpdateReportEmailInput,
} from "@timotime/contracts";

export {
  createAppSession,
  SessionExpiredError,
  type AppSession,
  type AppTokens,
  type SignInProvider,
  type StoredAccessToken,
  type TokenStore,
} from "./session.js";
