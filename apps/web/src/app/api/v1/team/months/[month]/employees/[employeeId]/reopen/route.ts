import { ReopenTimesheetInput, TimesheetMonthKey, TimesheetPathId } from "@timotime/contracts";
import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { reopenTimesheet } from "@/server/timesheets";

export const dynamic = "force-dynamic";

export const POST = route<{ month: string; employeeId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const input = ReopenTimesheetInput.parse(await readJson(request));
  const month = TimesheetMonthKey.parse(params.month);
  return reopenTimesheet(caller, month, TimesheetPathId.parse(params.employeeId), input);
});
