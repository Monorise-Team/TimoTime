"use client";

import {
  ApiError,
  type ReconciliationFlag,
  type ReconciliationReport,
  type ReportEmailSettings,
  type TimoTimeClient,
} from "@timotime/client";
import type { ReconciliationPeriodType } from "@timotime/contracts";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  CardTitle,
  EmptyState,
  Select,
  Skeleton,
  Tabs,
  TabsList,
  TabsTrigger,
  cn,
  useToast,
  type BadgeTone,
} from "@monorise-team/ui";
import {
  CalendarOff,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Download,
  FileSpreadsheet,
  Mail,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { formatDayHeading } from "@/lib/time-format";
import {
  MONTH_DAY_OPTIONS,
  RECONCILIATION_FLAG_LABELS,
  WEEKDAY_OPTIONS,
  buildReportPeriodUrl,
  countMarkedDays,
  formatMarkedDaysCount,
  formatMinutes,
  formatPeriodLabel,
  formatSignedMinutes,
  monthKeyFromDate,
} from "./reconciliation-helpers";

export interface ReportsViewProps {
  client: TimoTimeClient;
  canExport: boolean;
  initialPeriod: string | null;
  onUnauthorized: () => void;
  /** Zwiększany przez paletę poleceń („Odśwież”), aby przeładować dane raportu. */
  refreshSignal: number;
}

type EmailMode = "OFF" | "WEEKLY" | "MONTHLY";

interface ReportLoadError {
  readonly message: string;
  readonly isInvalidPeriod: boolean;
}

const FLAG_BADGE_TONES: Record<ReconciliationFlag, BadgeTone> = {
  WORK_WITHOUT_TASKS: "warning",
  TASKS_OVER_WORK: "accent",
  ABSENCE: "neutral",
};

const FLAG_ICONS: Record<ReconciliationFlag, ReactNode> = {
  WORK_WITHOUT_TASKS: <TriangleAlert className="size-3.5" aria-hidden />,
  TASKS_OVER_WORK: <CircleAlert className="size-3.5" aria-hidden />,
  ABSENCE: <CalendarOff className="size-3.5" aria-hidden />,
};

function applyEmailSettingsToState(
  settings: ReportEmailSettings | null,
  setters: {
    setEmailMode: (mode: EmailMode) => void;
    setWeekday: (day: number) => void;
    setMonthDay: (day: number) => void;
  },
) {
  if (!settings) {
    setters.setEmailMode("OFF");
    return;
  }
  setters.setEmailMode(settings.frequency);
  if (settings.weekday !== null) setters.setWeekday(settings.weekday);
  if (settings.monthDay !== null) setters.setMonthDay(settings.monthDay);
}

/** Widok „Raport”: obecność a czas na zadaniach (tydzień lub miesiąc), CSV oraz e-mail z raportem. */
export function ReportsView({ client, canExport, initialPeriod, onUnauthorized, refreshSignal }: ReportsViewProps) {
  const { toast } = useToast();
  const tableHeadingId = useId();

  const [requestedPeriod, setRequestedPeriod] = useState<string | undefined>(initialPeriod ?? undefined);
  const [report, setReport] = useState<ReconciliationReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<ReportLoadError | null>(null);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());

  const [emailMode, setEmailMode] = useState<EmailMode>("OFF");
  const [weekday, setWeekday] = useState(1);
  const [monthDay, setMonthDay] = useState(1);
  const [emailLoading, setEmailLoading] = useState(true);
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  // Okres z adresu tylko przy otwarciu widoku: późniejsze zmiany `?period=` robi sam widok przez `replaceState`
  const [startPeriod] = useState(initialPeriod);
  const reportSeqRef = useRef(0);
  const lastRefreshSignal = useRef(refreshSignal);

  const loadReport = useCallback(
    async (period: string | undefined, options: { isRefresh?: boolean; syncResolvedUrl?: boolean } = {}) => {
      const seq = ++reportSeqRef.current;
      if (options.isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        const data = await client.reports.reconciliation(period ? { period } : undefined);
        if (seq !== reportSeqRef.current) return;
        setReport(data);
        setExpandedIds(new Set());
        if (options.syncResolvedUrl && typeof window !== "undefined") {
          const nextUrl = buildReportPeriodUrl(window.location, data.period.key);
          window.history.replaceState(null, "", nextUrl);
        }
      } catch (err) {
        if (seq !== reportSeqRef.current) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        const isInvalidPeriod = err instanceof ApiError && err.code === "VALIDATION_FAILED";
        setError({
          message: err instanceof Error ? err.message : "Nie udało się wczytać raportu.",
          isInvalidPeriod,
        });
      } finally {
        if (seq === reportSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [client, onUnauthorized],
  );

  const loadEmailSettings = useCallback(async () => {
    setEmailLoading(true);
    setEmailError(null);
    try {
      const settings = await client.reports.email();
      applyEmailSettingsToState(settings, { setEmailMode, setWeekday, setMonthDay });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setEmailError(err instanceof Error ? err.message : "Nie udało się wczytać ustawień e-maila.");
    } finally {
      setEmailLoading(false);
    }
  }, [client, onUnauthorized]);

  useEffect(() => {
    let cancelled = false;
    const seq = ++reportSeqRef.current;

    client.reports.reconciliation(startPeriod ? { period: startPeriod } : undefined).then(
      (data) => {
        if (cancelled || seq !== reportSeqRef.current) return;
        setReport(data);
        setError(null);
        setLoading(false);
      },
      (err: unknown) => {
        if (cancelled || seq !== reportSeqRef.current) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError({
          message: err instanceof Error ? err.message : "Nie udało się wczytać raportu.",
          isInvalidPeriod: err instanceof ApiError && err.code === "VALIDATION_FAILED",
        });
        setLoading(false);
      },
    );

    client.reports.email().then(
      (settings) => {
        if (cancelled) return;
        applyEmailSettingsToState(settings, { setEmailMode, setWeekday, setMonthDay });
        setEmailError(null);
        setEmailLoading(false);
      },
      (err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setEmailError(err instanceof Error ? err.message : "Nie udało się wczytać ustawień e-maila.");
        setEmailLoading(false);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [client, startPeriod, onUnauthorized]);

  useEffect(() => {
    if (refreshSignal === lastRefreshSignal.current) return;
    lastRefreshSignal.current = refreshSignal;
    void loadReport(report?.period.key ?? requestedPeriod, { isRefresh: true });
    void loadEmailSettings();
  }, [loadEmailSettings, loadReport, refreshSignal, report?.period.key, requestedPeriod]);

  const selectPeriod = useCallback(
    (nextPeriod: string | undefined) => {
      setRequestedPeriod(nextPeriod);
      if (typeof window !== "undefined") {
        const nextUrl = buildReportPeriodUrl(window.location, nextPeriod ?? null);
        window.history.replaceState(null, "", nextUrl);
      }
      void loadReport(nextPeriod, { syncResolvedUrl: nextPeriod === undefined });
    },
    [loadReport],
  );

  const handlePeriodTypeChange = useCallback(
    (value: string) => {
      const targetType = value as ReconciliationPeriodType;
      if (targetType === "MONTH") {
        if (!report || report.period.type === "MONTH") return;
        selectPeriod(monthKeyFromDate(report.period.from));
        return;
      }
      if (!report || report.period.type === "WEEK") return;
      selectPeriod(undefined);
    },
    [report, selectPeriod],
  );

  const togglePerson = useCallback((employeeId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(employeeId)) next.delete(employeeId);
      else next.add(employeeId);
      return next;
    });
  }, []);

  const handleSaveEmail = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setEmailSaving(true);
      try {
        if (emailMode === "OFF") {
          await client.reports.disableEmail();
          toast({
            title: "E-mail z raportem został wyłączony",
            tone: "success",
          });
        } else if (emailMode === "WEEKLY") {
          const saved = await client.reports.setEmail({ frequency: "WEEKLY", weekday });
          applyEmailSettingsToState(saved, { setEmailMode, setWeekday, setMonthDay });
          const weekdayLabel = WEEKDAY_OPTIONS.find((item) => item.value === weekday)?.accusative ?? "";
          toast({
            title: "Zapisano ustawienia e-maila z raportem",
            description: `Wysyłka co tydzień ${weekdayLabel} o 9:00 czasu firmy.`,
            tone: "success",
          });
        } else {
          const saved = await client.reports.setEmail({ frequency: "MONTHLY", monthDay });
          applyEmailSettingsToState(saved, { setEmailMode, setWeekday, setMonthDay });
          toast({
            title: "Zapisano ustawienia e-maila z raportem",
            description: `Wysyłka co miesiąc, ${monthDay}. dnia miesiąca o 9:00 czasu firmy.`,
            tone: "success",
          });
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        toast({
          title: "Nie udało się zapisać ustawień e-maila",
          description: err instanceof Error ? err.message : "Spróbuj ponownie.",
          tone: "danger",
        });
      } finally {
        setEmailSaving(false);
      }
    },
    [client, emailMode, monthDay, onUnauthorized, toast, weekday],
  );

  const activePeriodType: ReconciliationPeriodType = report?.period.type ?? "WEEK";
  const totalMarkedDays = report ? report.persons.reduce((sum, person) => sum + countMarkedDays(person.days), 0) : 0;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-text-primary">Obecność a czas na zadaniach</h1>
        <div className="flex flex-wrap items-center gap-2">
          {canExport && report ? (
            <Button asChild variant="outline" size="sm">
              <a href={client.reports.reconciliationCsvUrl({ period: report.period.key })} download>
                <Download aria-hidden />
                Pobierz CSV
              </a>
            </Button>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw aria-hidden />}
            onClick={() => void loadReport(report?.period.key ?? requestedPeriod, { isRefresh: true })}
            disabled={loading || refreshing}
          >
            {refreshing ? "Odświeżanie…" : "Odśwież"}
          </Button>
        </div>
      </div>

      {error ? (
        <Banner
          tone="danger"
          title="Nie udało się wczytać raportu"
          message={error.message}
          action={
            error.isInvalidPeriod
              ? { label: "Pokaż bieżący tydzień", onClick: () => selectPeriod(undefined) }
              : { label: "Spróbuj ponownie", onClick: () => void loadReport(requestedPeriod) }
          }
        />
      ) : null}

      <Card surface="middle" className="flex flex-col">
        <CardHeader className="flex-wrap justify-between gap-3">
          <Tabs value={activePeriodType} onValueChange={handlePeriodTypeChange}>
            <TabsList aria-label="Rodzaj okresu raportu">
              <TabsTrigger value="WEEK" disabled={loading || refreshing}>
                Tydzień
              </TabsTrigger>
              <TabsTrigger value="MONTH" disabled={loading || refreshing || !report}>
                Miesiąc
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              icon={<ChevronLeft aria-hidden />}
              onClick={() => report && selectPeriod(report.period.previousKey)}
              disabled={!report || loading || refreshing}
            >
              Poprzedni
            </Button>
            <span
              className="min-w-44 text-center text-sm font-medium text-text-primary tabular-nums"
              aria-live="polite"
            >
              {report ? formatPeriodLabel(report.period) : "Wczytywanie…"}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => report && selectPeriod(report.period.nextKey)}
              disabled={!report || loading || refreshing}
            >
              Następny
              <ChevronRight aria-hidden />
            </Button>
          </div>
        </CardHeader>

        <div className="p-4">
          {loading ? (
            <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie raportu">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : error || !report ? null : report.persons.length === 0 ? (
            <EmptyState
              icon={<FileSpreadsheet aria-hidden />}
              title="Brak danych w wybranym okresie"
              description="W tym okresie nikt z Twojego zakresu nie miał czasu pracy, czasu na zadaniach ani nieobecności."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm" aria-labelledby={tableHeadingId}>
                <caption id={tableHeadingId} className="sr-only">
                  Zestawienie czasu pracy i czasu na zadaniach za okres {formatPeriodLabel(report.period)}
                </caption>
                <thead>
                  <tr className="border-b border-border-primary text-xs font-medium tracking-wide text-text-tertiary uppercase">
                    <th scope="col" className="py-2.5 pr-3 text-left">
                      Osoba
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">
                      Czas pracy
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">
                      Na zadaniach
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">
                      Różnica
                    </th>
                    <th scope="col" className="py-2.5 pl-3 text-left whitespace-nowrap">
                      Oznaczenia
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.persons.map((person) => {
                    const isExpanded = expandedIds.has(person.employee.id);
                    const fullName =
                      `${person.employee.firstName} ${person.employee.lastName}`.trim() || person.employee.id;
                    const markedDays = countMarkedDays(person.days);
                    const hasAttentionFlag = person.days.some((day) =>
                      day.flags.some((flag) => flag === "WORK_WITHOUT_TASKS" || flag === "TASKS_OVER_WORK"),
                    );

                    return (
                      <PersonRows
                        key={person.employee.id}
                        person={person}
                        fullName={fullName}
                        isExpanded={isExpanded}
                        markedDays={markedDays}
                        hasAttentionFlag={hasAttentionFlag}
                        onToggle={() => togglePerson(person.employee.id)}
                      />
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-border-primary font-semibold text-text-primary">
                    <th scope="row" className="py-3 pr-3 text-left">
                      Razem
                    </th>
                    <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                      {formatMinutes(report.totals.workMinutes)}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                      {formatMinutes(report.totals.taskMinutes)}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                      {formatSignedMinutes(report.totals.differenceMinutes)}
                    </td>
                    <td className="py-3 pl-3 text-left text-xs font-medium text-text-secondary whitespace-nowrap">
                      {formatMarkedDaysCount(totalMarkedDays)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </Card>

      <Card surface="middle" className="flex flex-col">
        <CardHeader className="justify-between">
          <div className="flex items-center gap-2">
            <Mail className="size-4 text-text-secondary" aria-hidden />
            <CardTitle>E-mail z raportem</CardTitle>
          </div>
        </CardHeader>

        <div className="flex flex-col gap-4 p-4">
          <p className="text-sm text-text-secondary">
            E-mail przychodzi o 9:00 czasu firmy z linkiem do raportu za poprzedni tydzień albo miesiąc i nie zawiera
            liczb ani nazwisk.
          </p>

          {emailLoading ? (
            <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie ustawień e-maila">
              <Skeleton className="h-9 w-72" />
              <Skeleton className="h-10 w-64" />
            </div>
          ) : emailError ? (
            <Banner
              tone="danger"
              title="Nie udało się wczytać ustawień e-maila"
              message={emailError}
              action={{ label: "Spróbuj ponownie", onClick: () => void loadEmailSettings() }}
            />
          ) : (
            <form onSubmit={(event) => void handleSaveEmail(event)} className="flex flex-col items-start gap-4">
              <Tabs value={emailMode} onValueChange={(value) => setEmailMode(value as EmailMode)}>
                <TabsList aria-label="Częstotliwość e-maila z raportem">
                  <TabsTrigger value="OFF" disabled={emailSaving}>
                    Wyłączony
                  </TabsTrigger>
                  <TabsTrigger value="WEEKLY" disabled={emailSaving}>
                    Co tydzień
                  </TabsTrigger>
                  <TabsTrigger value="MONTHLY" disabled={emailSaving}>
                    Co miesiąc
                  </TabsTrigger>
                </TabsList>
              </Tabs>

              {emailMode === "WEEKLY" ? (
                <div className="w-full max-w-xs">
                  <Select
                    label="Dzień tygodnia"
                    value={String(weekday)}
                    onChange={(event) => setWeekday(Number(event.target.value))}
                    disabled={emailSaving}
                  >
                    {WEEKDAY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </Select>
                </div>
              ) : null}

              {emailMode === "MONTHLY" ? (
                <div className="w-full max-w-xs">
                  <Select
                    label="Dzień miesiąca"
                    value={String(monthDay)}
                    onChange={(event) => setMonthDay(Number(event.target.value))}
                    disabled={emailSaving}
                  >
                    {MONTH_DAY_OPTIONS.map((day) => (
                      <option key={day} value={day}>
                        {day}. dzień miesiąca
                      </option>
                    ))}
                  </Select>
                </div>
              ) : null}

              <Button type="submit" variant="primary" size="md" disabled={emailSaving}>
                {emailSaving ? "Zapisywanie…" : "Zapisz"}
              </Button>
            </form>
          )}
        </div>
      </Card>
    </div>
  );
}

function PersonRows({
  person,
  fullName,
  isExpanded,
  markedDays,
  hasAttentionFlag,
  onToggle,
}: {
  person: ReconciliationReport["persons"][number];
  fullName: string;
  isExpanded: boolean;
  markedDays: number;
  hasAttentionFlag: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr className="border-b border-border-secondary hover:bg-bg-hover/40">
        <th scope="row" className="py-2.5 pr-3 text-left font-medium text-text-primary">
          <button
            type="button"
            aria-expanded={isExpanded}
            onClick={onToggle}
            className="inline-flex items-center gap-2 rounded-control py-0.5 text-left font-medium text-text-primary hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <ChevronDown
              aria-hidden
              className={cn("size-4 shrink-0 text-text-tertiary transition-transform", !isExpanded && "-rotate-90")}
            />
            <span>{fullName}</span>
          </button>
        </th>
        <td className="px-3 py-2.5 text-right whitespace-nowrap text-text-primary tabular-nums">
          {formatMinutes(person.workMinutes)}
        </td>
        <td className="px-3 py-2.5 text-right whitespace-nowrap text-text-primary tabular-nums">
          {formatMinutes(person.taskMinutes)}
        </td>
        <td className="px-3 py-2.5 text-right whitespace-nowrap font-medium text-text-primary tabular-nums">
          {formatSignedMinutes(person.differenceMinutes)}
        </td>
        <td className="py-2.5 pl-3 text-left whitespace-nowrap">
          {markedDays > 0 ? (
            <Badge tone={hasAttentionFlag ? "warning" : "neutral"} className="px-2">
              {formatMarkedDaysCount(markedDays)}
            </Badge>
          ) : (
            <span className="text-xs text-text-tertiary">Brak</span>
          )}
        </td>
      </tr>

      {isExpanded
        ? person.days.map((day) => (
            <tr
              key={`${person.employee.id}:${day.date}`}
              className="border-b border-border-secondary/60 bg-bg-tertiary/40"
            >
              <th scope="row" className="py-2 pr-3 pl-9 text-left text-xs font-normal text-text-secondary">
                {formatDayHeading(day.date)}
              </th>
              <td className="px-3 py-2 text-right text-xs whitespace-nowrap text-text-secondary tabular-nums">
                {formatMinutes(day.workMinutes)}
              </td>
              <td className="px-3 py-2 text-right text-xs whitespace-nowrap text-text-secondary tabular-nums">
                {formatMinutes(day.taskMinutes)}
              </td>
              <td className="px-3 py-2 text-right text-xs whitespace-nowrap text-text-secondary tabular-nums">
                {formatSignedMinutes(day.differenceMinutes)}
              </td>
              <td className="py-2 pl-3 text-left">
                {day.flags.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {day.flags.map((flag) => (
                      <Badge
                        key={flag}
                        tone={FLAG_BADGE_TONES[flag]}
                        className="h-auto min-h-5 gap-1 px-2 py-0.5 whitespace-nowrap"
                      >
                        {FLAG_ICONS[flag]}
                        <span>{RECONCILIATION_FLAG_LABELS[flag]}</span>
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <span className="text-xs text-text-tertiary">Brak</span>
                )}
              </td>
            </tr>
          ))
        : null}
    </>
  );
}
