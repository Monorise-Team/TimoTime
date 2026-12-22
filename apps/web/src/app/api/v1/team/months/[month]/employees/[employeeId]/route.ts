import { TimesheetMonthKey, TimesheetPathId } from "@timotime/contracts";
import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getTeamTimesheet } from "@/server/timesheets";

export const dynamic = "force-dynamic";

export const GET = route<{ month: string; employeeId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  return getTeamTimesheet(caller, TimesheetMonthKey.parse(params.month), TimesheetPathId.parse(params.employeeId));
});
