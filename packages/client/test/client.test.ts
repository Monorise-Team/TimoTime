import { describe, expect, it } from "vitest";
import { ApiError, createClient } from "../src/index.js";

function fakeFetch(status: number, body: unknown, seen: { url?: string; init?: RequestInit } = {}) {
  return (async (url: string, init?: RequestInit) => {
    seen.url = url;
    seen.init = init;
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
}

describe("klient API TimoTime", () => {
  it("dokleja /api/v1, token aplikacji i parametry zakresu dat", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const client = createClient({
      baseUrl: "https://time.monorise.studio",
      getToken: () => "tajny-token",
      fetch: fakeFetch(
        200,
        {
          data: { entries: [], from: "2026-11-24T00:00:00.000Z", to: "2026-11-24T23:59:59.999Z" },
          meta: {},
          error: null,
        },
        seen,
      ),
    });
    const list = await client.time.entries({ from: "2026-11-24", to: "2026-11-24" });
    expect(list.entries).toEqual([]);
    expect(seen.url).toBe("https://time.monorise.studio/api/v1/time/entries?from=2026-11-24&to=2026-11-24");
    expect((seen.init?.headers as Record<string, string>).Authorization).toBe("Bearer tajny-token");
    expect(seen.init?.credentials).toBe("omit");
  });

  it("w przeglądarce używa ciasteczka zamiast tokenu", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const client = createClient({ fetch: fakeFetch(200, { data: null, meta: {}, error: null }, seen) });
    expect(await client.time.current()).toBeNull();
    expect(seen.init?.credentials).toBe("same-origin");
    expect((seen.init?.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("zamienia błąd API na ApiError z kodem", async () => {
    const client = createClient({
      fetch: fakeFetch(409, {
        data: null,
        meta: {},
        error: { code: "CONFLICT", message: "Brak otwartego wpisu", details: [] },
      }),
    });
    const error = await client.time.stop().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "CONFLICT", status: 409 });

    const productDeniedClient = createClient({
      fetch: fakeFetch(403, {
        data: null,
        meta: { requestId: "req_123" },
        error: {
          code: "PRODUCT_ACCESS_REQUIRED",
          message: "TimoTime nie jest włączony dla Twojego konta. Poproś Ownera firmy o dostęp.",
          details: [],
        },
      }),
    });
    const denied = await productDeniedClient.time.current().catch((e: unknown) => e);
    expect(denied).toBeInstanceOf(ApiError);
    expect(denied).toMatchObject({ code: "PRODUCT_ACCESS_REQUIRED", status: 403 });
  });

  it("pobiera bieżący status i wpisy zespołu", async () => {
    const seenCurrent: { url?: string; init?: RequestInit } = {};
    const currentClient = createClient({
      baseUrl: "https://time.monorise.studio",
      fetch: fakeFetch(200, { data: { entries: [], absences: [] }, meta: {}, error: null }, seenCurrent),
    });
    expect(await currentClient.team.current()).toEqual({ entries: [], absences: [] });
    expect(seenCurrent.url).toBe("https://time.monorise.studio/api/v1/team/current");

    const seenEntries: { url?: string; init?: RequestInit } = {};
    const entriesClient = createClient({
      baseUrl: "https://time.monorise.studio",
      fetch: fakeFetch(
        200,
        {
          data: {
            entries: [],
            absences: [],
            from: "2026-11-24T00:00:00.000Z",
            to: "2026-11-24T23:59:59.999Z",
          },
          meta: {},
          error: null,
        },
        seenEntries,
      ),
    });
    const list = await entriesClient.team.entries({ from: "2026-11-24", to: "2026-11-24" });
    expect(list.entries).toEqual([]);
    expect(list.absences).toEqual([]);
    expect(seenEntries.url).toBe("https://time.monorise.studio/api/v1/team/entries?from=2026-11-24&to=2026-11-24");
  });

  it("buduje adresy plików raportów dla CSV, XLSX i PDF", () => {
    const client = createClient({ baseUrl: "https://time.monorise.studio" });
    expect(client.reports.reconciliationFileUrl("csv")).toBe(
      "https://time.monorise.studio/api/v1/reports/reconciliation/csv",
    );
    expect(client.reports.reconciliationFileUrl("xlsx", { period: "2026-W45" })).toBe(
      "https://time.monorise.studio/api/v1/reports/reconciliation/xlsx?period=2026-W45",
    );
    expect(client.reports.reconciliationFileUrl("pdf", { period: "2026-11" })).toBe(
      "https://time.monorise.studio/api/v1/reports/reconciliation/pdf?period=2026-11",
    );
    expect(client.team.monthFileUrl("2026-11", "csv")).toBe(
      "https://time.monorise.studio/api/v1/team/months/2026-11/csv?rows=SUMMARY",
    );
    expect(client.team.monthFileUrl("2026-11", "xlsx", "DAYS")).toBe(
      "https://time.monorise.studio/api/v1/team/months/2026-11/xlsx?rows=DAYS",
    );
    expect(client.team.monthFileUrl("2026-11", "pdf", "SUMMARY")).toBe(
      "https://time.monorise.studio/api/v1/team/months/2026-11/pdf?rows=SUMMARY",
    );
  });
});
