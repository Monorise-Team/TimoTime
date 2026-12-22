import { TimesheetPathId } from "@timotime/contracts";
import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { withdrawTimeCorrection } from "@/server/time-corrections";

export const dynamic = "force-dynamic";

export const POST = route<{ correctionId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  return withdrawTimeCorrection(caller, TimesheetPathId.parse(params.correctionId));
});
