import { describe, expect, it } from "vitest";
import {
  buildReportPeriodUrl,
  countMarkedDays,
  formatMarkedDaysCount,
  formatMinutes,
  formatPeriodLabel,
  formatSignedMinutes,
  monthKeyFromDate,
  parseReportPeriodParam,
} from "@/app/app/reconciliation-helpers";

describe("pomocniki raportu obecności i czasu na zadaniach", () => {
  it("formatuje minuty oraz różnicę czasu ze znakiem", () => {
    expect(formatMinutes(0)).toBe("0 min");
    expect(formatMinutes(30)).toBe("30 min");
    expect(formatMinutes(60)).toBe("1 h");
    expect(formatMinutes(410)).toBe("6 h 50 min");

    expect(formatSignedMinutes(0)).toBe("0 min");
    expect(formatSignedMinutes(90)).toBe("+1 h 30 min");
    expect(formatSignedMinutes(-30)).toBe("−30 min");
    expect(formatSignedMinutes(-90)).toBe("−1 h 30 min");
  });

  it("formatuje etykiety tygodni i miesięcy po polsku", () => {
    expect(formatPeriodLabel({ type: "WEEK", from: "2026-11-02", to: "2026-11-08" })).toBe("2–8 listopada 2026");
    expect(formatPeriodLabel({ type: "WEEK", from: "2026-10-26", to: "2026-11-01" })).toBe(
      "26 października – 1 listopada 2026",
    );
    expect(formatPeriodLabel({ type: "WEEK", from: "2026-12-28", to: "2027-01-03" })).toBe(
      "28 grudnia 2026 – 3 stycznia 2027",
    );
    expect(formatPeriodLabel({ type: "MONTH", from: "2026-11-01", to: "2026-11-30" })).toBe("Listopad 2026");
  });

  it("odczytuje parametr period z URL i aktualizuje go z zachowaniem hash", () => {
    expect(parseReportPeriodParam("?period=2026-W45")).toBe("2026-W45");
    expect(parseReportPeriodParam("?period=2026-11")).toBe("2026-11");
    expect(parseReportPeriodParam("?period= 2026-W01 ")).toBe("2026-W01");
    expect(parseReportPeriodParam("?period=invalid")).toBeNull();
    expect(parseReportPeriodParam("")).toBeNull();

    expect(
      buildReportPeriodUrl({ pathname: "/", search: "?foo=1&period=2026-W44", hash: "#raporty" }, "2026-W45"),
    ).toBe("/?foo=1&period=2026-W45#raporty");
    expect(buildReportPeriodUrl({ pathname: "/", search: "?period=2026-W44", hash: "#raporty" }, null)).toBe(
      "/#raporty",
    );
  });

  it("wyznacza klucz miesiąca i zlicza oznaczone dni", () => {
    expect(monthKeyFromDate("2026-11-02")).toBe("2026-11");
    expect(
      countMarkedDays([{ flags: [] }, { flags: ["WORK_WITHOUT_TASKS"] }, { flags: ["TASKS_OVER_WORK", "ABSENCE"] }]),
    ).toBe(2);
    expect(formatMarkedDaysCount(0)).toBe("Brak");
    expect(formatMarkedDaysCount(1)).toBe("1 dzień");
    expect(formatMarkedDaysCount(3)).toBe("3 dni");
  });
});
