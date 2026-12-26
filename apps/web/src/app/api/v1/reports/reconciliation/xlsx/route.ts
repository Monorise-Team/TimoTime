import { ReconciliationQuery } from "@timotime/contracts";
import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { exportReconciliationFile } from "@/server/reconciliation";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  const query = ReconciliationQuery.parse({ period: request.nextUrl.searchParams.get("period") ?? undefined });
  return exportReconciliationFile(caller, query, "xlsx");
});
