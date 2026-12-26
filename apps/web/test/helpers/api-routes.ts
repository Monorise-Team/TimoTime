/** Wszystkie trasy API TimoTime dla testów zgodności z kontraktem produktu, także w trybie wsparcia. */
import type { ProductContractBaseConfig } from "@monorise-team/testing";
import { NextRequest } from "next/server";
import * as health from "@/app/api/v1/health/route";
import * as reportEmail from "@/app/api/v1/me/report-email/route";
import * as me from "@/app/api/v1/me/route";
import * as reconciliationCsv from "@/app/api/v1/reports/reconciliation/csv/route";
import * as reconciliationPdf from "@/app/api/v1/reports/reconciliation/pdf/route";
import * as reconciliation from "@/app/api/v1/reports/reconciliation/route";
import * as reconciliationXlsx from "@/app/api/v1/reports/reconciliation/xlsx/route";
import * as correctionDecision from "@/app/api/v1/team/corrections/[correctionId]/decision/route";
import * as teamCurrent from "@/app/api/v1/team/current/route";
import * as teamEntries from "@/app/api/v1/team/entries/route";
import * as monthApprove from "@/app/api/v1/team/months/[month]/approve/route";
import * as monthCsv from "@/app/api/v1/team/months/[month]/csv/route";
import * as monthReopen from "@/app/api/v1/team/months/[month]/employees/[employeeId]/reopen/route";
import * as monthEmployee from "@/app/api/v1/team/months/[month]/employees/[employeeId]/route";
import * as monthPdf from "@/app/api/v1/team/months/[month]/pdf/route";
import * as teamMonth from "@/app/api/v1/team/months/[month]/route";
import * as monthXlsx from "@/app/api/v1/team/months/[month]/xlsx/route";
import * as correctionWithdraw from "@/app/api/v1/time/corrections/[correctionId]/withdraw/route";
import * as corrections from "@/app/api/v1/time/corrections/route";
import * as current from "@/app/api/v1/time/current/route";
import * as entries from "@/app/api/v1/time/entries/route";
import * as myMonth from "@/app/api/v1/time/months/[month]/route";
import * as start from "@/app/api/v1/time/start/route";
import * as stop from "@/app/api/v1/time/stop/route";
import * as taskTime from "@/app/api/v1/time/task-time/route";

/** Dowolny identyfikator w ścieżce: odmowy uwierzytelnienia i uprawnień kończą się przed bazą. */
const PATH_ID = "01a29d32-1d44-712b-89c4-848c882f945a";
const CORRECTION_BODY = { action: "REMOVE", entryId: PATH_ID, reason: "Wpis dodany przez pomyłkę" };

type NextRouteHandler = (
  request: NextRequest,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- trasy mają różne parametry ścieżki
  context: { params: Promise<any> },
) => Promise<Response>;

export const ROUTE_HANDLERS: Readonly<Record<string, NextRouteHandler>> = {
  "GET /api/v1/health": health.GET,
  "GET /api/v1/me": me.GET,
  "GET /api/v1/time/current": current.GET,
  "POST /api/v1/time/start": start.POST,
  "POST /api/v1/time/stop": stop.POST,
  "GET /api/v1/time/entries": entries.GET,
  "GET /api/v1/team/current": teamCurrent.GET,
  "GET /api/v1/team/entries": teamEntries.GET,
  "GET /api/v1/time/task-time": taskTime.GET,
  "GET /api/v1/time/months/{month}": myMonth.GET,
  "POST /api/v1/time/corrections": corrections.POST,
  "POST /api/v1/time/corrections/{correctionId}/withdraw": correctionWithdraw.POST,
  "GET /api/v1/team/months/{month}": teamMonth.GET,
  "GET /api/v1/team/months/{month}/csv": monthCsv.GET,
  "GET /api/v1/team/months/{month}/xlsx": monthXlsx.GET,
  "GET /api/v1/team/months/{month}/pdf": monthPdf.GET,
  "POST /api/v1/team/months/{month}/approve": monthApprove.POST,
  "GET /api/v1/team/months/{month}/employees/{employeeId}": monthEmployee.GET,
  "POST /api/v1/team/months/{month}/employees/{employeeId}/reopen": monthReopen.POST,
  "POST /api/v1/team/corrections/{correctionId}/decision": correctionDecision.POST,
  "GET /api/v1/reports/reconciliation": reconciliation.GET,
  "GET /api/v1/reports/reconciliation/csv": reconciliationCsv.GET,
  "GET /api/v1/reports/reconciliation/xlsx": reconciliationXlsx.GET,
  "GET /api/v1/reports/reconciliation/pdf": reconciliationPdf.GET,
  "GET /api/v1/me/report-email": reportEmail.GET,
  "PUT /api/v1/me/report-email": reportEmail.PUT,
  "DELETE /api/v1/me/report-email": reportEmail.DELETE,
};

/** Dopasowuje ścieżkę żądania do trasy katalogu, np. `/time/months/2026-11` do `/time/months/{month}`. */
function matchRoute(key: string): { handler: NextRouteHandler; params: Record<string, string> } | null {
  for (const [pattern, handler] of Object.entries(ROUTE_HANDLERS)) {
    const match = new RegExp(`^${pattern.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)")}$`).exec(key);
    if (match) return { handler, params: { ...match.groups } };
  }
  return null;
}

export async function dispatchNextRoute(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const key = `${request.method.toUpperCase()} ${url.pathname}`;
  const matched = matchRoute(key);
  if (!matched) {
    return new Response(
      JSON.stringify({
        data: null,
        meta: { requestId: "req_dispatch_404" },
        error: { code: "NOT_FOUND", message: `Nieznana trasa API: ${key}`, details: [] },
      }),
      { status: 404, headers: { "content-type": "application/json" } },
    );
  }

  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.text();
  const nextRequest = new NextRequest(request.url, {
    method: request.method,
    headers: request.headers,
    ...(body !== undefined && body.length > 0 ? { body } : {}),
  });
  return matched.handler(nextRequest, { params: Promise.resolve(matched.params) });
}

/** Wywołania każdej trasy wymagającej logowania. */
export const CONTRACT_ROUTES: ProductContractBaseConfig["routes"] = [
  { method: "GET", path: "/api/v1/time/current" },
  { method: "POST", path: "/api/v1/time/start", body: { kind: "WORK" } },
  { method: "POST", path: "/api/v1/time/stop", body: {} },
  { method: "GET", path: "/api/v1/time/entries" },
  { method: "GET", path: "/api/v1/team/current" },
  { method: "GET", path: "/api/v1/team/entries" },
  { method: "GET", path: "/api/v1/time/task-time" },
  { method: "GET", path: "/api/v1/time/months/2026-11" },
  { method: "POST", path: "/api/v1/time/corrections", body: CORRECTION_BODY },
  { method: "POST", path: `/api/v1/time/corrections/${PATH_ID}/withdraw` },
  { method: "GET", path: "/api/v1/team/months/2026-11" },
  { method: "GET", path: "/api/v1/team/months/2026-11/csv" },
  { method: "GET", path: "/api/v1/team/months/2026-11/xlsx" },
  { method: "GET", path: "/api/v1/team/months/2026-11/pdf" },
  { method: "POST", path: "/api/v1/team/months/2026-11/approve", body: { employeeIds: [PATH_ID] } },
  { method: "GET", path: `/api/v1/team/months/2026-11/employees/${PATH_ID}` },
  {
    method: "POST",
    path: `/api/v1/team/months/2026-11/employees/${PATH_ID}/reopen`,
    body: { reason: "Brakujący wpis" },
  },
  { method: "POST", path: `/api/v1/team/corrections/${PATH_ID}/decision`, body: { decision: "ACCEPT" } },
  { method: "GET", path: "/api/v1/reports/reconciliation" },
  { method: "GET", path: "/api/v1/reports/reconciliation/csv" },
  { method: "GET", path: "/api/v1/reports/reconciliation/xlsx" },
  { method: "GET", path: "/api/v1/reports/reconciliation/pdf" },
  { method: "GET", path: "/api/v1/me/report-email" },
  { method: "PUT", path: "/api/v1/me/report-email", body: { frequency: "WEEKLY", weekday: 1 } },
  { method: "DELETE", path: "/api/v1/me/report-email" },
  // Trasa BFF `/me` zwraca profil i capabilities nawet przed włączeniem TimoTime i nie wymaga osobnego uprawnienia
  { method: "GET", path: "/api/v1/me", skipPermissionCheck: true, skipProductAccessCheck: true },
];
