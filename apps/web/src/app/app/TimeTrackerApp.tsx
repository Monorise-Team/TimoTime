"use client";

import {
  ApiError,
  createClient,
  TIME_ENTRY_KIND_LABELS,
  type Me,
  type TimeEntry,
  type TimeEntryKind,
} from "@timotime/client";
import { productThemes, ThemeProvider, ToastProvider, useToast } from "@monorise-team/ui";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { currentWeekRange, groupEntriesByDay, localDateKey, todayRange } from "@/lib/time-format";
import { MonthView } from "./MonthView";
import { MyTimeView } from "./MyTimeView";
import { ReportsView } from "./ReportsView";
import { SettingsView } from "./SettingsView";
import { LoadErrorView, LoadingView, NoAccessView, SignedOutView, SupportEndedView } from "./SignedOutView";
import { TeamView } from "./TeamView";
import { TimoTimeShell } from "./TimoTimeShell";
import {
  AUTH_ERROR_MESSAGES,
  DEFAULT_NO_ACCESS_MESSAGE,
  SETTINGS_SECTION_HASHES,
  VIEW_HASHES,
  buildSignInHref,
  formatStartToastTitle,
  formatStopToastTitle,
  isAccessDeniedError,
  parseMonthRouteFromHash,
  parseReminderDeepLink,
  parseSettingsSectionFromHash,
  parseViewFromHash,
  readClock,
  type AppView,
  type SettingsSection,
} from "./app-views";
import { parseMonthParam } from "./month-helpers";
import { parseReportPeriodParam } from "./reconciliation-helpers";

function subscribeLocation(onStoreChange: () => void): () => void {
  window.addEventListener("hashchange", onStoreChange);
  window.addEventListener("popstate", onStoreChange);
  return () => {
    window.removeEventListener("hashchange", onStoreChange);
    window.removeEventListener("popstate", onStoreChange);
  };
}

function getHashSnapshot(): string {
  return window.location.hash;
}

function getSearchSnapshot(): string {
  return window.location.search;
}

function getEmptySnapshot(): string {
  return "";
}

/** Aplikacja TimoTime w przeglądarce: sesja BFF w ciasteczku HttpOnly, to samo API `/api/v1`. */
export function TimeTrackerApp() {
  return (
    <ThemeProvider defaultTheme={productThemes.timotime}>
      <ToastProvider>
        <TimeTrackerContent />
      </ToastProvider>
    </ThemeProvider>
  );
}

function TimeTrackerContent() {
  const client = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const hash = useSyncExternalStore(subscribeLocation, getHashSnapshot, getEmptySnapshot);
  const search = useSyncExternalStore(subscribeLocation, getSearchSnapshot, getEmptySnapshot);
  const deepLink = useMemo(() => parseReminderDeepLink(search), [search]);
  const reportPeriod = useMemo(() => parseReportPeriodParam(search), [search]);
  const initialMonth = useMemo(() => parseMonthParam(search), [search]);
  const signInHref = useMemo(() => buildSignInHref({ pathname: "/", search, hash }), [search, hash]);

  const [me, setMe] = useState<Me | null>(null);
  // Zostaje po końcu sesji, żeby operator nie zobaczył zwykłego ekranu logowania
  const [supportSession, setSupportSession] = useState(false);
  const [authState, setAuthState] = useState<"loading" | "signed-out" | "signed-in" | "error">("loading");
  const [authError, setAuthError] = useState<string | null>(null);
  const [accessDeniedMessage, setAccessDeniedMessage] = useState<string | null>(null);
  const [current, setCurrent] = useState<TimeEntry | null>(null);
  const [todayEntries, setTodayEntries] = useState<TimeEntry[]>([]);
  const [weekEntries, setWeekEntries] = useState<TimeEntry[]>([]);
  // `null`: sumy z KivoTasks jeszcze się nie wczytały albo zapytanie się nie udało (wtedy nie pokazujemy „0 min”)
  const [taskMinutesByDate, setTaskMinutesByDate] = useState<ReadonlyMap<string, number> | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(0);
  const [teamRefreshSignal, setTeamRefreshSignal] = useState(0);

  const fetchTaskMinutes = useCallback(
    async (weekRange: { from: string; to: string }): Promise<ReadonlyMap<string, number> | null> => {
      try {
        const list = await client.time.taskTime({
          from: localDateKey(new Date(weekRange.from)),
          to: localDateKey(new Date(weekRange.to)),
        });
        return new Map(list.days.map((day) => [day.date, day.minutes]));
      } catch {
        return null;
      }
    },
    [client],
  );

  const fetchAll = useCallback(async () => {
    const profile = await client.session.me();

    if (!profile.capabilities.trackOwnTime) {
      let deniedMessage: string | null = null;
      const hasAnyAccess =
        profile.capabilities.viewTeam ||
        profile.capabilities.viewTeamMonths ||
        (profile.capabilities.viewReconciliation && profile.capabilities.hasTaskTime);
      if (!hasAnyAccess) {
        try {
          await client.time.current();
        } catch (error) {
          if (isAccessDeniedError(error)) {
            deniedMessage = error.message;
          } else {
            throw error;
          }
        }
        deniedMessage ??= DEFAULT_NO_ACCESS_MESSAGE;
      }
      return {
        profile,
        deniedMessage,
        active: null as TimeEntry | null,
        todayEntries: [] as TimeEntry[],
        weekEntries: [] as TimeEntry[],
        taskMinutes: new Map<string, number>() as ReadonlyMap<string, number> | null,
      };
    }

    try {
      const now = new Date();
      const today = todayRange(now);
      const week = currentWeekRange(now);
      const [active, todayList, weekList, taskMinutes] = await Promise.all([
        client.time.current(),
        client.time.entries(today),
        client.time.entries(week),
        profile.capabilities.hasTaskTime
          ? fetchTaskMinutes(week)
          : Promise.resolve<ReadonlyMap<string, number>>(new Map()),
      ]);
      return {
        profile,
        deniedMessage: null,
        active,
        todayEntries: todayList.entries,
        weekEntries: weekList.entries,
        taskMinutes,
      };
    } catch (error) {
      if (isAccessDeniedError(error)) {
        return {
          profile,
          deniedMessage: error.message,
          active: null as TimeEntry | null,
          todayEntries: [] as TimeEntry[],
          weekEntries: [] as TimeEntry[],
          taskMinutes: new Map<string, number>() as ReadonlyMap<string, number> | null,
        };
      }
      throw error;
    }
  }, [client, fetchTaskMinutes]);

  const loadTimeData = useCallback(async () => {
    const now = new Date();
    const week = currentWeekRange(now);
    const [active, todayList, weekList, taskMinutes] = await Promise.all([
      client.time.current(),
      client.time.entries(todayRange(now)),
      client.time.entries(week),
      me?.capabilities.hasTaskTime ? fetchTaskMinutes(week) : Promise.resolve<ReadonlyMap<string, number> | null>(null),
    ]);
    setCurrent(active);
    setTodayEntries(todayList.entries);
    setWeekEntries(weekList.entries);
    if (taskMinutes !== null) setTaskMinutesByDate(taskMinutes);
    setAccessDeniedMessage(null);
    setNowMs(readClock());
  }, [client, fetchTaskMinutes, me?.capabilities.hasTaskTime]);

  const reload = useCallback(async () => {
    setAuthState("loading");
    setAuthError(null);
    setAccessDeniedMessage(null);
    try {
      const data = await fetchAll();
      setMe(data.profile);
      setSupportSession(data.profile.support !== null);
      setAccessDeniedMessage(data.deniedMessage);
      setCurrent(data.active);
      setTodayEntries(data.todayEntries);
      setWeekEntries(data.weekEntries);
      if (data.taskMinutes !== null) setTaskMinutesByDate(data.taskMinutes);
      setNowMs(readClock());
      setAuthState("signed-in");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setMe(null);
        setAuthState("signed-out");
        return;
      }
      setAuthError(error instanceof Error ? error.message : "Nie udało się połączyć z serwerem TimoTime.");
      setAuthState("error");
    }
  }, [fetchAll]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setActionError(null);
    setTeamRefreshSignal((value) => value + 1);
    try {
      const data = await fetchAll();
      setMe(data.profile);
      setSupportSession(data.profile.support !== null);
      setAccessDeniedMessage(data.deniedMessage);
      setCurrent(data.active);
      setTodayEntries(data.todayEntries);
      setWeekEntries(data.weekEntries);
      if (data.taskMinutes !== null) setTaskMinutesByDate(data.taskMinutes);
      setNowMs(readClock());
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setMe(null);
        setAuthState("signed-out");
        return;
      }
      setActionError(error instanceof Error ? error.message : "Nie udało się odświeżyć danych.");
    } finally {
      setRefreshing(false);
    }
  }, [fetchAll]);

  useEffect(() => {
    let cancelled = false;
    const reason = new URLSearchParams(window.location.search).get("auth_error");
    fetchAll().then(
      (data) => {
        if (cancelled) return;
        setMe(data.profile);
        setSupportSession(data.profile.support !== null);
        setAccessDeniedMessage(data.deniedMessage);
        setCurrent(data.active);
        setTodayEntries(data.todayEntries);
        setWeekEntries(data.weekEntries);
        if (data.taskMinutes !== null) setTaskMinutesByDate(data.taskMinutes);
        setNowMs(readClock());
        setAuthState("signed-in");
      },
      (error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) {
          setMe(null);
          if (reason) {
            setAuthError(AUTH_ERROR_MESSAGES[reason] ?? AUTH_ERROR_MESSAGES.failed ?? "Nie udało się zalogować.");
          }
          setAuthState("signed-out");
          return;
        }
        setAuthError(error instanceof Error ? error.message : "Nie udało się połączyć z serwerem TimoTime.");
        setAuthState("error");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [fetchAll]);

  useEffect(() => {
    if (!current) return;
    const timer = window.setInterval(() => setNowMs(readClock()), 1000);
    return () => window.clearInterval(timer);
  }, [current]);

  const handleStart = useCallback(
    async (kind: TimeEntryKind) => {
      setBusy(true);
      setActionError(null);
      try {
        const trimmed = note.trim();
        const started = await client.time.start({ kind, note: trimmed || undefined });
        setNote("");
        setNowMs(readClock());
        await loadTimeData();
        toast({ title: formatStartToastTitle(started), tone: "success" });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          setAuthState("signed-out");
          return;
        }
        if (isAccessDeniedError(error)) {
          setAccessDeniedMessage(error.message);
          return;
        }
        setActionError(error instanceof Error ? error.message : "Nie udało się rozpocząć wpisu.");
      } finally {
        setBusy(false);
      }
    },
    [client, loadTimeData, note, toast],
  );

  const handleStop = useCallback(async () => {
    setBusy(true);
    setActionError(null);
    try {
      const stopped = await client.time.stop();
      const stoppedAtMs = readClock();
      setNowMs(stoppedAtMs);
      await loadTimeData();
      toast({
        title: formatStopToastTitle(stopped, stoppedAtMs),
        description: TIME_ENTRY_KIND_LABELS[stopped.kind],
        tone: "success",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setAuthState("signed-out");
        return;
      }
      if (isAccessDeniedError(error)) {
        setAccessDeniedMessage(error.message);
        return;
      }
      setActionError(error instanceof Error ? error.message : "Nie udało się zakończyć wpisu.");
    } finally {
      setBusy(false);
    }
  }, [client, loadTimeData, toast]);

  const handleSignOut = useCallback(async () => {
    setBusy(true);
    try {
      await client.session.signOut();
      setMe(null);
      setCurrent(null);
      setTodayEntries([]);
      setWeekEntries([]);
      setTaskMinutesByDate(null);
      setAccessDeniedMessage(null);
      setActionError(null);
      setAuthState("signed-out");
    } finally {
      setBusy(false);
    }
  }, [client]);

  const handleUnauthorized = useCallback(() => {
    setMe(null);
    setAuthState("signed-out");
  }, []);

  const navigateTo = useCallback((view: AppView) => {
    const nextHash = VIEW_HASHES[view];
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }, []);

  const navigateToSettings = useCallback((section: SettingsSection) => {
    const nextHash = SETTINGS_SECTION_HASHES[section];
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }, []);

  const dismissActionError = useCallback(() => {
    setActionError(null);
  }, []);

  const handleStartClick = useCallback(
    (kind: TimeEntryKind) => {
      void handleStart(kind);
    },
    [handleStart],
  );

  const handleStopClick = useCallback(() => {
    void handleStop();
  }, [handleStop]);

  const handleRefreshClick = useCallback(() => {
    void handleRefresh();
  }, [handleRefresh]);

  const handleSignOutClick = useCallback(() => {
    void handleSignOut();
  }, [handleSignOut]);

  const handleGoToTeam = useCallback(() => {
    navigateTo("team");
  }, [navigateTo]);

  const handleGoToReports = useCallback(() => {
    navigateTo("reports");
  }, [navigateTo]);

  const todayGroups = useMemo(
    () => (nowMs === 0 ? [] : groupEntriesByDay(todayEntries, nowMs, todayRange(new Date(nowMs)))),
    [todayEntries, nowMs],
  );
  const weekGroups = useMemo(
    () => (nowMs === 0 ? [] : groupEntriesByDay(weekEntries, nowMs, currentWeekRange(new Date(nowMs)))),
    [weekEntries, nowMs],
  );

  if (authState === "loading") {
    return <LoadingView />;
  }

  if (authState === "signed-out") {
    return supportSession ? <SupportEndedView /> : <SignedOutView authError={authError} signInHref={signInHref} />;
  }

  if (authState === "error" || !me) {
    return <LoadErrorView error={authError} onRetry={() => void reload()} />;
  }

  const canTrackOwn = me.capabilities.trackOwnTime && !accessDeniedMessage;
  const canApproveTime = me.capabilities.approveTime;
  const canViewTeamMonths = me.capabilities.viewTeamMonths;
  const canViewMonth = canTrackOwn || canViewTeamMonths;
  const canExportTimesheets = canApproveTime && me.capabilities.exportTimesheets;
  const canViewTeam = me.capabilities.viewTeam;
  const canViewReports = me.capabilities.viewReconciliation && me.capabilities.hasTaskTime;
  const canExportReports = canViewReports && me.capabilities.exportReconciliation;
  // E-mail z raportem ustawia sobie osoba z firmy, nie operator w trybie wsparcia
  const canSetReportEmail = canViewReports && !me.support;

  if (!canTrackOwn && !canViewTeamMonths && !canViewTeam && !canViewReports) {
    return (
      <NoAccessView
        me={me}
        message={accessDeniedMessage ?? DEFAULT_NO_ACCESS_MESSAGE}
        busy={busy}
        onRetry={() => void reload()}
        onSignOut={() => void handleSignOut()}
      />
    );
  }

  const activeView = parseViewFromHash(hash, { canViewTeam, canViewReports, canTrackOwn, canViewTeamMonths });
  const activeSettingsSection = parseSettingsSectionFromHash(hash, { canViewReports: canSetReportEmail });
  const monthRoute = parseMonthRouteFromHash(hash, { canTrackOwn, canViewTeamMonths });

  return (
    <TimoTimeShell
      organizationName={me.organization.name}
      personName={me.employee.fullName}
      accountEmail={me.account.email}
      apps={me.apps}
      support={me.support}
      view={activeView}
      canTrackOwn={canTrackOwn}
      canViewMonth={canViewMonth}
      canViewTeam={canViewTeam}
      canViewReports={canViewReports}
      hasActiveEntry={current !== null}
      busy={busy}
      actionError={actionError}
      onDismissActionError={dismissActionError}
      onNavigate={navigateTo}
      onNavigateSettings={navigateToSettings}
      onStart={handleStartClick}
      onStop={handleStopClick}
      onRefresh={handleRefreshClick}
      onSignOut={handleSignOutClick}
    >
      {activeView === "settings" ? (
        <SettingsView
          client={client}
          section={activeSettingsSection}
          canViewReports={canSetReportEmail}
          onSectionChange={navigateToSettings}
          onUnauthorized={handleUnauthorized}
          refreshSignal={teamRefreshSignal}
        />
      ) : activeView === "month" ? (
        <MonthView
          client={client}
          route={monthRoute}
          initialMonth={initialMonth}
          canTrackOwn={canTrackOwn}
          canViewTeamMonths={canViewTeamMonths}
          canApproveTime={canApproveTime}
          canExport={canExportTimesheets}
          onUnauthorized={handleUnauthorized}
          refreshSignal={teamRefreshSignal}
        />
      ) : activeView === "team" ? (
        <TeamView client={client} onUnauthorized={handleUnauthorized} refreshSignal={teamRefreshSignal} />
      ) : activeView === "reports" ? (
        <ReportsView
          client={client}
          canExport={canExportReports}
          canSetReportEmail={canSetReportEmail}
          initialPeriod={reportPeriod}
          onUnauthorized={handleUnauthorized}
          refreshSignal={teamRefreshSignal}
        />
      ) : (
        <MyTimeView
          canTrackOwn={canTrackOwn}
          canViewTeam={canViewTeam}
          canViewReports={canViewReports}
          accessDeniedMessage={accessDeniedMessage}
          current={current}
          nowMs={nowMs}
          note={note}
          onNoteChange={setNote}
          busy={busy}
          refreshing={refreshing}
          todayGroups={todayGroups}
          weekGroups={weekGroups}
          taskMinutesByDate={me.capabilities.hasTaskTime ? (taskMinutesByDate ?? undefined) : undefined}
          deepLink={deepLink}
          onStart={handleStartClick}
          onStop={handleStopClick}
          onRefresh={handleRefreshClick}
          onGoToTeam={handleGoToTeam}
          onGoToReports={handleGoToReports}
        />
      )}
    </TimoTimeShell>
  );
}
