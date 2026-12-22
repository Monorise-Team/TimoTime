"use client";

import { ApiError, type TimeCorrection, type Timesheet, type TimoTimeClient } from "@timotime/client";
import { Banner, Button, Card, CardHeader, CardTitle, Skeleton, useToast } from "@monorise-team/ui";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CorrectionCard } from "./CorrectionCard";
import { CorrectionDialog, type CorrectionDialogMode } from "./CorrectionDialog";
import { TimesheetDaysTable, TimesheetStateHeader, TimesheetTotalsBar } from "./TimesheetDaysTable";
import { APPROVED_MONTH_MESSAGE, NO_WORK_SCHEDULE_BANNER } from "./month-helpers";

export interface PeriodNavInfo {
  readonly month: string;
  readonly previousMonth: string;
  readonly nextMonth: string | null;
}

export interface MyMonthProps {
  client: TimoTimeClient;
  month: string;
  isDefaultMonth: boolean;
  refreshSignal: number;
  onPeriodLoaded: (nav: PeriodNavInfo) => void;
  onFallbackPreviousMonth: () => void;
  onUnauthorized: () => void;
}

/** Własny miesiąc czasu pracy: sumy, dni z wpisami, zgłaszanie i wycofywanie poprawek. */
export function MyMonth({
  client,
  month,
  isDefaultMonth,
  refreshSignal,
  onPeriodLoaded,
  onFallbackPreviousMonth,
  onUnauthorized,
}: MyMonthProps) {
  const { toast } = useToast();
  const [data, setData] = useState<Timesheet | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<CorrectionDialogMode | null>(null);

  const seqRef = useRef(0);

  const load = useCallback(
    async (targetMonth: string, allowFallback: boolean) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      try {
        const result = await client.time.month(targetMonth);
        if (seq !== seqRef.current) return;
        setData(result);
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
        setError(err instanceof Error ? err.message : "Nie udało się wczytać miesiąca.");
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [client, onFallbackPreviousMonth, onPeriodLoaded, onUnauthorized],
  );

  useEffect(() => {
    let cancelled = false;
    const seq = ++seqRef.current;

    client.time.month(month).then(
      (result) => {
        if (cancelled || seq !== seqRef.current) return;
        setData(result);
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
        setError(err instanceof Error ? err.message : "Nie udało się wczytać miesiąca.");
        setLoading(false);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [client, isDefaultMonth, month, onFallbackPreviousMonth, onPeriodLoaded, onUnauthorized, refreshSignal]);

  const pendingEntryIds = useMemo(() => {
    if (!data) return new Set<string>();
    return new Set(data.corrections.filter((c) => c.status === "PENDING").map((c) => c.entryId));
  }, [data]);

  const handleWithdraw = useCallback(
    async (correction: TimeCorrection) => {
      setWithdrawingId(correction.id);
      setActionError(null);
      try {
        await client.time.withdrawCorrection(correction.id);
        toast({ title: "Poprawka została wycofana", tone: "success" });
        await load(month, false);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setActionError(err instanceof Error ? err.message : "Nie udało się wycofać poprawki.");
        if (err instanceof ApiError && err.status === 409) {
          await load(month, false);
        }
      } finally {
        setWithdrawingId(null);
      }
    },
    [client, load, month, onUnauthorized, toast],
  );

  const openAddDialog = useCallback(() => {
    if (!data) return;
    setDialogMode({ action: "ADD", defaultDate: data.from });
    setDialogOpen(true);
  }, [data]);

  if (loading && !data) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie miesiąca">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <Banner
        tone="danger"
        title="Nie udało się wczytać miesiąca"
        message={error}
        action={{ label: "Spróbuj ponownie", onClick: () => void load(month, false) }}
      />
    );
  }

  if (!data) return null;

  const isApproved = data.state === "APPROVED";

  return (
    <div className="flex flex-col gap-5">
      {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}

      {!data.hasWorkSchedule ? <Banner tone="warning" message={NO_WORK_SCHEDULE_BANNER} /> : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <TimesheetStateHeader
          state={data.state}
          reopenedAt={data.reopenedAt}
          reopenReason={data.reopenReason}
          timeZone={data.timeZone}
        />

        {isApproved ? null : (
          <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={openAddDialog}>
            Dodaj brakujący wpis
          </Button>
        )}
      </div>

      {isApproved ? <Banner tone="neutral" message={APPROVED_MONTH_MESSAGE} /> : null}

      <TimesheetTotalsBar totals={data.totals} />

      <Card surface="middle" className="flex flex-col">
        <CardHeader>
          <CardTitle>Dni miesiąca</CardTitle>
        </CardHeader>
        <div className="p-4 pt-2">
          <TimesheetDaysTable
            timesheet={data}
            canRequestCorrections={!isApproved}
            pendingEntryIds={pendingEntryIds}
            onEditEntry={(entry) => {
              setDialogMode({ action: "CHANGE", entry });
              setDialogOpen(true);
            }}
            onRemoveEntry={(entry) => {
              setDialogMode({ action: "REMOVE", entry });
              setDialogOpen(true);
            }}
          />
        </div>
      </Card>

      <Card surface="middle" className="flex flex-col">
        <CardHeader>
          <CardTitle>Poprawki miesiąca</CardTitle>
        </CardHeader>
        <div className="p-4 pt-2">
          {data.corrections.length === 0 ? (
            <p className="text-sm text-text-secondary">Nie ma jeszcze żadnych poprawek w tym miesiącu.</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {data.corrections.map((correction) => (
                <CorrectionCard
                  key={correction.id}
                  correction={correction}
                  timeZone={data.timeZone}
                  actions={
                    correction.status === "PENDING" && !isApproved ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={withdrawingId === correction.id}
                        onClick={() => void handleWithdraw(correction)}
                      >
                        {withdrawingId === correction.id ? "Wycofywanie…" : "Wycofaj"}
                      </Button>
                    ) : undefined
                  }
                />
              ))}
            </ul>
          )}
        </div>
      </Card>

      <CorrectionDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        mode={dialogMode}
        timeZone={data.timeZone}
        minDate={data.from}
        maxDate={data.to}
        client={client}
        onUnauthorized={onUnauthorized}
        onSubmitted={() => {
          toast({ title: "Poprawka została zgłoszona", tone: "success" });
          void load(month, false);
        }}
      />
    </div>
  );
}
