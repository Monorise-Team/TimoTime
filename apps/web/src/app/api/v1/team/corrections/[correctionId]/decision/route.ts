import { DecideTimeCorrectionInput, TimesheetPathId } from "@timotime/contracts";
import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { decideTimeCorrection } from "@/server/time-corrections";

export const dynamic = "force-dynamic";

export const POST = route<{ correctionId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const input = DecideTimeCorrectionInput.parse(await readJson(request));
  return decideTimeCorrection(caller, TimesheetPathId.parse(params.correctionId), input);
});
