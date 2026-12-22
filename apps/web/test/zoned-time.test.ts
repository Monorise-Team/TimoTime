import type { TimeEntry } from "@timotime/client";
import { describe, expect, it } from "vitest";
import {
  addDaysToDateKey,
  entriesForZonedDay,
  formatZonedDate,
  formatZonedDateTime,
  formatZonedShortDate,
  formatZonedTime,
  getZonedParts,
  resolveZonedRange,
  zonedDateTimeToIso,
} from "@/lib/zoned-time";

function makeEntry(id: string, startedAt: string, endedAt: string | null): TimeEntry {
  return {
    id,
    organizationId: "org-1",
    accountId: "acc-1",
    employeeId: "emp-1",
    kind: "WORK",
    startedAt,
    endedAt,
    note: null,
    createdAt: startedAt,
    updatedAt: endedAt ?? startedAt,
  };
}

describe("operacje na czasie w strefie firmy (zoned-time)", () => {
  it("odczytuje i formatuje czas zimą (CET) oraz latem (CEST) w Europe/Warsaw", () => {
    const winterIso = "2026-11-12T07:00:00.000Z";
    expect(getZonedParts(winterIso, "Europe/Warsaw")).toMatchObject({
      year: 2026,
      month: 11,
      day: 12,
      hour: 8,
      minute: 0,
      dateKey: "2026-11-12",
      timeKey: "08:00",
    });
    expect(formatZonedDate(winterIso, "Europe/Warsaw")).toBe("2026-11-12");
    expect(formatZonedTime(winterIso, "Europe/Warsaw")).toBe("08:00");
    expect(formatZonedShortDate(winterIso, "Europe/Warsaw")).toBe("12.11");
    expect(formatZonedDateTime(winterIso, "Europe/Warsaw")).toBe("12.11.2026, 08:00");

    const summerIso = "2026-07-15T06:30:00.000Z";
    expect(formatZonedTime(summerIso, "Europe/Warsaw")).toBe("08:30");
    expect(formatZonedDateTime(summerIso, "Europe/Warsaw")).toBe("15.07.2026, 08:30");
  });

  it("zamienia datę i godzinę w Europe/Warsaw na ISO UTC w zwykłe dni", () => {
    expect(zonedDateTimeToIso("2026-11-12", "08:00", "Europe/Warsaw")).toBe("2026-11-12T07:00:00.000Z");
    expect(zonedDateTimeToIso("2026-11-12", "16:00", "Europe/Warsaw")).toBe("2026-11-12T15:00:00.000Z");
    expect(zonedDateTimeToIso("2026-07-15", "08:30", "Europe/Warsaw")).toBe("2026-07-15T06:30:00.000Z");
  });

  it("obsługuje zmianę czasu wiosną (nieistniejąca godzina) bez wyjątku i deterministycznie", () => {
    // 29 marca 2026 w Warszawie zegary przeskakują z 02:00 CET (+01:00) na 03:00 CEST (+02:00).
    expect(zonedDateTimeToIso("2026-03-29", "01:30", "Europe/Warsaw")).toBe("2026-03-29T00:30:00.000Z");
    expect(zonedDateTimeToIso("2026-03-29", "02:30", "Europe/Warsaw")).toBe("2026-03-29T01:30:00.000Z");
    expect(zonedDateTimeToIso("2026-03-29", "03:30", "Europe/Warsaw")).toBe("2026-03-29T01:30:00.000Z");
  });

  it("obsługuje zmianę czasu jesienią (podwójna godzina) wybierając wcześniejsze wystąpienie", () => {
    // 25 października 2026 w Warszawie godzina 02:00 do 03:00 występuje dwa razy (CEST potem CET).
    expect(zonedDateTimeToIso("2026-10-25", "01:30", "Europe/Warsaw")).toBe("2026-10-24T23:30:00.000Z");
    expect(zonedDateTimeToIso("2026-10-25", "02:30", "Europe/Warsaw")).toBe("2026-10-25T00:30:00.000Z");
    expect(zonedDateTimeToIso("2026-10-25", "03:30", "Europe/Warsaw")).toBe("2026-10-25T02:30:00.000Z");
  });

  it("obsługuje ujemne przesunięcie UTC przy zmianie czasu", () => {
    expect(zonedDateTimeToIso("2026-03-08", "02:30", "America/New_York")).toBe("2026-03-08T07:30:00.000Z");
    expect(zonedDateTimeToIso("2026-11-01", "01:30", "America/New_York")).toBe("2026-11-01T05:30:00.000Z");
  });

  it("przesuwa daty i przenosi koniec po północy na następny dzień", () => {
    expect(addDaysToDateKey("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDaysToDateKey("2026-12-31", 1)).toBe("2027-01-01");

    expect(resolveZonedRange("2026-11-12", "08:00", "16:00", "Europe/Warsaw")).toEqual({
      startedAt: "2026-11-12T07:00:00.000Z",
      endedAt: "2026-11-12T15:00:00.000Z",
      endsNextDay: false,
      endDateKey: "2026-11-12",
    });

    expect(resolveZonedRange("2026-11-12", "22:00", "06:00", "Europe/Warsaw")).toEqual({
      startedAt: "2026-11-12T21:00:00.000Z",
      endedAt: "2026-11-13T05:00:00.000Z",
      endsNextDay: true,
      endDateKey: "2026-11-13",
    });

    expect(resolveZonedRange("2026-11-12", "08:00", "08:00", "Europe/Warsaw")).toEqual({
      startedAt: "2026-11-12T07:00:00.000Z",
      endedAt: "2026-11-13T07:00:00.000Z",
      endsNextDay: true,
      endDateKey: "2026-11-13",
    });
  });

  it("przypisuje wpisy nocne i otwarte do właściwych dni w strefie firmy", () => {
    const dayEntry = makeEntry("day", "2026-11-12T07:00:00.000Z", "2026-11-12T15:00:00.000Z");
    const nightEntry = makeEntry("night", "2026-11-12T21:00:00.000Z", "2026-11-13T05:00:00.000Z");
    const exactMidnightEnd = makeEntry("midnight", "2026-11-12T20:00:00.000Z", "2026-11-12T23:00:00.000Z");
    const openEntry = makeEntry("open", "2026-11-13T07:00:00.000Z", null);
    const all = [dayEntry, nightEntry, exactMidnightEnd, openEntry];

    expect(
      entriesForZonedDay(all, "2026-11-12", "Europe/Warsaw", Date.parse("2026-11-13T08:00:00.000Z")).map((e) => e.id),
    ).toEqual(["day", "night", "midnight"]);
    expect(
      entriesForZonedDay(all, "2026-11-13", "Europe/Warsaw", Date.parse("2026-11-13T08:00:00.000Z")).map((e) => e.id),
    ).toEqual(["night", "open"]);
    expect(
      entriesForZonedDay(all, "2026-11-14", "Europe/Warsaw", Date.parse("2026-11-14T02:00:00.000Z")).map((e) => e.id),
    ).toEqual(["open"]);
  });
});
