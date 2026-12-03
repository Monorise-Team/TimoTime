"use client";

import {
  ApiError,
  TIME_ENTRY_KIND_LABELS,
  type TeamAbsence,
  type TeamTimeEntry,
  type TimoTimeClient,
} from "@timotime/client";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  CardTitle,
  EmptyState,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@monorise-team/ui";
import { CalendarOff, Clock, RefreshCw, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  currentWeekRange,
  entryDurationMs,
  formatAbsenceDateRange,
  formatDuration,
  formatShortDate,
  formatTime,
  groupTeamEntriesByEmployee,
  todayRange,
  type TeamEmployeeGroup,
} from "@/lib/time-format";
import { KIND_TONES, readClock } from "./app-views";

export interface TeamViewProps {
  client: TimoTimeClient;
  onUnauthorized: () => void;
  /** Zwiększany przez paletę poleceń („Odśwież”), aby przeładować dane zespołu. */
  refreshSignal: number;
}

/** Widok „Zespół” dla kierowników i właścicieli: aktywne statusy, nieobecności oraz wpisy zespołu. */
export function TeamView({ client, onUnauthorized, refreshSignal }: TeamViewProps) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currentEntries, setCurrentEntries] = useState<TeamTimeEntry[]>([]);
  const [currentAbsences, setCurrentAbsences] = useState<TeamAbsence[]>([]);
  const [todayEntries, setTodayEntries] = useState<TeamTimeEntry[]>([]);
  const [todayAbsences, setTodayAbsences] = useState<TeamAbsence[]>([]);
  const [weekEntries, setWeekEntries] = useState<TeamTimeEntry[]>([]);
  const [weekAbsences, setWeekAbsences] = useState<TeamAbsence[]>([]);
  const [activeTab, setActiveTab] = useState<"today" | "week">("today");
  const [nowMs, setNowMs] = useState(0);
  const lastRefreshSignal = useRef(refreshSignal);

  const fetchTeamData = useCallback(async () => {
    const [activeList, todayList, weekList] = await Promise.all([
      client.team.current(),
      client.team.entries(todayRange()),
      client.team.entries(currentWeekRange()),
    ]);
    return {
      activeEntries: activeList.entries,
      activeAbsences: activeList.absences,
      todayEntries: todayList.entries,
      todayAbsences: todayList.absences,
      weekEntries: weekList.entries,
      weekAbsences: weekList.absences,
    };
  }, [client]);

  const reloadTeam = useCallback(
    async (isRefresh: boolean) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const data = await fetchTeamData();
        setCurrentEntries(data.activeEntries);
        setCurrentAbsences(data.activeAbsences);
        setTodayEntries(data.todayEntries);
        setTodayAbsences(data.todayAbsences);
        setWeekEntries(data.weekEntries);
        setWeekAbsences(data.weekAbsences);
        setNowMs(readClock());
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(err instanceof Error ? err.message : "Nie udało się wczytać danych zespołu.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [fetchTeamData, onUnauthorized],
  );

  useEffect(() => {
    let cancelled = false;
    fetchTeamData().then(
      (data) => {
        if (cancelled) return;
        setCurrentEntries(data.activeEntries);
        setCurrentAbsences(data.activeAbsences);
        setTodayEntries(data.todayEntries);
        setTodayAbsences(data.todayAbsences);
        setWeekEntries(data.weekEntries);
        setWeekAbsences(data.weekAbsences);
        setNowMs(readClock());
        setLoading(false);
      },
      (err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(err instanceof Error ? err.message : "Nie udało się wczytać danych zespołu.");
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [fetchTeamData, onUnauthorized]);

  useEffect(() => {
    if (refreshSignal === lastRefreshSignal.current) return;
    lastRefreshSignal.current = refreshSignal;
    void reloadTeam(true);
  }, [refreshSignal, reloadTeam]);

  useEffect(() => {
    if (currentEntries.length === 0) return;
    const timer = window.setInterval(() => setNowMs(readClock()), 1000);
    return () => window.clearInterval(timer);
  }, [currentEntries.length]);

  const todayGroups = useMemo(
    () =>
      nowMs === 0 ? [] : groupTeamEntriesByEmployee(todayEntries, nowMs, todayRange(new Date(nowMs)), todayAbsences),
    [todayEntries, todayAbsences, nowMs],
  );

  const weekGroups = useMemo(
    () =>
      nowMs === 0
        ? []
        : groupTeamEntriesByEmployee(weekEntries, nowMs, currentWeekRange(new Date(nowMs)), weekAbsences),
    [weekEntries, weekAbsences, nowMs],
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-text-primary">Zespół</h1>
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshCw aria-hidden />}
          onClick={() => void reloadTeam(true)}
          disabled={loading || refreshing}
        >
          {refreshing ? "Odświeżanie…" : "Odśwież"}
        </Button>
      </div>

      {error ? (
        <Banner
          tone="danger"
          title="Nie udało się wczytać widoku zespołu"
          message={error}
          action={{ label: "Spróbuj ponownie", onClick: () => void reloadTeam(false) }}
        />
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie danych zespołu">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-56 w-full" />
        </div>
      ) : error ? null : (
        <>
          <Card surface="middle" className="flex flex-col">
            <CardHeader className="justify-between">
              <div className="flex items-center gap-2">
                <CardTitle>Kto teraz pracuje</CardTitle>
                <Badge tone={currentEntries.length > 0 ? "success" : "neutral"}>{currentEntries.length}</Badge>
              </div>
            </CardHeader>

            <div className="p-4">
              {currentEntries.length === 0 ? (
                <EmptyState
                  icon={<Users aria-hidden />}
                  title="Nikt teraz nie pracuje"
                  description="Gdy osoby z Twojego zespołu rozpoczną pracę, ich bieżący status pojawi się tutaj."
                />
              ) : (
                <ul className="flex flex-col gap-2">
                  {currentEntries.map((entry) => {
                    const fullName = `${entry.employee.firstName} ${entry.employee.lastName}`.trim();
                    return (
                      <li
                        key={entry.id}
                        className="mr-row flex flex-wrap items-center justify-between gap-2 bg-bg-tertiary/60 px-[var(--mr-row-px)] py-[var(--mr-row-py)]"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-text-primary">{fullName}</span>
                          <Badge tone={KIND_TONES[entry.kind]} className="px-2">
                            {TIME_ENTRY_KIND_LABELS[entry.kind]}
                          </Badge>
                          <span className="text-xs text-text-secondary tabular-nums">
                            od {formatTime(entry.startedAt)}
                          </span>
                          {entry.note ? <span className="text-xs text-text-secondary">({entry.note})</span> : null}
                        </div>
                        <span className="text-sm font-medium text-text-primary tabular-nums">
                          {formatDuration(entryDurationMs(entry, nowMs))}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </Card>

          <Card surface="middle" className="flex flex-col">
            <CardHeader className="justify-between">
              <div className="flex items-center gap-2">
                <CardTitle>Nieobecni dzisiaj</CardTitle>
                <Badge tone="neutral">{currentAbsences.length}</Badge>
              </div>
            </CardHeader>

            <div className="p-4">
              {currentAbsences.length === 0 ? (
                <EmptyState
                  icon={<CalendarOff aria-hidden />}
                  title="Nikt nie jest dzisiaj nieobecny"
                  description="Zatwierdzone nieobecności osób z Twojego zespołu pojawią się tutaj."
                />
              ) : (
                <ul className="flex flex-col gap-2">
                  {currentAbsences.map((absence) => {
                    const fullName = `${absence.employee.firstName} ${absence.employee.lastName}`.trim();
                    return (
                      <li
                        key={absence.id}
                        className="mr-row flex flex-wrap items-center justify-between gap-2 bg-bg-tertiary/60 px-[var(--mr-row-px)] py-[var(--mr-row-py)]"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-text-primary">{fullName}</span>
                          <Badge tone="neutral" className="px-2">
                            Nieobecność
                          </Badge>
                        </div>
                        <span className="text-xs text-text-secondary tabular-nums">
                          {formatAbsenceDateRange(absence.startDate, absence.endDate)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </Card>

          <Card surface="middle" className="flex flex-col">
            <Tabs
              value={activeTab}
              onValueChange={(value) => setActiveTab(value === "week" ? "week" : "today")}
              className="flex flex-col"
            >
              <CardHeader className="justify-between">
                <CardTitle>Wpisy zespołu</CardTitle>
                <TabsList aria-label="Zakres wpisów zespołu">
                  <TabsTrigger value="today">Dzisiaj</TabsTrigger>
                  <TabsTrigger value="week">Ten tydzień</TabsTrigger>
                </TabsList>
              </CardHeader>

              <TabsContent value="today" className="p-4">
                <TeamEmployeeGroupList
                  groups={todayGroups}
                  showEntryDate={false}
                  emptyTitle="Brak wpisów i nieobecności zespołu z dzisiaj"
                  emptyDescription="Dzisiejsze wpisy czasu pracy oraz nieobecności osób z Twojego zespołu pojawią się w tym miejscu."
                />
              </TabsContent>

              <TabsContent value="week" className="p-4">
                <TeamEmployeeGroupList
                  groups={weekGroups}
                  showEntryDate={true}
                  emptyTitle="Brak wpisów i nieobecności zespołu w tym tygodniu"
                  emptyDescription="Wpisy czasu pracy oraz nieobecności zespołu od poniedziałku do niedzieli pojawią się w tym miejscu."
                />
              </TabsContent>
            </Tabs>
          </Card>
        </>
      )}
    </div>
  );
}

function TeamEmployeeGroupList({
  groups,
  showEntryDate,
  emptyTitle,
  emptyDescription,
}: {
  groups: TeamEmployeeGroup[];
  showEntryDate: boolean;
  emptyTitle: string;
  emptyDescription: string;
}) {
  if (groups.length === 0) {
    return <EmptyState icon={<Clock aria-hidden />} title={emptyTitle} description={emptyDescription} />;
  }

  return (
    <div className="flex flex-col gap-5">
      {groups.map((group) => (
        <section key={group.employee.id} aria-label={group.fullName} className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border-secondary pb-1.5">
            <h3 className="text-sm font-semibold text-text-primary">{group.fullName}</h3>
            {group.entries.length > 0 ? (
              <div className="flex items-center gap-3 text-xs text-text-secondary tabular-nums">
                <span>Suma pracy: {formatDuration(group.workMs)}</span>
                {group.breakMs > 0 ? <span>Przerwy: {formatDuration(group.breakMs)}</span> : null}
              </div>
            ) : null}
          </div>

          <ul className="flex flex-col gap-1.5">
            {group.absences.map((absence) => (
              <li
                key={`absence:${absence.id}`}
                className="mr-row flex flex-wrap items-center justify-between gap-2 bg-bg-tertiary/60 px-[var(--mr-row-px)] py-[var(--mr-row-py)]"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="neutral" className="px-2">
                    Nieobecność
                  </Badge>
                  <span className="text-sm text-text-primary tabular-nums">
                    {formatAbsenceDateRange(absence.startDate, absence.endDate)}
                  </span>
                </div>
              </li>
            ))}

            {group.entries.map((slice) => {
              const { entry } = slice;
              const startLabel = slice.startedBeforeRange ? "00:00" : formatTime(entry.startedAt);
              const endLabel = slice.endedAfterRange ? "24:00" : entry.endedAt ? formatTime(entry.endedAt) : "teraz";
              const rangeLabel = showEntryDate
                ? `${formatShortDate(entry.startedAt)}, ${startLabel} do ${endLabel}`
                : `${startLabel} do ${endLabel}`;
              return (
                <li
                  key={entry.id}
                  className="mr-row flex flex-wrap items-center justify-between gap-2 bg-bg-tertiary/60 px-[var(--mr-row-px)] py-[var(--mr-row-py)]"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={KIND_TONES[entry.kind]} className="px-2">
                      {TIME_ENTRY_KIND_LABELS[entry.kind]}
                    </Badge>
                    <span className="text-sm text-text-primary tabular-nums">{rangeLabel}</span>
                    {entry.note ? <span className="text-xs text-text-secondary">({entry.note})</span> : null}
                  </div>
                  <span className="text-sm font-medium text-text-primary tabular-nums">
                    {formatDuration(slice.durationMs)}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
