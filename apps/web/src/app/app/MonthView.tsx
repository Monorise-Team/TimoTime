"use client";

import type { TimoTimeClient } from "@timotime/client";
import { Button, Tabs, TabsList, TabsTrigger } from "@monorise-team/ui";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useCallback, useState } from "react";
import { MyMonth, type PeriodNavInfo } from "./MyMonth";
import { PersonMonth } from "./PersonMonth";
import { TeamMonth } from "./TeamMonth";
import { MONTH_TEAM_HASH, VIEW_HASHES, type MonthRoute } from "./app-views";
import {
  buildMonthUrl,
  currentBrowserMonth,
  formatMonthHeading,
  parseMonthParam,
  previousMonthKey,
} from "./month-helpers";

export interface MonthViewProps {
  client: TimoTimeClient;
  route: MonthRoute;
  initialMonth: string | null;
  canTrackOwn: boolean;
  canViewTeamMonths: boolean;
  canApproveTime: boolean;
  canExport: boolean;
  onUnauthorized: () => void;
  /** Zwiększany przez paletę poleceń („Odśwież”), aby przeładować bieżący widok miesiąca. */
  refreshSignal: number;
}

/** Widok „Miesiąc”: nawigacja między miesiącami, zakładki „Mój miesiąc” / „Zespół” i podwidoki. */
export function MonthView({
  client,
  route,
  initialMonth,
  canTrackOwn,
  canViewTeamMonths,
  canApproveTime,
  canExport,
  onUnauthorized,
  refreshSignal,
}: MonthViewProps) {
  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    if (typeof window !== "undefined") {
      return parseMonthParam(window.location.search) ?? initialMonth ?? currentBrowserMonth();
    }
    return initialMonth ?? currentBrowserMonth();
  });
  const [usingDefaultMonth, setUsingDefaultMonth] = useState<boolean>(() => {
    if (typeof window !== "undefined") {
      return parseMonthParam(window.location.search) === null && initialMonth === null;
    }
    return initialMonth === null;
  });
  const [fallbackTried, setFallbackTried] = useState(false);
  const [periodNav, setPeriodNav] = useState<PeriodNavInfo | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);

  const selectMonth = useCallback((nextMonth: string) => {
    setSelectedMonth(nextMonth);
    setUsingDefaultMonth(false);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", buildMonthUrl(window.location, nextMonth));
    }
  }, []);

  const handleFallbackPreviousMonth = useCallback(() => {
    if (fallbackTried) return;
    setFallbackTried(true);
    setUsingDefaultMonth(false);
    const prev = previousMonthKey(selectedMonth);
    setSelectedMonth(prev);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", buildMonthUrl(window.location, prev));
    }
  }, [fallbackTried, selectedMonth]);

  const handlePeriodLoaded = useCallback((nav: PeriodNavInfo) => {
    setPeriodNav(nav);
  }, []);

  const handleTabChange = useCallback(
    (value: string) => {
      const nextHash = value === "team" ? MONTH_TEAM_HASH : VIEW_HASHES.month;
      if (typeof window !== "undefined") {
        const nextUrl = buildMonthUrl(window.location, selectedMonth, nextHash);
        if (window.location.hash !== nextHash) {
          window.location.hash = nextHash;
        }
        window.history.replaceState(null, "", nextUrl);
      }
    },
    [selectedMonth],
  );

  const activeTab = route.kind === "mine" ? "mine" : "team";
  const showTabs = canTrackOwn && canViewTeamMonths;
  const combinedRefreshSignal = refreshSignal + localRefresh;
  const navForCurrentMonth = periodNav?.month === selectedMonth ? periodNav : null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-text-primary">Miesiąc</h1>
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshCw aria-hidden />}
          onClick={() => setLocalRefresh((value) => value + 1)}
        >
          Odśwież
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        {showTabs ? (
          <Tabs value={activeTab} onValueChange={handleTabChange}>
            <TabsList aria-label="Zakres miesiąca">
              <TabsTrigger value="mine">Mój miesiąc</TabsTrigger>
              <TabsTrigger value="team">Zespół</TabsTrigger>
            </TabsList>
          </Tabs>
        ) : (
          <div />
        )}

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            aria-label="Poprzedni miesiąc"
            icon={<ChevronLeft aria-hidden />}
            onClick={() => selectMonth(navForCurrentMonth?.previousMonth ?? previousMonthKey(selectedMonth))}
          >
            <span className="hidden sm:inline">Poprzedni</span>
          </Button>
          <span className="min-w-32 text-center text-sm font-medium text-text-primary tabular-nums" aria-live="polite">
            {formatMonthHeading(selectedMonth)}
          </span>
          <Button
            variant="outline"
            size="sm"
            aria-label="Następny miesiąc"
            onClick={() => navForCurrentMonth?.nextMonth && selectMonth(navForCurrentMonth.nextMonth)}
            disabled={!navForCurrentMonth || navForCurrentMonth.nextMonth === null}
          >
            <span className="hidden sm:inline">Następny</span>
            <ChevronRight aria-hidden />
          </Button>
        </div>
      </div>

      {/* Klucz z miesiącem: dane i zaznaczenia poprzedniego miesiąca nie zostają na ekranie przy zmianie. */}
      {route.kind === "person" ? (
        <PersonMonth
          key={`${route.employeeId}:${selectedMonth}`}
          client={client}
          month={selectedMonth}
          employeeId={route.employeeId}
          canApproveTime={canApproveTime}
          isDefaultMonth={usingDefaultMonth && !fallbackTried}
          refreshSignal={combinedRefreshSignal}
          onPeriodLoaded={handlePeriodLoaded}
          onFallbackPreviousMonth={handleFallbackPreviousMonth}
          onUnauthorized={onUnauthorized}
        />
      ) : route.kind === "team" ? (
        <TeamMonth
          key={selectedMonth}
          client={client}
          month={selectedMonth}
          isDefaultMonth={usingDefaultMonth && !fallbackTried}
          canApproveTime={canApproveTime}
          canExport={canExport}
          refreshSignal={combinedRefreshSignal}
          onPeriodLoaded={handlePeriodLoaded}
          onFallbackPreviousMonth={handleFallbackPreviousMonth}
          onUnauthorized={onUnauthorized}
        />
      ) : (
        <MyMonth
          key={selectedMonth}
          client={client}
          month={selectedMonth}
          isDefaultMonth={usingDefaultMonth && !fallbackTried}
          refreshSignal={combinedRefreshSignal}
          onPeriodLoaded={handlePeriodLoaded}
          onFallbackPreviousMonth={handleFallbackPreviousMonth}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  );
}
