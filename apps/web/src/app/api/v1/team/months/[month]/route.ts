import { TimesheetMonthKey } from "@timotime/contracts";
import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { listTeamTimesheets } from "@/server/timesheets";

export const dynamic = "force-dynamic";

export const GET = route<{ month: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  return listTeamTimesheets(caller, TimesheetMonthKey.parse(params.month));
});
