import { CreateTimeCorrectionInput } from "@timotime/contracts";
import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createTimeCorrection } from "@/server/time-corrections";

export const dynamic = "force-dynamic";

export const POST = route(
  async ({ request }) => {
    const caller = await requireUser(request);
    const input = CreateTimeCorrectionInput.parse(await readJson(request));
    return createTimeCorrection(caller, input);
  },
  { status: 201 },
);
