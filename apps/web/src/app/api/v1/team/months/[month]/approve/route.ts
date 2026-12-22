import { ApproveTimesheetsInput, TimesheetMonthKey } from "@timotime/contracts";
import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { approveTimesheets } from "@/server/timesheets";

export const dynamic = "force-dynamic";

export const POST = route<{ month: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const input = ApproveTimesheetsInput.parse(await readJson(request));
  return approveTimesheets(caller, TimesheetMonthKey.parse(params.month), input);
});
