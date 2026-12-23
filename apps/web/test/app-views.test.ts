import type { TimeEntry } from "@timotime/contracts";
import { describe, expect, it } from "vitest";
import {
  buildSignInHref,
  buildSwitchAccountHref,
  formatStartToastTitle,
  formatStopToastTitle,
  getVisibleSettingsSections,
  monthPersonHash,
  parseMonthRouteFromHash,
  parseReminderDeepLink,
  parseSettingsSectionFromHash,
  parseViewFromHash,
} from "@/app/app/app-views";
import { formatTime } from "@/lib/time-format";

describe("rozpoznawanie widoku z fragmentu adresu (hash)", () => {
  it("domyślnie i dla nieznanych fragmentów wybiera widok Mój czas", () => {
    expect(parseViewFromHash("", { canViewTeam: false })).toBe("my-time");
    expect(parseViewFromHash("#moj-czas", { canViewTeam: true })).toBe("my-time");
    expect(parseViewFromHash("#nieznany", { canViewTeam: true })).toBe("my-time");
  });

  it("otwiera widok Zespół tylko przy uprawnieniu viewTeam", () => {
    expect(parseViewFromHash("#zespol", { canViewTeam: true })).toBe("team");
    expect(parseViewFromHash("#ZESPOL", { canViewTeam: true })).toBe("team");
    expect(parseViewFromHash("#zespol", { canViewTeam: false })).toBe("my-time");
  });

  it("otwiera widok Ustawienia dla nowych adresów i starego #wyglad niezależnie od uprawnień", () => {
    expect(parseViewFromHash("#ustawienia", { canViewTeam: false })).toBe("settings");
    expect(parseViewFromHash("#ustawienia/wyglad", { canViewTeam: false })).toBe("settings");
    expect(parseViewFromHash("#ustawienia/e-mail-z-raportem", { canViewTeam: false, canViewReports: false })).toBe(
      "settings",
    );
    expect(parseViewFromHash("#ustawienia/nieznana", { canViewTeam: true })).toBe("settings");
    expect(parseViewFromHash("#wyglad", { canViewTeam: false })).toBe("settings");
    expect(parseViewFromHash("#WYGLAD", { canViewTeam: true })).toBe("settings");
    expect(parseViewFromHash("#ustawienia-inne", { canViewTeam: true })).toBe("my-time");
  });

  it("rozpoznaje sekcję Ustawień i wraca do Wyglądu przy braku uprawnienia lub nieznanym adresie", () => {
    expect(parseSettingsSectionFromHash("#ustawienia", { canViewReports: true })).toBe("appearance");
    expect(parseSettingsSectionFromHash("#ustawienia/wyglad", { canViewReports: true })).toBe("appearance");
    expect(parseSettingsSectionFromHash("#wyglad", { canViewReports: true })).toBe("appearance");
    expect(parseSettingsSectionFromHash("#ustawienia/e-mail-z-raportem", { canViewReports: true })).toBe(
      "report-email",
    );
    expect(parseSettingsSectionFromHash("#USTAWIENIA/E-MAIL-Z-RAPORTEM", { canViewReports: true })).toBe(
      "report-email",
    );
    expect(parseSettingsSectionFromHash("#ustawienia/e-mail-z-raportem", { canViewReports: false })).toBe("appearance");
    expect(parseSettingsSectionFromHash("#ustawienia/e-mail-z-raportem", {})).toBe("appearance");
    expect(parseSettingsSectionFromHash("#ustawienia/nieznana", { canViewReports: true })).toBe("appearance");
  });

  it("zwraca tylko widoczne sekcje Ustawień w ustalonej kolejności", () => {
    expect(getVisibleSettingsSections({ canViewReports: false }).map((section) => section.id)).toEqual(["appearance"]);
    expect(getVisibleSettingsSections({ canViewReports: true }).map((section) => [section.id, section.href])).toEqual([
      ["appearance", "#ustawienia/wyglad"],
      ["report-email", "#ustawienia/e-mail-z-raportem"],
    ]);
  });

  it("dla osoby z samym dostępem do zespołu domyślnie otwiera Zespół", () => {
    expect(parseViewFromHash("", { canViewTeam: true, canTrackOwn: false })).toBe("team");
    expect(parseViewFromHash("#moj-czas", { canViewTeam: true, canTrackOwn: false })).toBe("my-time");
  });

  it("otwiera widok Raport tylko przy uprawnieniu i dostępnym czasie na zadaniach", () => {
    expect(parseViewFromHash("#raporty", { canViewTeam: false, canViewReports: true })).toBe("reports");
    expect(parseViewFromHash("#RAPORTY", { canViewTeam: false, canViewReports: true })).toBe("reports");
    expect(parseViewFromHash("#raporty", { canViewTeam: false, canViewReports: false })).toBe("my-time");
    expect(parseViewFromHash("#raporty", { canViewTeam: true, canViewReports: false, canTrackOwn: false })).toBe(
      "team",
    );
    expect(parseViewFromHash("", { canViewTeam: false, canViewReports: true, canTrackOwn: false })).toBe("reports");
  });

  it("otwiera widok Miesiąc i rozpoznaje trasy własne, zespołu i pojedynczej osoby", () => {
    expect(parseViewFromHash("#miesiac", { canViewTeam: false, canTrackOwn: true, canViewTeamMonths: false })).toBe(
      "month",
    );
    expect(
      parseViewFromHash("#miesiac/zespol", { canViewTeam: false, canTrackOwn: false, canViewTeamMonths: true }),
    ).toBe("month");
    expect(
      parseViewFromHash("#miesiac/zespol/emp-1", { canViewTeam: false, canTrackOwn: false, canViewTeamMonths: true }),
    ).toBe("month");
    expect(parseViewFromHash("#miesiac", { canViewTeam: false, canTrackOwn: false, canViewTeamMonths: false })).toBe(
      "my-time",
    );
    expect(parseViewFromHash("#miesiac-inne", { canViewTeam: false, canTrackOwn: true, canViewTeamMonths: true })).toBe(
      "my-time",
    );
    expect(parseViewFromHash("", { canViewTeam: false, canTrackOwn: false, canViewTeamMonths: true })).toBe("month");

    expect(parseMonthRouteFromHash("#miesiac", { canTrackOwn: true, canViewTeamMonths: true })).toEqual({
      kind: "mine",
    });
    expect(parseMonthRouteFromHash("#miesiac/zespol", { canTrackOwn: true, canViewTeamMonths: true })).toEqual({
      kind: "team",
    });
    expect(parseMonthRouteFromHash("#miesiac/zespol", { canTrackOwn: true, canViewTeamMonths: false })).toEqual({
      kind: "mine",
    });
    expect(parseMonthRouteFromHash("#miesiac/zespol/AbC-123", { canTrackOwn: true, canViewTeamMonths: false })).toEqual(
      {
        kind: "mine",
      },
    );
    expect(parseMonthRouteFromHash("#miesiac", { canTrackOwn: false, canViewTeamMonths: true })).toEqual({
      kind: "team",
    });
    expect(parseMonthRouteFromHash("#miesiac/zespol/AbC-123", { canTrackOwn: true, canViewTeamMonths: true })).toEqual({
      kind: "person",
      employeeId: "AbC-123",
    });
    expect(parseMonthRouteFromHash(monthPersonHash("emp 1"), { canTrackOwn: true, canViewTeamMonths: true })).toEqual({
      kind: "person",
      employeeId: "emp 1",
    });
  });
});

describe("komunikaty powiadomień po starcie i stopie", () => {
  it("formatuje powiadomienie po rozpoczęciu wpisu z lokalną godziną", () => {
    const startedAt = new Date(2026, 10, 25, 9, 2, 0, 0).toISOString();
    expect(formatStartToastTitle({ kind: "WORK", startedAt })).toBe(`Praca rozpoczęta o ${formatTime(startedAt)}`);
    expect(formatStartToastTitle({ kind: "BREAK", startedAt })).toBe(`Przerwa rozpoczęta o ${formatTime(startedAt)}`);
    expect(formatStartToastTitle({ kind: "REMOTE", startedAt })).toBe(
      `Praca zdalna rozpoczęta o ${formatTime(startedAt)}`,
    );
    expect(formatStartToastTitle({ kind: "BUSINESS_TRIP", startedAt })).toBe(
      `Wyjście służbowe rozpoczęte o ${formatTime(startedAt)}`,
    );
  });

  it("formatuje powiadomienie po zakończeniu wpisu z czasem trwania", () => {
    const start = new Date(2026, 10, 25, 9, 0, 0, 0);
    const end = new Date(2026, 10, 25, 10, 12, 0, 0);
    const entry: TimeEntry = {
      id: "entry-1",
      organizationId: "org-1",
      accountId: "acc-1",
      employeeId: "emp-1",
      kind: "WORK",
      startedAt: start.toISOString(),
      endedAt: end.toISOString(),
      note: null,
      createdAt: start.toISOString(),
      updatedAt: end.toISOString(),
    };
    expect(formatStopToastTitle(entry, end.getTime())).toBe("Zakończono: 1 godz. 12 min");
  });
});

describe("głębokie linki z przypomnień e-mail", () => {
  it("rozpoznaje poprawne parametry date, entry oraz view=week i odrzuca błędne", () => {
    expect(parseReminderDeepLink("?date=2026-11-20")).toEqual({
      tab: "today",
      date: "2026-11-20",
      entryId: null,
      week: null,
    });
    expect(parseReminderDeepLink("?entry=019a0000-0000-7000-8000-000000000001")).toEqual({
      tab: "today",
      date: null,
      entryId: "019a0000-0000-7000-8000-000000000001",
      week: null,
    });
    expect(parseReminderDeepLink("?view=week&week=2026-W47")).toEqual({
      tab: "week",
      date: null,
      entryId: null,
      week: "2026-W47",
    });
    expect(parseReminderDeepLink("?date=2026-02-31&week=bad")).toEqual({
      tab: "today",
      date: null,
      entryId: null,
      week: null,
    });
  });

  it("zachowuje parametry głębokiego linku w adresie logowania bez auth_error i bez otwartych przekierowań", () => {
    expect(buildSignInHref({ pathname: "/", search: "?date=2026-11-20&auth_error=expired", hash: "#moj-czas" })).toBe(
      "/api/auth/sign-in?returnTo=%2F%3Fdate%3D2026-11-20%23moj-czas",
    );
    expect(buildSignInHref({ pathname: "//evil.test/phish", search: "", hash: "" })).toBe(
      "/api/auth/sign-in?returnTo=%2F",
    );
  });
});

describe("adres przełączania konta", () => {
  it("zachowuje ścieżkę, zapytanie i fragment bieżącego widoku", () => {
    expect(buildSwitchAccountHref({ pathname: "/", search: "?view=week&week=2026-W47", hash: "#moj-czas" })).toBe(
      "/api/auth/sign-in?prompt=select_account&returnTo=%2F%3Fview%3Dweek%26week%3D2026-W47%23moj-czas",
    );
  });

  it("odrzuca obce lub protokołowe przekierowania w returnTo", () => {
    expect(buildSwitchAccountHref({ pathname: "//evil.test/phish", search: "", hash: "" })).toBe(
      "/api/auth/sign-in?prompt=select_account&returnTo=%2F",
    );
  });

  it("usuwa parametr auth_error z returnTo", () => {
    expect(
      buildSwitchAccountHref({ pathname: "/", search: "?date=2026-11-20&auth_error=expired", hash: "#raporty" }),
    ).toBe("/api/auth/sign-in?prompt=select_account&returnTo=%2F%3Fdate%3D2026-11-20%23raporty");
  });
});
