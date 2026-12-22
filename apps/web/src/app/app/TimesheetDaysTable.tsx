"use client";

import { TIME_ENTRY_KIND_LABELS, type TimeEntry, type Timesheet } from "@timotime/client";
import { Badge, Button, cn } from "@monorise-team/ui";
import { CalendarOff, ChevronDown, Sun } from "lucide-react";
import { Fragment, useCallback, useId, useState } from "react";
import { formatDuration } from "@/lib/time-format";
import { entriesForZonedDay, formatZonedDateTime, formatZonedShortDate, formatZonedTime } from "@/lib/zoned-time";
import { KIND_TONES, readClock } from "./app-views";
import {
  TIMESHEET_STATE_LABELS,
  TIMESHEET_STATE_TONES,
  formatAbsentDays,
  formatDayRowLabel,
  formatMonthHeading,
} from "./month-helpers";
import { formatMinutes } from "./reconciliation-helpers";

/** Stan miesiąca jako etykieta oraz (przy ponownym otwarciu) powód i data w strefie firmy. */
export function TimesheetStateHeader({
  state,
  reopenedAt,
  reopenReason,
  timeZone,
}: Pick<Timesheet, "state" | "reopenedAt" | "reopenReason" | "timeZone">) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone={TIMESHEET_STATE_TONES[state]} className="px-2.5">
        {TIMESHEET_STATE_LABELS[state]}
      </Badge>
      {state === "REOPENED" && (reopenReason || reopenedAt) ? (
        <span className="text-xs text-text-secondary">
          {reopenReason ? `Powód: ${reopenReason}` : "Otwarty ponownie"}
          {reopenedAt ? ` (${formatZonedDateTime(reopenedAt, timeZone)})` : ""}
        </span>
      ) : null}
    </div>
  );
}

/** Sześć sum miesiąca: czas pracy, norma, nadgodziny, noc, praca w dni wolne i dni nieobecności. */
export function TimesheetTotalsBar({ totals }: Pick<Timesheet, "totals">) {
  const items = [
    { label: "Czas pracy", value: formatMinutes(totals.workMinutes), muted: false },
    { label: "Norma", value: formatMinutes(totals.normMinutes), muted: false },
    { label: "Nadgodziny", value: formatMinutes(totals.overtimeMinutes), muted: totals.overtimeMinutes === 0 },
    { label: "Godziny nocne", value: formatMinutes(totals.nightMinutes), muted: totals.nightMinutes === 0 },
    {
      label: "Praca w dni wolne",
      value: formatMinutes(totals.dayOffWorkMinutes),
      muted: totals.dayOffWorkMinutes === 0,
    },
    { label: "Dni nieobecności", value: formatAbsentDays(totals.absentDays), muted: totals.absentDays === 0 },
  ];

  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
      {items.map((item) => (
        <div
          key={item.label}
          className={cn(
            "flex flex-col gap-0.5 rounded-control border border-border-secondary bg-bg-tertiary/40 px-3 py-2",
            item.muted && "text-text-tertiary",
          )}
        >
          <dt className="text-xs text-text-tertiary">{item.label}</dt>
          <dd
            className={cn(
              "text-sm font-semibold tabular-nums",
              item.muted ? "text-text-tertiary" : "text-text-primary",
            )}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export interface TimesheetDaysTableProps {
  timesheet: Timesheet;
  canRequestCorrections: boolean;
  pendingEntryIds?: ReadonlySet<string>;
  onEditEntry?: (entry: TimeEntry) => void;
  onRemoveEntry?: (entry: TimeEntry) => void;
}

/** Tabela dni miesiąca w strefie firmy z rozwijanymi wpisami i akcjami poprawek. */
export function TimesheetDaysTable({
  timesheet,
  canRequestCorrections,
  pendingEntryIds,
  onEditEntry,
  onRemoveEntry,
}: TimesheetDaysTableProps) {
  const captionId = useId();
  const [expandedDates, setExpandedDates] = useState<ReadonlySet<string>>(() => new Set());
  const [nowMs, setNowMs] = useState(0);

  const toggleDay = useCallback((dateKey: string) => {
    setNowMs(readClock());
    setExpandedDates((prev) => {
      const next = new Set(prev);
      if (next.has(dateKey)) next.delete(dateKey);
      else next.add(dateKey);
      return next;
    });
  }, []);

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm" aria-labelledby={captionId}>
        <caption id={captionId} className="sr-only">
          Dni miesiąca {formatMonthHeading(timesheet.month)}
        </caption>
        <thead>
          <tr className="border-b border-border-primary text-xs font-medium tracking-wide text-text-tertiary uppercase">
            <th scope="col" className="py-2.5 pr-3 text-left whitespace-nowrap">
              Data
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
            <th scope="col" className="py-2.5 pl-3 text-left whitespace-nowrap">
              Oznaczenia
            </th>
          </tr>
        </thead>
        <tbody>
          {timesheet.days.map((day) => {
            const isExpanded = expandedDates.has(day.date);
            const isDimmed = day.dayOff && day.workMinutes === 0;
            const dayEntries = isExpanded
              ? entriesForZonedDay(timesheet.entries, day.date, timesheet.timeZone, nowMs)
              : [];

            return (
              <Fragment key={day.date}>
                <tr className={cn("border-b border-border-secondary hover:bg-bg-hover/40", isDimmed && "opacity-65")}>
                  <th scope="row" className="py-2.5 pr-3 text-left font-medium text-text-primary whitespace-nowrap">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => toggleDay(day.date)}
                      className="inline-flex items-center gap-2 rounded-control py-0.5 text-left font-medium text-text-primary hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      <ChevronDown
                        aria-hidden
                        className={cn(
                          "size-4 shrink-0 text-text-tertiary transition-transform",
                          !isExpanded && "-rotate-90",
                        )}
                      />
                      <span className="tabular-nums">{formatDayRowLabel(day.date)}</span>
                    </button>
                  </th>
                  <td
                    className={cn(
                      "px-3 py-2.5 text-right whitespace-nowrap tabular-nums",
                      day.workMinutes === 0 ? "text-text-tertiary" : "text-text-primary",
                    )}
                  >
                    {formatMinutes(day.workMinutes)}
                  </td>
                  <td
                    className={cn(
                      "px-3 py-2.5 text-right whitespace-nowrap tabular-nums",
                      day.normMinutes === 0 ? "text-text-tertiary" : "text-text-primary",
                    )}
                  >
                    {formatMinutes(day.normMinutes)}
                  </td>
                  <td
                    className={cn(
                      "px-3 py-2.5 text-right whitespace-nowrap tabular-nums",
                      day.overtimeMinutes === 0 ? "text-text-tertiary" : "font-medium text-text-primary",
                    )}
                  >
                    {formatMinutes(day.overtimeMinutes)}
                  </td>
                  <td
                    className={cn(
                      "px-3 py-2.5 text-right whitespace-nowrap tabular-nums",
                      day.nightMinutes === 0 ? "text-text-tertiary" : "font-medium text-text-primary",
                    )}
                  >
                    {formatMinutes(day.nightMinutes)}
                  </td>
                  <td className="py-2.5 pl-3 text-left">
                    <div className="flex flex-wrap gap-1.5">
                      {day.dayOff ? (
                        <Badge tone="neutral" className="gap-1 px-2 whitespace-nowrap">
                          <Sun className="size-3.5" aria-hidden />
                          <span>Dzień wolny</span>
                        </Badge>
                      ) : null}
                      {day.absent ? (
                        <Badge tone="neutral" className="gap-1 px-2 whitespace-nowrap">
                          <CalendarOff className="size-3.5" aria-hidden />
                          <span>Nieobecność</span>
                        </Badge>
                      ) : null}
                      {!day.dayOff && !day.absent ? <span className="text-xs text-text-tertiary">Brak</span> : null}
                    </div>
                  </td>
                </tr>

                {isExpanded ? (
                  <tr className="border-b border-border-secondary/60 bg-bg-tertiary/40">
                    <td colSpan={6} className="px-4 py-3 pl-9">
                      {dayEntries.length === 0 ? (
                        <p className="text-xs text-text-secondary">Brak wpisów w tym dniu.</p>
                      ) : (
                        <ul className="flex flex-col gap-2">
                          {dayEntries.map((entry) => {
                            const startDate = formatZonedShortDate(entry.startedAt, timesheet.timeZone);
                            const startTime = formatZonedTime(entry.startedAt, timesheet.timeZone);
                            const dayShort = `${day.date.slice(8, 10)}.${day.date.slice(5, 7)}`;
                            const startLabel = startDate === dayShort ? startTime : `${startDate} ${startTime}`;
                            const endLabel = entry.endedAt
                              ? (() => {
                                  const endDate = formatZonedShortDate(entry.endedAt, timesheet.timeZone);
                                  const endTime = formatZonedTime(entry.endedAt, timesheet.timeZone);
                                  return endDate === dayShort ? endTime : `${endDate} ${endTime}`;
                                })()
                              : "trwa";
                            const durationMs = entry.endedAt
                              ? Math.max(0, Date.parse(entry.endedAt) - Date.parse(entry.startedAt))
                              : Math.max(0, nowMs - Date.parse(entry.startedAt));
                            const hasPending = pendingEntryIds?.has(entry.id) ?? false;

                            return (
                              <li
                                key={`${day.date}:${entry.id}`}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border-secondary bg-bg-secondary/60 px-3 py-2"
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <Badge tone={KIND_TONES[entry.kind]} className="px-2">
                                    {TIME_ENTRY_KIND_LABELS[entry.kind]}
                                  </Badge>
                                  <span className="text-sm text-text-primary tabular-nums">
                                    {startLabel} do {endLabel}
                                  </span>
                                  <span className="text-xs text-text-secondary tabular-nums">
                                    {formatDuration(durationMs)}
                                  </span>
                                  {entry.note ? (
                                    <span className="text-xs text-text-secondary">({entry.note})</span>
                                  ) : null}
                                </div>

                                {canRequestCorrections ? (
                                  <div className="flex flex-wrap items-center gap-2">
                                    {entry.endedAt === null ? null : hasPending ? (
                                      <Badge tone="warning" className="px-2">
                                        Poprawka czeka
                                      </Badge>
                                    ) : (
                                      <>
                                        <Button variant="outline" size="sm" onClick={() => onEditEntry?.(entry)}>
                                          Popraw
                                        </Button>
                                        <Button variant="ghost" size="sm" onClick={() => onRemoveEntry?.(entry)}>
                                          Zgłoś usunięcie
                                        </Button>
                                      </>
                                    )}
                                  </div>
                                ) : null}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
