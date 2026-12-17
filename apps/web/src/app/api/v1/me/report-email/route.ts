import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteReportEmailSettings, getReportEmailSettings, updateReportEmailSettings } from "@/server/report-email";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return getReportEmailSettings(caller);
});

export const PUT = route(async ({ request }) => {
  const caller = await requireUser(request);
  return updateReportEmailSettings(caller, await readJson(request));
});

export const DELETE = route(
  async ({ request }) => {
    const caller = await requireUser(request);
    await deleteReportEmailSettings(caller);
  },
  { status: 204 },
);
