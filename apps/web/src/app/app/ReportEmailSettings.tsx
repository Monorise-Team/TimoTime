"use client";

import { ApiError, type ReportEmailSettings as ReportEmailSettingsData, type TimoTimeClient } from "@timotime/client";
import { Banner, Button, Card, Select, Skeleton, Tabs, TabsList, TabsTrigger, useToast } from "@monorise-team/ui";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { MONTH_DAY_OPTIONS, WEEKDAY_OPTIONS } from "./reconciliation-helpers";

export interface ReportEmailSettingsProps {
  client: TimoTimeClient;
  onUnauthorized: () => void;
  /** Zwiększany przez paletę poleceń („Odśwież”), aby przeładować ustawienia e-maila. */
  refreshSignal: number;
}

type EmailMode = "OFF" | "WEEKLY" | "MONTHLY";

function applyEmailSettingsToState(
  settings: ReportEmailSettingsData | null,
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

/** Formularz ustawień cyklicznego e-maila z linkiem do raportu „Obecność a czas na zadaniach”. */
export function ReportEmailSettings({ client, onUnauthorized, refreshSignal }: ReportEmailSettingsProps) {
  const { toast } = useToast();

  const [emailMode, setEmailMode] = useState<EmailMode>("OFF");
  const [weekday, setWeekday] = useState(1);
  const [monthDay, setMonthDay] = useState(1);
  const [emailLoading, setEmailLoading] = useState(true);
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  const lastRefreshSignal = useRef(refreshSignal);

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
  }, [client, onUnauthorized]);

  useEffect(() => {
    if (refreshSignal === lastRefreshSignal.current) return;
    lastRefreshSignal.current = refreshSignal;
    void loadEmailSettings();
  }, [loadEmailSettings, refreshSignal]);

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

  return (
    <Card surface="middle" className="flex flex-col">
      <div className="flex flex-col gap-4 p-4">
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
              <TabsList aria-label="Częstotliwość e-maila z raportem" className="flex-wrap">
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
  );
}
