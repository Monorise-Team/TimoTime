import { describe, expect, it } from "vitest";
import {
  buildTimesheetDays,
  localHourUtc,
  rangesOverlap,
  shiftMonthKey,
  timesheetPeriod,
  timesheetTotals,
  type TimesheetEntry,
} from "@/server/timesheet-rules";

const WARSAW = "Europe/Warsaw";
const FULL_TIME = { 1: 480, 2: 480, 3: 480, 4: 480, 5: 480 };

const entry = (start: string, end: string | null, kind: TimesheetEntry["kind"] = "WORK"): TimesheetEntry => ({
  kind,
  startedAt: new Date(start),
  endedAt: end ? new Date(end) : null,
});

function month(
  key: string,
  entries: TimesheetEntry[],
  overrides: Partial<Parameters<typeof buildTimesheetDays>[0]> = {},
) {
  const days = buildTimesheetDays({
    period: timesheetPeriod(key, WARSAW)!,
    entries,
    schedule: FULL_TIME,
    companyDaysOff: new Set(["2026-11-11"]),
    absentDates: new Set(),
    now: new Date("2027-01-01T00:00:00Z"),
    ...overrides,
  });
  return { days, totals: timesheetTotals(days), day: (date: string) => days.find((item) => item.date === date)! };
}

describe("miesiąc czasu pracy (ADR-0122)", () => {
  it("wyznacza granice miesiąca w strefie firmy i przesuwa miesiące przez rok", () => {
    expect(timesheetPeriod("2026-11", WARSAW)).toMatchObject({
      from: "2026-11-01",
      to: "2026-11-30",
      previousKey: "2026-10",
      nextKey: "2026-12",
      start: new Date("2026-10-31T23:00:00Z"),
      end: new Date("2026-11-30T23:00:00Z"),
    });
    expect(timesheetPeriod("2026-13", WARSAW)).toBeNull();
    expect(timesheetPeriod("2026-W45", WARSAW)).toBeNull();
    expect(shiftMonthKey("2026-01", -1)).toBe("2025-12");
    expect(shiftMonthKey("2026-12", 1)).toBe("2027-01");
    expect(shiftMonthKey("2026-11", -12)).toBe("2025-11");
  });

  it("liczy normę, nadgodziny i pracę w dni wolne bez przerw", () => {
    const { day, totals, days } = month("2026-11", [
      // Poniedziałek 2.11: 8:00–18:00 z przerwą, czyli 9,5 h pracy i 1,5 h nadgodzin
      entry("2026-11-02T07:00:00Z", "2026-11-02T11:00:00Z"),
      entry("2026-11-02T11:00:00Z", "2026-11-02T11:30:00Z", "BREAK"),
      entry("2026-11-02T11:30:00Z", "2026-11-02T17:00:00Z", "REMOTE"),
      // Sobota 7.11 i Święto Niepodległości 11.11: praca w dzień wolny, bez nadgodzin
      entry("2026-11-07T09:00:00Z", "2026-11-07T11:00:00Z"),
      entry("2026-11-11T09:00:00Z", "2026-11-11T19:00:00Z", "BUSINESS_TRIP"),
    ]);
    expect(days).toHaveLength(30);
    expect(day("2026-11-02")).toMatchObject({ workMinutes: 570, normMinutes: 480, overtimeMinutes: 90, dayOff: false });
    expect(day("2026-11-07")).toMatchObject({ workMinutes: 120, normMinutes: 0, overtimeMinutes: 0, dayOff: true });
    expect(day("2026-11-11")).toMatchObject({ workMinutes: 600, normMinutes: 0, overtimeMinutes: 0, dayOff: true });
    expect(totals).toEqual({
      workMinutes: 1290,
      normMinutes: 20 * 480,
      overtimeMinutes: 90,
      nightMinutes: 0,
      dayOffWorkMinutes: 720,
      absentDays: 0,
    });
  });

  it("dzieli zmianę nocną między dni i liczy godziny od 21:00 do 7:00", () => {
    // Czwartek 19.11 20:00 – piątek 20.11 8:00 czasu polskiego
    const { day } = month("2026-11", [entry("2026-11-19T19:00:00Z", "2026-11-20T07:00:00Z")]);
    expect(day("2026-11-19")).toMatchObject({ workMinutes: 240, nightMinutes: 180 });
    expect(day("2026-11-20")).toMatchObject({ workMinutes: 480, nightMinutes: 420 });

    // Praca z ostatniej nocy miesiąca liczy się w listopadzie tylko do północy
    const night = [entry("2026-11-30T21:00:00Z", "2026-12-01T05:00:00Z")];
    expect(month("2026-11", night).totals).toMatchObject({ workMinutes: 120, nightMinutes: 120 });
    expect(month("2026-12", night).totals).toMatchObject({ workMinutes: 360, nightMinutes: 360 });
  });

  it("liczy dobę ze zmianą czasu: 25 godzin w październiku i 23 w marcu", () => {
    const october = month("2026-10", [entry("2026-10-24T22:00:00Z", "2026-10-25T23:00:00Z")]);
    expect(october.day("2026-10-25")).toMatchObject({ workMinutes: 1500, nightMinutes: 11 * 60, dayOff: true });
    const march = month("2026-03", [entry("2026-03-28T23:00:00Z", "2026-03-29T22:00:00Z")]);
    expect(march.day("2026-03-29")).toMatchObject({ workMinutes: 1380, nightMinutes: 9 * 60 });
    expect(localHourUtc("2026-10-25", 7, WARSAW)).toEqual(new Date("2026-10-25T06:00:00Z"));
    expect(localHourUtc("2026-03-29", 7, WARSAW)).toEqual(new Date("2026-03-29T05:00:00Z"));
    expect(localHourUtc("2026-03-29", 21, WARSAW)).toEqual(new Date("2026-03-29T19:00:00Z"));
  });

  it("oznacza nieobecność bez zmiany normy, a bez wymiaru pracy nie liczy normy ani nadgodzin", () => {
    const absentDates = new Set(["2026-11-13", "2026-11-14"]);
    const absent = month("2026-11", [], { absentDates });
    expect(absent.day("2026-11-13")).toMatchObject({ normMinutes: 480, absent: true, dayOff: false });
    expect(absent.totals.absentDays).toBe(1);

    const noSchedule = month("2026-11", [entry("2026-11-02T07:00:00Z", "2026-11-02T19:00:00Z")], { schedule: null });
    expect(noSchedule.day("2026-11-02")).toMatchObject({
      workMinutes: 720,
      normMinutes: 0,
      overtimeMinutes: 0,
      dayOff: false,
    });
    expect(noSchedule.day("2026-11-11").dayOff).toBe(true);
    expect(noSchedule.totals.normMinutes).toBe(0);
  });

  it("liczy otwarty wpis do teraz, a wpisy stykające się końcami się nie nakładają", () => {
    const now = new Date("2026-11-24T10:00:00Z");
    expect(month("2026-11", [entry("2026-11-24T07:00:00Z", null)], { now }).day("2026-11-24").workMinutes).toBe(180);

    const morning = entry("2026-11-24T07:00:00Z", "2026-11-24T11:00:00Z");
    expect(rangesOverlap(morning, entry("2026-11-24T11:00:00Z", "2026-11-24T12:00:00Z"))).toBe(false);
    expect(rangesOverlap(morning, entry("2026-11-24T10:59:00Z", null))).toBe(true);
    expect(rangesOverlap(entry("2026-11-24T06:00:00Z", null), morning)).toBe(true);
  });
});
