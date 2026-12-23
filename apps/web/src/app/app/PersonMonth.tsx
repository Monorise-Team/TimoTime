"use client";

import { ApiError, type TimeCorrection, type Timesheet, type TimoTimeClient } from "@timotime/client";
import {
  Banner,
  Button,
  Card,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  EmptyState,
  Skeleton,
  useToast,
} from "@monorise-team/ui";
import { ArrowLeft, Check, RotateCcw, UserX } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CorrectionCard } from "./CorrectionCard";
import type { PeriodNavInfo } from "./MyMonth";
import { ReasonDialog } from "./ReasonDialog";
import { TimesheetDaysTable, TimesheetStateHeader, TimesheetTotalsBar } from "./TimesheetDaysTable";
import { MONTH_TEAM_HASH } from "./app-views";
import {
  CANNOT_DECIDE_OWN_MONTH_MESSAGE,
  formatApprovalOutcomeReason,
  formatPersonFirstLast,
  formatTimesheetBlockers,
  mapApiFieldErrors,
} from "./month-helpers";

export interface PersonMonthProps {
  client: TimoTimeClient;
  month: string;
  employeeId: string;
  /** Bez tego (tryb wsparcia, ADR-0119) miesiąc jest tylko do odczytu. */
  canApproveTime: boolean;
  isDefaultMonth: boolean;
  refreshSignal: number;
  onPeriodLoaded: (nav: PeriodNavInfo) => void;
  onFallbackPreviousMonth: () => void;
  onUnauthorized: () => void;
}

/** Miesiąc jednej osoby dla kierownika: decyzje o poprawkach, zatwierdzanie i ponowne otwarcie. */
export function PersonMonth({
  client,
  month,
  employeeId,
  canApproveTime,
  isDefaultMonth,
  refreshSignal,
  onPeriodLoaded,
  onFallbackPreviousMonth,
  onUnauthorized,
}: PersonMonthProps) {
  const { toast } = useToast();
  const [data, setData] = useState<Timesheet | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<TimeCorrection | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [rejectBanner, setRejectBanner] = useState<string | null>(null);
  const [rejectSubmitting, setRejectSubmitting] = useState(false);

  const [approveConfirmOpen, setApproveConfirmOpen] = useState(false);
  const [approving, setApproving] = useState(false);

  const [reopenOpen, setReopenOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const [reopenError, setReopenError] = useState<string | null>(null);
  const [reopenBanner, setReopenBanner] = useState<string | null>(null);
  const [reopenSubmitting, setReopenSubmitting] = useState(false);

  const seqRef = useRef(0);

  const load = useCallback(
    async (targetMonth: string, allowFallback: boolean) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setNotFound(false);
      setError(null);
      try {
        const result = await client.team.month(targetMonth, employeeId);
        if (seq !== seqRef.current) return;
        setData(result);
        onPeriodLoaded({ month: result.month, previousMonth: result.previousMonth, nextMonth: result.nextMonth });
      } catch (err) {
        if (seq !== seqRef.current) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        if (err instanceof ApiError && (err.status === 404 || err.code === "NOT_FOUND")) {
          setNotFound(true);
          return;
        }
        if (allowFallback && err instanceof ApiError && err.status === 422) {
          onFallbackPreviousMonth();
          return;
        }
        setError(err instanceof Error ? err.message : "Nie udało się wczytać miesiąca osoby.");
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [client, employeeId, onFallbackPreviousMonth, onPeriodLoaded, onUnauthorized],
  );

  useEffect(() => {
    let cancelled = false;
    const seq = ++seqRef.current;

    client.team.month(month, employeeId).then(
      (result) => {
        if (cancelled || seq !== seqRef.current) return;
        setData(result);
        setNotFound(false);
        setError(null);
        setActionError(null);
        setLoading(false);
        onPeriodLoaded({ month: result.month, previousMonth: result.previousMonth, nextMonth: result.nextMonth });
      },
      (err: unknown) => {
        if (cancelled || seq !== seqRef.current) return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        if (err instanceof ApiError && (err.status === 404 || err.code === "NOT_FOUND")) {
          setNotFound(true);
          setLoading(false);
          return;
        }
        if (isDefaultMonth && err instanceof ApiError && err.status === 422) {
          onFallbackPreviousMonth();
          return;
        }
        setError(err instanceof Error ? err.message : "Nie udało się wczytać miesiąca osoby.");
        setLoading(false);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [
    client,
    employeeId,
    isDefaultMonth,
    month,
    onFallbackPreviousMonth,
    onPeriodLoaded,
    onUnauthorized,
    refreshSignal,
  ]);

  const pendingCorrections = useMemo(
    () => (data ? data.corrections.filter((c) => c.status === "PENDING") : []),
    [data],
  );
  const historyCorrections = useMemo(
    () => (data ? data.corrections.filter((c) => c.status !== "PENDING") : []),
    [data],
  );

  const handleAccept = useCallback(
    async (correction: TimeCorrection) => {
      setDecidingId(correction.id);
      setActionError(null);
      try {
        await client.team.decideCorrection(correction.id, { decision: "ACCEPT" });
        toast({ title: "Poprawka została przyjęta", tone: "success" });
        await load(month, false);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setActionError(err instanceof Error ? err.message : "Nie udało się przyjąć poprawki.");
        if (err instanceof ApiError && err.status === 409) await load(month, false);
      } finally {
        setDecidingId(null);
      }
    },
    [client, load, month, onUnauthorized, toast],
  );

  const handleRejectSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!rejectTarget) return;
      const trimmed = rejectReason.trim();
      if (!trimmed) {
        setRejectError("Napisz, dlaczego odrzucasz poprawkę");
        return;
      }
      if (trimmed.length > 500) {
        setRejectError("Powód może mieć co najwyżej 500 znaków");
        return;
      }
      setRejectSubmitting(true);
      setRejectError(null);
      setRejectBanner(null);
      try {
        await client.team.decideCorrection(rejectTarget.id, { decision: "REJECT", note: trimmed });
        setRejectTarget(null);
        toast({ title: "Poprawka została odrzucona", tone: "success" });
        await load(month, false);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        if (err instanceof ApiError && err.status === 422) {
          const mapped = mapApiFieldErrors(err.details);
          setRejectError(mapped.fields.note ?? null);
          if (mapped.general.length > 0 || !mapped.fields.note)
            setRejectBanner(mapped.general.join(" ") || err.message);
          return;
        }
        if (err instanceof ApiError && err.status === 409) {
          setRejectTarget(null);
          setActionError(err.message);
          await load(month, false);
          return;
        }
        setRejectBanner(err instanceof Error ? err.message : "Nie udało się odrzucić poprawki.");
      } finally {
        setRejectSubmitting(false);
      }
    },
    [client, load, month, onUnauthorized, rejectReason, rejectTarget, toast],
  );

  const handleApprove = useCallback(async () => {
    if (!data) return;
    setApproving(true);
    setActionError(null);
    try {
      const response = await client.team.approve(data.month, { employeeIds: [employeeId] });
      const result = response.results[0];
      if (result?.outcome === "APPROVED") {
        toast({ title: "Miesiąc został zatwierdzony", tone: "success" });
      } else if (result) {
        setActionError(formatApprovalOutcomeReason(result.outcome, result.blockers));
      }
      await load(data.month, false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setActionError(err instanceof Error ? err.message : "Nie udało się zatwierdzić miesiąca.");
      await load(data.month, false);
    } finally {
      setApproving(false);
    }
  }, [client, data, employeeId, load, onUnauthorized, toast]);

  const handleReopenSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!data) return;
      const trimmed = reopenReason.trim();
      if (!trimmed) {
        setReopenError("Napisz, dlaczego otwierasz miesiąc ponownie");
        return;
      }
      if (trimmed.length > 500) {
        setReopenError("Powód może mieć co najwyżej 500 znaków");
        return;
      }
      setReopenSubmitting(true);
      setReopenError(null);
      setReopenBanner(null);
      try {
        await client.team.reopen(data.month, employeeId, { reason: trimmed });
        setReopenOpen(false);
        toast({ title: "Miesiąc został otwarty ponownie", tone: "success" });
        await load(data.month, false);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        if (err instanceof ApiError && err.status === 422) {
          const mapped = mapApiFieldErrors(err.details);
          setReopenError(mapped.fields.reason ?? null);
          if (mapped.general.length > 0 || !mapped.fields.reason)
            setReopenBanner(mapped.general.join(" ") || err.message);
          return;
        }
        if (err instanceof ApiError && err.status === 409) {
          setReopenOpen(false);
          setActionError(err.message);
          await load(data.month, false);
          return;
        }
        setReopenBanner(err instanceof Error ? err.message : "Nie udało się otworzyć miesiąca.");
      } finally {
        setReopenSubmitting(false);
      }
    },
    [client, data, employeeId, load, onUnauthorized, reopenReason, toast],
  );

  const backLink = (
    <Button asChild variant="ghost" size="sm">
      <a href={MONTH_TEAM_HASH}>
        <ArrowLeft aria-hidden />
        Wróć do zespołu
      </a>
    </Button>
  );

  if (loading && !data) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie miesiąca osoby">
        <div>{backLink}</div>
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="flex flex-col gap-4">
        <div>{backLink}</div>
        <EmptyState
          icon={<UserX aria-hidden />}
          title="Nie znaleziono osoby"
          description={
            canApproveTime
              ? "Tej osoby nie ma w Twoim zakresie zatwierdzania czasu pracy."
              : "Tej osoby nie ma w TimoTime tej firmy."
          }
          action={backLink}
        />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col gap-4">
        <div>{backLink}</div>
        <Banner
          tone="danger"
          title="Nie udało się wczytać miesiąca osoby"
          message={error}
          action={{ label: "Spróbuj ponownie", onClick: () => void load(month, false) }}
        />
      </div>
    );
  }

  if (!data) return null;

  const isApproved = data.state === "APPROVED";
  const blockerLabels = formatTimesheetBlockers(data.blockers, pendingCorrections.length);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div>{backLink}</div>
          <h2 className="text-lg font-semibold text-text-primary">{formatPersonFirstLast(data.employee)}</h2>
          <TimesheetStateHeader
            state={data.state}
            reopenedAt={data.reopenedAt}
            reopenReason={data.reopenReason}
            timeZone={data.timeZone}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {!canApproveTime ? null : !data.canDecide ? (
            <p className="text-sm text-text-secondary">{CANNOT_DECIDE_OWN_MONTH_MESSAGE}</p>
          ) : isApproved ? (
            <Button
              variant="outline"
              size="sm"
              icon={<RotateCcw aria-hidden />}
              onClick={() => {
                setReopenReason("");
                setReopenError(null);
                setReopenBanner(null);
                setReopenOpen(true);
              }}
            >
              Otwórz ponownie
            </Button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                icon={<Check aria-hidden />}
                disabled={data.blockers.length > 0 || approving}
                onClick={() => setApproveConfirmOpen(true)}
              >
                {approving ? "Zatwierdzanie…" : "Zatwierdź miesiąc"}
              </Button>
              {blockerLabels.length > 0 ? (
                <span className="text-xs text-text-secondary">{blockerLabels.join(", ")}</span>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}
      {!data.hasWorkSchedule ? <Banner tone="warning" message="Ta osoba nie ma ustawionego wymiaru pracy." /> : null}

      {pendingCorrections.length > 0 ? (
        <Card surface="middle" className="flex flex-col">
          <CardHeader>
            <CardTitle>Czekające poprawki ({pendingCorrections.length})</CardTitle>
          </CardHeader>
          <div className="p-4 pt-2">
            <ul className="flex flex-col gap-3">
              {pendingCorrections.map((correction) => (
                <CorrectionCard
                  key={correction.id}
                  correction={correction}
                  timeZone={data.timeZone}
                  actions={
                    data.canDecide && !isApproved ? (
                      <>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={decidingId === correction.id}
                          onClick={() => void handleAccept(correction)}
                        >
                          {decidingId === correction.id ? "Zapisywanie…" : "Przyjmij"}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={decidingId === correction.id}
                          onClick={() => {
                            setRejectTarget(correction);
                            setRejectReason("");
                            setRejectError(null);
                            setRejectBanner(null);
                          }}
                        >
                          Odrzuć
                        </Button>
                      </>
                    ) : undefined
                  }
                />
              ))}
            </ul>
          </div>
        </Card>
      ) : null}

      <TimesheetTotalsBar totals={data.totals} />

      <Card surface="middle" className="flex flex-col">
        <CardHeader>
          <CardTitle>Dni miesiąca</CardTitle>
        </CardHeader>
        <div className="p-4 pt-2">
          <TimesheetDaysTable timesheet={data} canRequestCorrections={false} />
        </div>
      </Card>

      {historyCorrections.length > 0 ? (
        <Card surface="middle" className="flex flex-col">
          <CardHeader>
            <CardTitle>Rozpatrzone poprawki</CardTitle>
          </CardHeader>
          <div className="p-4 pt-2">
            <ul className="flex flex-col gap-2">
              {historyCorrections.map((correction) => (
                <CorrectionCard key={correction.id} correction={correction} timeZone={data.timeZone} />
              ))}
            </ul>
          </div>
        </Card>
      ) : null}

      <ConfirmDialog
        open={approveConfirmOpen}
        onOpenChange={setApproveConfirmOpen}
        title="Zatwierdzić ten miesiąc?"
        description="Zatwierdzenie zamyka wpisy czasu pracy w tym miesiącu. Późniejsza zmiana wymaga ponownego otwarcia."
        confirmLabel="Zatwierdź miesiąc"
        cancelLabel="Anuluj"
        onConfirm={() => void handleApprove()}
      />

      <ReasonDialog
        open={rejectTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setRejectTarget(null);
        }}
        title="Odrzuć poprawkę"
        description="Powód odrzucenia zobaczy osoba, która zgłosiła poprawkę."
        label="Powód odrzucenia"
        placeholder="Napisz, dlaczego odrzucasz poprawkę"
        confirmLabel="Odrzuć poprawkę"
        confirmVariant="danger"
        value={rejectReason}
        onChange={setRejectReason}
        error={rejectError}
        banner={rejectBanner}
        submitting={rejectSubmitting}
        submittingLabel="Odrzucanie…"
        onSubmit={(event) => void handleRejectSubmit(event)}
      />

      <ReasonDialog
        open={reopenOpen}
        onOpenChange={setReopenOpen}
        title="Otwórz miesiąc ponownie"
        description="Powód trafi do dziennika firmy."
        label="Powód ponownego otwarcia"
        placeholder="Napisz, dlaczego otwierasz miesiąc ponownie"
        confirmLabel="Otwórz ponownie"
        value={reopenReason}
        onChange={setReopenReason}
        error={reopenError}
        banner={reopenBanner}
        submitting={reopenSubmitting}
        submittingLabel="Otwieranie…"
        onSubmit={(event) => void handleReopenSubmit(event)}
      />
    </div>
  );
}
