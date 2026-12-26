"use client";

import { ApiError, type TeamTimesheetList, type TimoTimeClient } from "@timotime/client";
import { MAX_APPROVED_TIMESHEETS } from "@timotime/contracts";
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Skeleton,
  useToast,
} from "@monorise-team/ui";
import { CalendarDays, Check, Download } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { PeriodNavInfo } from "./MyMonth";
import { monthPersonHash } from "./app-views";
import {
  TIMESHEET_STATE_LABELS,
  TIMESHEET_STATE_TONES,
  canSelectForApproval,
  chunkEmployeeIds,
  defaultSelectableIds,
  formatApprovalOutcomeReason,
  formatApprovedPersonsCount,
  formatMonthHeading,
  formatMonthNameCapitalized,
  formatPersonLastFirst,
  formatPersonsGenitive,
  formatTeamPersonBlockers,
} from "./month-helpers";
import { formatMinutes } from "./reconciliation-helpers";

export interface TeamMonthProps {
  client: TimoTimeClient;
  month: string;
  isDefaultMonth: boolean;
  /** Bez tego (tryb wsparcia, ADR-0119) lista jest tylko do odczytu. */
  canApproveTime: boolean;
  canExport: boolean;
  refreshSignal: number;
  onPeriodLoaded: (nav: PeriodNavInfo) => void;
  onFallbackPreviousMonth: () => void;
  onUnauthorized: () => void;
}

interface SkippedPerson {
  readonly employeeId: string;
  readonly name: string;
  readonly reason: string;
}

/** Pobiera plik z adresu API tak jak link z atrybutem `download` (pozycja menu nie może być linkiem). */
function downloadFile(url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  link.click();
}

/** Lista miesięcy zespołu w zakresie zatwierdzania: przeszkody, zaznaczanie, zatwierdzanie partiami i CSV. */
export function TeamMonth({
  client,
  month,
  isDefaultMonth,
  canApproveTime,
  canExport,
  refreshSignal,
  onPeriodLoaded,
  onFallbackPreviousMonth,
  onUnauthorized,
}: TeamMonthProps) {
  const captionId = useId();
  const { toast } = useToast();
  const [data, setData] = useState<TeamTimesheetList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [approving, setApproving] = useState(false);
  const [skipped, setSkipped] = useState<SkippedPerson[]>([]);
  const [approveError, setApproveError] = useState<string | null>(null);

  const seqRef = useRef(0);

  const load = useCallback(
    async (targetMonth: string, allowFallback: boolean) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      try {
        const result = await client.team.months(targetMonth);
        if (seq !== seqRef.current) return;
        setData(result);
        setSelectedIds(new Set());
        onPeriodLoaded({
          month: result.month,
          previousMonth: result.previousMonth,
          nextMonth: result.nextMonth,
        });
      } catch (err) {
        if (seq !== seqRef.current) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        if (allowFallback && err instanceof ApiError && err.status === 422) {
          onFallbackPreviousMonth();
          return;
        }
        setError(err instanceof Error ? err.message : "Nie udało się wczytać miesięcy zespołu.");
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [client, onFallbackPreviousMonth, onPeriodLoaded, onUnauthorized],
  );

  useEffect(() => {
    let cancelled = false;
    const seq = ++seqRef.current;

    client.team.months(month).then(
      (result) => {
        if (cancelled || seq !== seqRef.current) return;
        setData(result);
        setSelectedIds(new Set());
        setSkipped([]);
        setApproveError(null);
        setError(null);
        setLoading(false);
        onPeriodLoaded({
          month: result.month,
          previousMonth: result.previousMonth,
          nextMonth: result.nextMonth,
        });
      },
      (err: unknown) => {
        if (cancelled || seq !== seqRef.current) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        if (isDefaultMonth && err instanceof ApiError && err.status === 422) {
          onFallbackPreviousMonth();
          return;
        }
        setError(err instanceof Error ? err.message : "Nie udało się wczytać miesięcy zespołu.");
        setLoading(false);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [client, isDefaultMonth, month, onFallbackPreviousMonth, onPeriodLoaded, onUnauthorized, refreshSignal]);

  const selectableDefaultIds = useMemo(() => (data ? defaultSelectableIds(data.persons) : []), [data]);

  const allDefaultSelected = selectableDefaultIds.length > 0 && selectableDefaultIds.every((id) => selectedIds.has(id));
  const someDefaultSelected = selectableDefaultIds.some((id) => selectedIds.has(id));

  const toggleAllDefault = useCallback(() => {
    setSelectedIds((prev) => {
      if (selectableDefaultIds.length === 0) return prev;
      const shouldUnselect = selectableDefaultIds.every((id) => prev.has(id));
      const next = new Set(prev);
      if (shouldUnselect) {
        for (const id of selectableDefaultIds) next.delete(id);
      } else {
        for (const id of selectableDefaultIds) next.add(id);
      }
      return next;
    });
  }, [selectableDefaultIds]);

  const toggleOne = useCallback((employeeId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(employeeId)) next.delete(employeeId);
      else next.add(employeeId);
      return next;
    });
  }, []);

  const handleConfirmApprove = useCallback(async () => {
    if (!data || selectedIds.size === 0) return;
    setApproving(true);
    setApproveError(null);
    setSkipped([]);

    const namesById = new Map(data.persons.map((p) => [p.employee.id, formatPersonLastFirst(p.employee)]));
    const batches = chunkEmployeeIds([...selectedIds], MAX_APPROVED_TIMESHEETS);
    let approvedCount = 0;
    const skippedList: SkippedPerson[] = [];

    try {
      for (const batch of batches) {
        const response = await client.team.approve(data.month, { employeeIds: batch });
        for (const result of response.results) {
          if (result.outcome === "APPROVED") {
            approvedCount += 1;
          } else {
            skippedList.push({
              employeeId: result.employeeId,
              name: namesById.get(result.employeeId) ?? result.employeeId,
              reason: formatApprovalOutcomeReason(result.outcome, result.blockers),
            });
          }
        }
      }
      if (approvedCount > 0) {
        toast({ title: formatApprovedPersonsCount(approvedCount), tone: "success" });
      }
      setSkipped(skippedList);
      await load(data.month, false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setApproveError(err instanceof Error ? err.message : "Nie udało się zatwierdzić zaznaczonych miesięcy.");
      await load(data.month, false);
    } finally {
      setApproving(false);
    }
  }, [client, data, load, onUnauthorized, selectedIds, toast]);

  if (loading && !data) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie miesięcy zespołu">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <Banner
        tone="danger"
        title="Nie udało się wczytać miesięcy zespołu"
        message={error}
        action={{ label: "Spróbuj ponownie", onClick: () => void load(month, false) }}
      />
    );
  }

  if (!data) return null;

  const showApproval = data.ended && canApproveTime;

  return (
    <div className="flex flex-col gap-4">
      {!data.ended ? (
        <Banner
          tone="accent"
          message={`${formatMonthNameCapitalized(data.month)} jeszcze trwa.${canApproveTime ? " Zatwierdzisz go po ostatnim dniu miesiąca." : ""}`}
        />
      ) : null}

      {approveError ? <Banner tone="danger" message={approveError} onDismiss={() => setApproveError(null)} /> : null}

      {skipped.length > 0 ? (
        <Banner
          tone="warning"
          title="Część osób została pominięta"
          onDismiss={() => setSkipped([])}
          message={
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">
              {skipped.map((item) => (
                <li key={item.employeeId}>
                  <span className="font-medium">{item.name}:</span> {item.reason}
                </li>
              ))}
            </ul>
          }
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {showApproval ? (
            <Button
              variant="primary"
              size="sm"
              icon={<Check aria-hidden />}
              disabled={selectedIds.size === 0 || approving}
              onClick={() => setConfirmOpen(true)}
            >
              {approving ? "Zatwierdzanie…" : `Zatwierdź zaznaczone (${selectedIds.size})`}
            </Button>
          ) : null}
        </div>

        {canExport ? (
          <Menu>
            <MenuTrigger asChild>
              <Button variant="outline" size="sm" icon={<Download aria-hidden />}>
                Pobierz
              </Button>
            </MenuTrigger>
            <MenuContent align="end">
              <MenuLabel>Jeden wiersz na osobę</MenuLabel>
              <MenuItem onSelect={() => downloadFile(client.team.monthFileUrl(data.month, "xlsx", "SUMMARY"))}>
                Excel (XLSX)
              </MenuItem>
              <MenuItem onSelect={() => downloadFile(client.team.monthFileUrl(data.month, "pdf", "SUMMARY"))}>
                PDF
              </MenuItem>
              <MenuItem onSelect={() => downloadFile(client.team.monthFileUrl(data.month, "csv", "SUMMARY"))}>
                CSV
              </MenuItem>
              <MenuSeparator />
              <MenuLabel>Jeden wiersz na dzień</MenuLabel>
              <MenuItem onSelect={() => downloadFile(client.team.monthFileUrl(data.month, "xlsx", "DAYS"))}>
                Excel (XLSX)
              </MenuItem>
              <MenuItem onSelect={() => downloadFile(client.team.monthFileUrl(data.month, "pdf", "DAYS"))}>
                PDF
              </MenuItem>
              <MenuItem onSelect={() => downloadFile(client.team.monthFileUrl(data.month, "csv", "DAYS"))}>
                CSV
              </MenuItem>
            </MenuContent>
          </Menu>
        ) : null}
      </div>

      <Card surface="middle" className="flex flex-col">
        <div className="p-4">
          {data.persons.length === 0 ? (
            <EmptyState
              icon={<CalendarDays aria-hidden />}
              title={canApproveTime ? "Brak osób w Twoim zakresie" : "Brak osób"}
              description={
                canApproveTime
                  ? "W tym miesiącu nie ma osób, których czas pracy możesz zatwierdzać."
                  : "W tym miesiącu nikt nie ma czasu pracy w TimoTime."
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm" aria-labelledby={captionId}>
                <caption id={captionId} className="sr-only">
                  Miesiące czasu pracy zespołu za {formatMonthHeading(data.month)}
                </caption>
                <thead>
                  <tr className="border-b border-border-primary text-xs font-medium tracking-wide text-text-tertiary uppercase">
                    {showApproval ? (
                      <th scope="col" className="w-10 py-2.5 pr-2 text-left">
                        <Checkbox
                          aria-label="Zaznacz wszystkie"
                          checked={allDefaultSelected ? true : someDefaultSelected ? "indeterminate" : false}
                          disabled={selectableDefaultIds.length === 0 || approving}
                          onCheckedChange={toggleAllDefault}
                        />
                      </th>
                    ) : null}
                    <th scope="col" className="py-2.5 pr-3 text-left whitespace-nowrap">
                      Osoba
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-left whitespace-nowrap">
                      Stan
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">
                      Czas pracy
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">
                      Norma
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">
                      Nadgodziny
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">
                      Noc
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right whitespace-nowrap">
                      Dni wolne
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.persons.map((person) => {
                    const name = formatPersonLastFirst(person.employee);
                    const selectable = data.ended && canSelectForApproval(person);
                    const blockers = formatTeamPersonBlockers(person, { canApproveTime });

                    return (
                      <tr key={person.employee.id} className="border-b border-border-secondary hover:bg-bg-hover/40">
                        {showApproval ? (
                          <td className="py-2.5 pr-2">
                            <Checkbox
                              aria-label={`Zaznacz ${name}`}
                              checked={selectedIds.has(person.employee.id)}
                              disabled={!selectable || approving}
                              onCheckedChange={() => toggleOne(person.employee.id)}
                            />
                          </td>
                        ) : null}
                        <th
                          scope="row"
                          className="py-2.5 pr-3 text-left font-medium text-text-primary whitespace-nowrap"
                        >
                          <a
                            href={monthPersonHash(person.employee.id)}
                            className="text-text-primary underline-offset-2 hover:text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                          >
                            {name}
                          </a>
                        </th>
                        <td className="px-3 py-2.5 text-left whitespace-nowrap">
                          <Badge tone={TIMESHEET_STATE_TONES[person.state]} className="px-2">
                            {TIMESHEET_STATE_LABELS[person.state]}
                          </Badge>
                          {blockers.length > 0 ? (
                            <p className="mt-1 text-xs text-text-secondary">{blockers.join(", ")}</p>
                          ) : null}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right whitespace-nowrap tabular-nums ${
                            person.totals.workMinutes === 0 ? "text-text-tertiary" : "text-text-primary"
                          }`}
                        >
                          {formatMinutes(person.totals.workMinutes)}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right whitespace-nowrap tabular-nums ${
                            person.totals.normMinutes === 0 ? "text-text-tertiary" : "text-text-primary"
                          }`}
                        >
                          {formatMinutes(person.totals.normMinutes)}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right whitespace-nowrap tabular-nums ${
                            person.totals.overtimeMinutes === 0 ? "text-text-tertiary" : "font-medium text-text-primary"
                          }`}
                        >
                          {formatMinutes(person.totals.overtimeMinutes)}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right whitespace-nowrap tabular-nums ${
                            person.totals.nightMinutes === 0 ? "text-text-tertiary" : "font-medium text-text-primary"
                          }`}
                        >
                          {formatMinutes(person.totals.nightMinutes)}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right whitespace-nowrap tabular-nums ${
                            person.totals.dayOffWorkMinutes === 0
                              ? "text-text-tertiary"
                              : "font-medium text-text-primary"
                          }`}
                        >
                          {formatMinutes(person.totals.dayOffWorkMinutes)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Zatwierdzić miesiąc dla ${formatPersonsGenitive(selectedIds.size)}?`}
        description="Zatwierdzenie zamyka wpisy czasu pracy w tym miesiącu. Późniejsza zmiana wymaga ponownego otwarcia."
        confirmLabel="Zatwierdź"
        cancelLabel="Anuluj"
        onConfirm={() => void handleConfirmApprove()}
      />
    </div>
  );
}
