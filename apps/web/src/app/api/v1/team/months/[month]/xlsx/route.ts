import { TimesheetExportQuery, TimesheetMonthKey } from "@timotime/contracts";
import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { exportTeamTimesheets } from "@/server/timesheets";

export const dynamic = "force-dynamic";

export const GET = route<{ month: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const query = TimesheetExportQuery.parse({ rows: request.nextUrl.searchParams.get("rows") ?? undefined });
  return exportTeamTimesheets(caller, TimesheetMonthKey.parse(params.month), query, { format: "xlsx" });
});
