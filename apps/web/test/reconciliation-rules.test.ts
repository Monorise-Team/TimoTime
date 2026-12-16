/**
 * Czyste reguły raportu „Obecność a czas na zadaniach” (K-10, ADR-0115): okresy, podział czasu pracy na dni
 * w strefie firmy (także przy zmianie czasu) i termin e-maila z raportem. Bez bazy.
 */
import { describe, expect, it } from "vitest";
import {
  buildReportActionUrl,
  computeDailyWorkMinutes,
  dueReportEmailPeriod,
  flagsForDay,
  parseReconciliationPeriod,
} from "@/server/reconciliation-rules";

const WARSAW = "Europe/Warsaw";

describe("okresy raportu", () => {
  it("rozpoznaje tydzień ISO, także 53., i odrzuca nieistniejący", () => {
    expect(parseReconciliationPeriod("2026-W53", "2026-12-16")).toEqual({
      type: "WEEK",
      key: "2026-W53",
      from: "2026-12-28",
      to: "2027-01-03",
      previousKey: "2026-W52",
      nextKey: "2027-W01",
    });
    expect(parseReconciliationPeriod("2025-W53", "2026-12-16")).toBeNull();
    expect(parseReconciliationPeriod("2026-13", "2026-12-16")).toBeNull();
  });

  it("liczy miesiąc z przełomem roku i domyślnie bieżący tydzień", () => {
    expect(parseReconciliationPeriod("2026-01", "2026-12-16")).toMatchObject({
      from: "2026-01-01",
      to: "2026-01-31",
      previousKey: "2025-12",
      nextKey: "2026-02",
    });
    expect(parseReconciliationPeriod("2028-02", "2026-12-16")).toMatchObject({ to: "2028-02-29" });
    expect(parseReconciliationPeriod(undefined, "2026-12-16")).toMatchObject({ key: "2026-W51", from: "2026-12-14" });
  });
});

describe("czas pracy na dni", () => {
  it("dzieli wpis o północy w strefie firmy, liczy dzień zmiany czasu jako 25 h i pomija przerwy", () => {
    const minutes = computeDailyWorkMinutes(
      [
        // 24.10 00:00 CEST – 26.10 00:00 CET: sobota 24 h, niedziela ze zmianą czasu 25 h
        {
          employeeId: "a",
          kind: "WORK",
          startedAt: new Date("2026-10-23T22:00:00Z"),
          endedAt: new Date("2026-10-25T23:00:00Z"),
        },
        {
          employeeId: "a",
          kind: "BREAK",
          startedAt: new Date("2026-10-26T08:00:00Z"),
          endedAt: new Date("2026-10-26T09:00:00Z"),
        },
      ],
      { from: "2026-10-19", to: "2026-10-25" },
      WARSAW,
      new Date("2026-12-16T12:00:00Z"),
    );
    expect(Object.fromEntries(minutes.get("a") ?? [])).toEqual({ "2026-10-24": 1440, "2026-10-25": 1500 });
  });

  it("liczy otwarty wpis do chwili obecnej i obcina wpis do okresu", () => {
    const minutes = computeDailyWorkMinutes(
      [{ employeeId: "a", kind: "REMOTE", startedAt: new Date("2026-12-13T22:00:00Z"), endedAt: null }],
      { from: "2026-12-14", to: "2026-12-20" },
      WARSAW,
      new Date("2026-12-14T09:30:00Z"),
    );
    // Od północy 14.12 (23:00Z 13.12) do 10:30 czasu lokalnego
    expect(Object.fromEntries(minutes.get("a") ?? [])).toEqual({ "2026-12-14": 630 });
  });

  it("oznacza dni bez oceniania", () => {
    expect(flagsForDay(480, 0, false)).toEqual(["WORK_WITHOUT_TASKS"]);
    expect(flagsForDay(0, 0, true)).toEqual(["ABSENCE"]);
    expect(flagsForDay(300, 360, false)).toEqual(["TASKS_OVER_WORK"]);
    expect(flagsForDay(480, 420, false)).toEqual([]);
  });
});

describe("e-mail z raportem", () => {
  it("wypada w wybrany dzień od 9:00 za poprzedni tydzień albo miesiąc", () => {
    const weekly = { frequency: "WEEKLY" as const, weekday: 1, monthDay: null };
    expect(dueReportEmailPeriod(weekly, { dateKey: "2026-12-14", hour: 8 })).toBeNull();
    expect(dueReportEmailPeriod(weekly, { dateKey: "2026-12-14", hour: 9 })).toBe("2026-W50");
    expect(dueReportEmailPeriod(weekly, { dateKey: "2026-12-15", hour: 9 })).toBeNull();
    const monthly = { frequency: "MONTHLY" as const, weekday: null, monthDay: 1 };
    expect(dueReportEmailPeriod(monthly, { dateKey: "2027-01-01", hour: 10 })).toBe("2026-12");
    expect(buildReportActionUrl("https://timo-time.example.test/app", "2026-12")).toBe(
      "https://timo-time.example.test/?period=2026-12#raporty",
    );
    expect(buildReportActionUrl("ftp://x.test", "2026-12")).toBeNull();
  });
});
