import type { TeamTimesheet } from "@timotime/client";
import { describe, expect, it } from "vitest";
import {
  buildMonthUrl,
  canSelectForApproval,
  chunkEmployeeIds,
  defaultSelectableIds,
  formatAbsentDays,
  formatApprovalOutcomeReason,
  formatApprovedPersonsCount,
  formatBlockerLabel,
  formatDayRowLabel,
  formatMonthHeading,
  formatMonthNameCapitalized,
  formatPendingCorrections,
  formatTeamPersonBlockers,
  parseMonthParam,
  previousMonthKey,
} from "@/app/app/month-helpers";

function makeTeamPerson(id: string, overrides: Partial<TeamTimesheet> & { workMinutes?: number } = {}): TeamTimesheet {
  const { workMinutes = 480, ...rest } = overrides;
  return {
    employee: { id, firstName: "Anna", lastName: "Nowak" },
    state: "OPEN",
    revision: null,
    approvedAt: null,
    reopenedAt: null,
    reopenReason: null,
    hasWorkSchedule: true,
    totals: {
      workMinutes,
      normMinutes: 9600,
      overtimeMinutes: 0,
      nightMinutes: 0,
      dayOffWorkMinutes: 0,
      absentDays: 0,
    },
    blockers: [],
    pendingCorrections: 0,
    canDecide: true,
    ...rest,
  };
}

describe("pomocniki widoku miesiąca", () => {
  it("odczytuje parametr month i zachowuje period oraz hash w URL", () => {
    expect(parseMonthParam("?month=2026-11")).toBe("2026-11");
    expect(parseMonthParam("?month= 2026-01 ")).toBe("2026-01");
    expect(parseMonthParam("?month=2026-13")).toBeNull();
    expect(parseMonthParam("?month=2026-00")).toBeNull();
    expect(parseMonthParam("?month=bad")).toBeNull();
    expect(parseMonthParam("")).toBeNull();

    expect(
      buildMonthUrl({ pathname: "/", search: "?period=2026-W45&month=2026-10", hash: "#miesiac/zespol" }, "2026-11"),
    ).toBe("/?period=2026-W45&month=2026-11#miesiac/zespol");
    expect(
      buildMonthUrl(
        { pathname: "/", search: "?period=2026-W45&month=2026-10", hash: "#miesiac" },
        null,
        "#miesiac/zespol",
      ),
    ).toBe("/?period=2026-W45#miesiac/zespol");
    expect(previousMonthKey("2026-01")).toBe("2025-12");
    expect(previousMonthKey("2026-11")).toBe("2026-10");
  });

  it("formatuje nazwy miesięcy, dni oraz polską odmianę liczb", () => {
    expect(formatMonthHeading("2026-11")).toBe("listopad 2026");
    expect(formatMonthNameCapitalized("2026-11")).toBe("Listopad");
    expect(formatDayRowLabel("2026-11-01")).toBe("01.11, niedziela");
    expect(formatDayRowLabel("2026-11-12")).toBe("12.11, czwartek");

    expect(formatPendingCorrections(1)).toBe("1 poprawka czeka");
    expect(formatPendingCorrections(2)).toBe("2 poprawki czekają");
    expect(formatPendingCorrections(3)).toBe("3 poprawki czekają");
    expect(formatPendingCorrections(4)).toBe("4 poprawki czekają");
    expect(formatPendingCorrections(5)).toBe("5 poprawek czeka");
    expect(formatPendingCorrections(12)).toBe("12 poprawek czeka");
    expect(formatPendingCorrections(13)).toBe("13 poprawek czeka");
    expect(formatPendingCorrections(14)).toBe("14 poprawek czeka");
    expect(formatPendingCorrections(22)).toBe("22 poprawki czekają");
    expect(formatPendingCorrections(25)).toBe("25 poprawek czeka");

    expect(formatAbsentDays(0)).toBe("0 dni");
    expect(formatAbsentDays(1)).toBe("1 dzień");
    expect(formatAbsentDays(3)).toBe("3 dni");

    expect(formatApprovedPersonsCount(1)).toBe("Zatwierdzono 1 osobę");
    expect(formatApprovedPersonsCount(2)).toBe("Zatwierdzono 2 osoby");
    expect(formatApprovedPersonsCount(5)).toBe("Zatwierdzono 5 osób");
    expect(formatApprovedPersonsCount(12)).toBe("Zatwierdzono 12 osób");
    expect(formatApprovedPersonsCount(23)).toBe("Zatwierdzono 23 osoby");
  });

  it("opisuje przeszkody miesiąca i brak prawa do zatwierdzenia", () => {
    expect(formatBlockerLabel("MONTH_NOT_ENDED")).toBe("Miesiąc jeszcze trwa");
    expect(formatBlockerLabel("NO_WORK_SCHEDULE")).toBe("Brak wymiaru pracy");
    expect(formatBlockerLabel("OPEN_ENTRY")).toBe("Trwający wpis");
    expect(formatBlockerLabel("PENDING_CORRECTIONS", 1)).toBe("1 poprawka czeka");
    expect(formatBlockerLabel("PENDING_CORRECTIONS", 2)).toBe("2 poprawki czekają");
    expect(formatBlockerLabel("PENDING_CORRECTIONS", 5)).toBe("5 poprawek czeka");

    expect(
      formatTeamPersonBlockers(
        makeTeamPerson("self", {
          canDecide: false,
          blockers: ["OPEN_ENTRY", "PENDING_CORRECTIONS"],
          pendingCorrections: 2,
        }),
      ),
    ).toEqual(["Trwający wpis", "2 poprawki czekają", "Zatwierdza inna osoba"]);
    const seenByOperator = makeTeamPerson("person", { canDecide: false, blockers: ["OPEN_ENTRY"] });
    expect(formatTeamPersonBlockers(seenByOperator, { canApproveTime: false })).toEqual(["Trwający wpis"]);

    expect(formatTeamPersonBlockers(makeTeamPerson("approved", { state: "APPROVED", canDecide: false }))).toEqual([]);
    expect(formatApprovalOutcomeReason("ALREADY_APPROVED", [])).toBe("Miesiąc był już zatwierdzony");
    expect(formatApprovalOutcomeReason("NOT_ALLOWED", [])).toBe("Brak uprawnienia do zatwierdzenia");
    expect(formatApprovalOutcomeReason("BLOCKED", ["OPEN_ENTRY"])).toBe("Trwający wpis");
  });

  it("wybiera osoby do zatwierdzania i pomija zero godzin w Zaznacz wszystkie", () => {
    const ready = makeTeamPerson("ready", { workMinutes: 480 });
    const zeroHours = makeTeamPerson("zero", { workMinutes: 0 });
    const approved = makeTeamPerson("approved", { state: "APPROVED" });
    const blocked = makeTeamPerson("blocked", { blockers: ["OPEN_ENTRY"] });
    const self = makeTeamPerson("self", { canDecide: false });

    expect(canSelectForApproval(ready)).toBe(true);
    expect(canSelectForApproval(zeroHours)).toBe(true);
    expect(canSelectForApproval(approved)).toBe(false);
    expect(canSelectForApproval(blocked)).toBe(false);
    expect(canSelectForApproval(self)).toBe(false);

    expect(defaultSelectableIds([ready, zeroHours, approved, blocked, self])).toEqual(["ready"]);
  });

  it("dzieli zatwierdzane osoby na partie po najwyżej MAX_APPROVED_TIMESHEETS", () => {
    expect(chunkEmployeeIds([])).toEqual([]);
    expect(chunkEmployeeIds(["a"])).toEqual([["a"]]);

    const exactlyHundred = Array.from({ length: 100 }, (_, i) => `e-${i}`);
    expect(chunkEmployeeIds(exactlyHundred)).toHaveLength(1);
    expect(chunkEmployeeIds(exactlyHundred)[0]).toHaveLength(100);

    const twoHundredFifty = Array.from({ length: 250 }, (_, i) => `e-${i}`);
    const batches = chunkEmployeeIds(twoHundredFifty);
    expect(batches.map((b) => b.length)).toEqual([100, 100, 50]);
    expect(batches.flat()).toEqual(twoHundredFifty);
  });
});
