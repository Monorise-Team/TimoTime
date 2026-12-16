import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { listMyTaskTime } from "@/server/task-time";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  const params = request.nextUrl.searchParams;
  return listMyTaskTime(caller, {
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
  });
});
