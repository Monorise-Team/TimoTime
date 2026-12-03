/**
 * Testy jednostkowe pomocników nieobecności (bez PostgreSQL): rozwijanie zakresów dat do okna
 * przypomnień oraz wyliczanie kalendarzowego przedziału dat dla zapytań widoku zespołu.
 */
import { describe, expect, it } from "vitest";
import { expandAbsenceDatesInRange } from "@/server/absences";
import { resolveAbsenceDateRange } from "@/server/team-entries";

describe("expandAbsenceDatesInRange", () => {
  it("rozwija nieobecność na wszystkie dni włącznie i przycina ją do okna zapytania", () => {
    const result = expandAbsenceDatesInRange(
      [
        { employeeId: "emp-anna", startDate: "2026-12-07", endDate: "2026-12-11" },
        { employeeId: "emp-piotr", startDate: "2026-11-20", endDate: "2026-12-08" },
        { employeeId: "emp-ewa", startDate: "2026-12-20", endDate: "2026-12-22" },
      ],
      "2026-12-05",
      "2026-12-12",
    );

    expect([...(result.get("emp-anna") ?? [])]).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
    ]);
    expect([...(result.get("emp-piotr") ?? [])]).toEqual(["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"]);
    expect(result.has("emp-ewa")).toBe(false);
  });

  it("łączy wiele nieobecności tej samej osoby i obsługuje przełom roku", () => {
    const result = expandAbsenceDatesInRange(
      [
        { employeeId: "emp-anna", startDate: "2026-12-30", endDate: "2027-01-02" },
        { employeeId: "emp-anna", startDate: "2027-01-02", endDate: "2027-01-04" },
      ],
      "2026-12-29",
      "2027-01-05",
    );

    expect([...(result.get("emp-anna") ?? [])]).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
      "2027-01-04",
    ]);
  });
});

describe("resolveAbsenceDateRange", () => {
  it("traktuje daty YYYY-MM-DD dosłownie, a znaczniki ISO przelicza w strefie firmy (CET/CEST)", () => {
    expect(
      resolveAbsenceDateRange(
        { from: "2026-12-07", to: "2026-12-11" },
        { from: new Date("2026-12-07T00:00:00.000Z"), to: new Date("2026-12-11T23:59:59.999Z") },
      ),
    ).toEqual({ fromDate: "2026-12-07", toDate: "2026-12-11" });

    // 2026-12-07 00:00:00..23:59:59.999 w Europe/Warsaw (CET = UTC+1) -> 2026-12-06T23:00Z..2026-12-07T22:59:59.999Z
    expect(
      resolveAbsenceDateRange(
        { from: "2026-12-06T23:00:00.000Z", to: "2026-12-07T22:59:59.999Z" },
        { from: new Date("2026-12-06T23:00:00.000Z"), to: new Date("2026-12-07T22:59:59.999Z") },
        new Date("2026-12-07T10:00:00.000Z"),
        "Europe/Warsaw",
      ),
    ).toEqual({ fromDate: "2026-12-07", toDate: "2026-12-07" });

    // Brak parametrów -> dzisiejszy dzień w strefie firmy
    expect(
      resolveAbsenceDateRange(
        {},
        { from: new Date("2026-12-07T00:00:00.000Z"), to: new Date("2026-12-07T23:59:59.999Z") },
        new Date("2026-12-07T23:30:00.000Z"), // w Europe/Warsaw już 2026-12-08 00:30
        "Europe/Warsaw",
      ),
    ).toEqual({ fromDate: "2026-12-08", toDate: "2026-12-08" });
  });
});
