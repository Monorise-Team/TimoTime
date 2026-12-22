"use client";

import {
  ApiError,
  TIME_ENTRY_KINDS,
  TIME_ENTRY_KIND_LABELS,
  type TimeEntry,
  type TimeEntryKind,
  type TimoTimeClient,
} from "@timotime/client";
import { Banner, Button, Dialog, Select, TextArea, TextField } from "@monorise-team/ui";
import { useId, useState, type FormEvent } from "react";
import { formatZonedDate, formatZonedTime, resolveZonedRange } from "@/lib/zoned-time";
import { formatCorrectionSlot, mapApiFieldErrors } from "./month-helpers";

export type CorrectionDialogMode =
  | { readonly action: "ADD"; readonly defaultDate: string }
  | { readonly action: "CHANGE"; readonly entry: TimeEntry }
  | { readonly action: "REMOVE"; readonly entry: TimeEntry };

export interface CorrectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: CorrectionDialogMode | null;
  timeZone: string;
  minDate?: string;
  maxDate?: string;
  client: TimoTimeClient;
  onUnauthorized: () => void;
  onSubmitted: () => void;
}

const DIALOG_TITLES: Record<CorrectionDialogMode["action"], string> = {
  ADD: "Dodaj brakujący wpis",
  CHANGE: "Popraw wpis",
  REMOVE: "Zgłoś usunięcie wpisu",
};

const SUBMIT_LABELS: Record<CorrectionDialogMode["action"], string> = {
  ADD: "Zgłoś dodanie",
  CHANGE: "Zgłoś zmianę",
  REMOVE: "Zgłoś usunięcie",
};

function modeKey(mode: CorrectionDialogMode): string {
  if (mode.action === "ADD") return `ADD:${mode.defaultDate}`;
  return `${mode.action}:${mode.entry.id}:${mode.entry.updatedAt}`;
}

/** Okno zgłaszania poprawki wpisu (dodanie, zmiana albo usunięcie) w strefie firmy. */
export function CorrectionDialog(props: CorrectionDialogProps) {
  const { open, onOpenChange, mode } = props;
  if (!mode) return null;

  return (
    <CorrectionDialogBody
      key={open ? `open:${modeKey(mode)}` : `closed:${modeKey(mode)}`}
      {...props}
      mode={mode}
      onOpenChange={onOpenChange}
    />
  );
}

function CorrectionDialogBody({
  open,
  onOpenChange,
  mode,
  timeZone,
  minDate,
  maxDate,
  client,
  onUnauthorized,
  onSubmitted,
}: Omit<CorrectionDialogProps, "mode"> & { mode: CorrectionDialogMode }) {
  const formId = useId();
  const [kind, setKind] = useState<TimeEntryKind>(() => (mode.action === "CHANGE" ? mode.entry.kind : "WORK"));
  const [date, setDate] = useState<string>(() =>
    mode.action === "ADD"
      ? mode.defaultDate
      : mode.action === "CHANGE"
        ? formatZonedDate(mode.entry.startedAt, timeZone)
        : "",
  );
  const [startTime, setStartTime] = useState<string>(() =>
    mode.action === "CHANGE" ? formatZonedTime(mode.entry.startedAt, timeZone) : "08:00",
  );
  const [endTime, setEndTime] = useState<string>(() =>
    mode.action === "CHANGE" && mode.entry.endedAt ? formatZonedTime(mode.entry.endedAt, timeZone) : "16:00",
  );
  const [note, setNote] = useState<string>(() => (mode.action === "CHANGE" ? (mode.entry.note ?? "") : ""));
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const endsNextDay = mode.action !== "REMOVE" && Boolean(startTime && endTime && endTime <= startTime);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const nextFieldErrors: Record<string, string> = {};
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      nextFieldErrors.reason = "Napisz, dlaczego zgłaszasz poprawkę";
    } else if (trimmedReason.length > 500) {
      nextFieldErrors.reason = "Powód może mieć co najwyżej 500 znaków";
    }

    if (mode.action !== "REMOVE") {
      if (!date) nextFieldErrors.date = "Wybierz datę";
      if (!startTime) nextFieldErrors.startedAt = "Podaj godzinę rozpoczęcia";
      if (!endTime) nextFieldErrors.endedAt = "Podaj godzinę zakończenia";
      if (note.trim().length > 500) nextFieldErrors.note = "Notatka może mieć co najwyżej 500 znaków";
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setBannerError(null);
      return;
    }

    setSubmitting(true);
    setBannerError(null);
    setFieldErrors({});

    try {
      if (mode.action === "REMOVE") {
        await client.time.createCorrection({
          action: "REMOVE",
          entryId: mode.entry.id,
          reason: trimmedReason,
        });
      } else {
        const range = resolveZonedRange(date, startTime, endTime, timeZone);
        const trimmedNote = note.trim();
        if (mode.action === "ADD") {
          await client.time.createCorrection({
            action: "ADD",
            kind,
            startedAt: range.startedAt,
            endedAt: range.endedAt,
            note: trimmedNote || null,
            reason: trimmedReason,
          });
        } else {
          await client.time.createCorrection({
            action: "CHANGE",
            entryId: mode.entry.id,
            kind,
            startedAt: range.startedAt,
            endedAt: range.endedAt,
            note: trimmedNote || null,
            reason: trimmedReason,
          });
        }
      }
      onOpenChange(false);
      onSubmitted();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      if (error instanceof ApiError && error.status === 422) {
        const mapped = mapApiFieldErrors(error.details);
        setFieldErrors(mapped.fields);
        if (mapped.general.length > 0) {
          setBannerError(mapped.general.join(" "));
        } else if (Object.keys(mapped.fields).length === 0) {
          setBannerError(error.message);
        }
        return;
      }
      setBannerError(error instanceof Error ? error.message : "Nie udało się zgłosić poprawki.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!submitting) onOpenChange(nextOpen);
      }}
      title={DIALOG_TITLES[mode.action]}
      description={
        mode.action === "REMOVE"
          ? "Wpis zniknie dopiero po przyjęciu zgłoszenia przez osobę z uprawnieniem."
          : `Godziny w strefie czasu firmy (${timeZone}).`
      }
      className="max-w-md"
      footer={
        <>
          <Button variant="outline" size="md" onClick={() => onOpenChange(false)} disabled={submitting}>
            Anuluj
          </Button>
          <Button
            type="submit"
            form={formId}
            variant={mode.action === "REMOVE" ? "danger" : "primary"}
            size="md"
            disabled={submitting}
          >
            {submitting ? "Wysyłanie…" : SUBMIT_LABELS[mode.action]}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3.5" noValidate>
        {bannerError ? <Banner tone="danger" message={bannerError} /> : null}

        {mode.action === "REMOVE" && mode.entry.endedAt ? (
          <div className="rounded-control border border-border-secondary bg-bg-tertiary/40 px-3 py-2 text-sm text-text-primary">
            {formatCorrectionSlot(
              {
                kind: mode.entry.kind,
                startedAt: mode.entry.startedAt,
                endedAt: mode.entry.endedAt,
                note: mode.entry.note,
              },
              timeZone,
            )}
          </div>
        ) : null}

        {mode.action !== "REMOVE" ? (
          <>
            <Select
              label="Rodzaj"
              value={kind}
              onChange={(event) => setKind(event.target.value as TimeEntryKind)}
              error={fieldErrors.kind}
              disabled={submitting}
            >
              {TIME_ENTRY_KINDS.map((option) => (
                <option key={option} value={option}>
                  {TIME_ENTRY_KIND_LABELS[option]}
                </option>
              ))}
            </Select>

            <TextField
              type="date"
              label="Data"
              value={date}
              min={minDate}
              max={maxDate}
              onChange={(event) => setDate(event.target.value)}
              error={fieldErrors.date}
              disabled={submitting}
              required
            />

            <div className="grid grid-cols-2 gap-3">
              <TextField
                type="time"
                label="Od"
                value={startTime}
                onChange={(event) => setStartTime(event.target.value)}
                error={fieldErrors.startedAt}
                disabled={submitting}
                required
              />
              <TextField
                type="time"
                label="Do"
                value={endTime}
                onChange={(event) => setEndTime(event.target.value)}
                error={fieldErrors.endedAt}
                hint={endsNextDay ? "Koniec następnego dnia" : undefined}
                disabled={submitting}
                required
              />
            </div>

            <TextField
              label="Notatka (opcjonalnie)"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={500}
              error={fieldErrors.note}
              disabled={submitting}
            />
          </>
        ) : null}

        <TextArea
          label="Powód"
          placeholder="Napisz krótko, co i dlaczego wymaga poprawy"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={500}
          rows={3}
          hint={`${reason.length}/500`}
          error={fieldErrors.reason}
          disabled={submitting}
          required
        />
      </form>
    </Dialog>
  );
}
