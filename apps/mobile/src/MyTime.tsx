import {
  AppText,
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  IconButton,
  LoadingCard,
  NoticeCard,
  ProductTitle,
  useMobileTheme,
  type IconComponent,
  type Tone,
} from "@monorise-team/mobile/ui";
import { createCoreClient, type Me as CoreMe } from "@monorise-team/sdk";
import { ApiError, createClient, TIME_ENTRY_KIND_LABELS, type TimeEntry, type TimeEntryKind } from "@timotime/client";
import Briefcase from "lucide-react-native/icons/briefcase";
import Clock from "lucide-react-native/icons/clock";
import Coffee from "lucide-react-native/icons/coffee";
import House from "lucide-react-native/icons/house";
import LogOut from "lucide-react-native/icons/log-out";
import Play from "lucide-react-native/icons/play";
import Square from "lucide-react-native/icons/square";
import { useCallback, useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { API_URL, CORE_API, session } from "./session";
import { durationWithinDay, formatDuration, formatLiveClock, formatTime, localDay, readClock } from "./time";

const client = createClient({ baseUrl: API_URL, getToken: () => session.accessToken() });
const coreClient = createCoreClient({ baseUrl: CORE_API, getAccessToken: () => session.accessToken(CORE_API) });

const STATUS_ACTIONS: { kind: TimeEntryKind; label: string; icon: IconComponent }[] = [
  { kind: "WORK", label: "Rozpocznij pracę", icon: Play },
  { kind: "BREAK", label: "Przerwa", icon: Coffee },
  { kind: "REMOTE", label: "Praca zdalna", icon: House },
  { kind: "BUSINESS_TRIP", label: "Wyjście służbowe", icon: Briefcase },
];

/** Kolory etykiet statusu, te same co w przeglądarce. */
const KIND_TONES: Record<TimeEntryKind, Tone> = {
  WORK: "success",
  BREAK: "warning",
  REMOTE: "accent",
  BUSINESS_TRIP: "neutral",
};

interface Problem {
  denied: boolean;
  message: string;
}

interface Day {
  current: TimeEntry | null;
  entries: TimeEntry[];
}

function toProblem(error: unknown): Problem {
  if (!(error instanceof ApiError)) {
    return { denied: false, message: "Brak połączenia z serwerem TimoTime. Sprawdź internet i spróbuj ponownie." };
  }
  const denied = error.status === 403 || error.code === "PRODUCT_ACCESS_REQUIRED" || error.code === "PERMISSION_DENIED";
  return { denied, message: error.message };
}

/** Wykonuje zmianę statusu (jeśli jest) i wczytuje dzień od nowa. */
async function readDay(change?: () => Promise<unknown>): Promise<{ day: Day } | { problem: Problem }> {
  try {
    await change?.();
    const { startMs, endMs } = localDay(readClock());
    const range = { from: new Date(startMs).toISOString(), to: new Date(endMs - 1).toISOString() };
    const [current, { entries }] = await Promise.all([client.time.current(), client.time.entries(range)]);
    return { day: { current, entries } };
  } catch (error) {
    return { problem: toProblem(error) };
  }
}

const personLine = (me: CoreMe): string => {
  const name = `${me.employee.firstName} ${me.employee.lastName}`.trim() || me.account.email;
  return `${name} · ${me.organization.name}`;
};

/** „Mój czas”: bieżący status z licznikiem, zmiana statusu i dzisiejsze wpisy. */
export function MyTime({ onSignOut }: { onSignOut: () => void }) {
  const { colors, gap } = useMobileTheme();
  const [me, setMe] = useState<CoreMe | null>(null);
  const [day, setDay] = useState<Day | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState(readClock);

  const show = useCallback((result: Awaited<ReturnType<typeof readDay>>) => {
    if ("day" in result) setDay(result.day);
    setProblem("problem" in result ? result.problem : null);
    setNowMs(readClock());
  }, []);

  useEffect(() => {
    void readDay().then(show);
    void coreClient
      .getMe()
      .then(setMe)
      .catch(() => null);
  }, [show]);

  const current = day?.current ?? null;
  const running = current !== null;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNowMs(readClock()), 1000);
    return () => clearInterval(id);
  }, [running]);

  async function change(action?: () => Promise<unknown>) {
    setBusy(true);
    show(await readDay(action));
    setBusy(false);
  }

  async function refresh() {
    setRefreshing(true);
    show(await readDay());
    setRefreshing(false);
  }

  if (problem && (problem.denied || !day)) {
    return (
      <NoticeCard
        product="timotime"
        heading={problem.denied ? "Brak dostępu do TimoTime" : "Nie udało się wczytać czasu pracy"}
        person={me ? personLine(me) : undefined}
        tone="warning"
        message={problem.message}
        actions={[
          { label: "Spróbuj ponownie", busy, onPress: () => void change() },
          { label: "Wyloguj", onPress: onSignOut },
        ]}
      />
    );
  }
  if (!day) return <LoadingCard product="timotime" />;

  const today = localDay(nowMs);
  const workMs = day.entries
    .filter((entry) => entry.kind !== "BREAK")
    .reduce((sum, entry) => sum + durationWithinDay(entry, nowMs, today), 0);

  return (
    <ScrollView
      contentContainerStyle={{ padding: gap, gap }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void refresh()}
          tintColor={colors.text}
          colors={[colors.accent]}
        />
      }
    >
      <Card style={styles.header}>
        <View style={styles.grow}>
          <ProductTitle product="timotime" />
          {me ? <AppText variant="muted">{personLine(me)}</AppText> : null}
        </View>
        <IconButton icon={LogOut} label="Wyloguj" onPress={onSignOut} />
      </Card>

      <Card style={styles.status}>
        <View style={styles.statusLine}>
          <View style={styles.statusName}>
            <AppText variant="caption">Bieżący status</AppText>
            <View style={styles.inline}>
              <Badge
                tone={current ? KIND_TONES[current.kind] : "neutral"}
                label={current ? TIME_ENTRY_KIND_LABELS[current.kind] : "Poza pracą"}
              />
              {current ? <AppText variant="muted">od {formatTime(current.startedAt)}</AppText> : null}
            </View>
          </View>
          <AppText variant="title" accessibilityRole="timer" style={styles.clock}>
            {formatLiveClock(current ? nowMs - new Date(current.startedAt).getTime() : 0)}
          </AppText>
        </View>
        {problem ? <Banner tone="danger" message={problem.message} /> : null}
        <View style={styles.actions}>
          {STATUS_ACTIONS.map(({ kind, label, icon }) => (
            <Button
              key={kind}
              label={label}
              icon={icon}
              variant={current?.kind === kind ? "primary" : "outline"}
              disabled={busy}
              onPress={() => void change(() => client.time.start({ kind }))}
              style={styles.action}
            />
          ))}
          <Button
            label="Zakończ"
            icon={Square}
            variant="danger"
            disabled={busy || !current}
            onPress={() => void change(() => client.time.stop())}
            style={styles.action}
          />
        </View>
      </Card>

      <Card>
        <View style={styles.entriesTitle}>
          <AppText variant="heading">Dzisiaj</AppText>
          <AppText variant="muted" style={styles.numbers}>
            Suma pracy: {formatDuration(workMs)}
          </AppText>
        </View>
        {day.entries.length === 0 ? (
          <EmptyState
            icon={Clock}
            title="Brak wpisów z dzisiaj"
            description="Naciśnij „Rozpocznij pracę” albo inny status powyżej, aby dodać pierwszy wpis."
          />
        ) : (
          day.entries.map((entry) => <EntryRow key={entry.id} entry={entry} nowMs={nowMs} />)
        )}
      </Card>
    </ScrollView>
  );
}

function EntryRow({ entry, nowMs }: { entry: TimeEntry; nowMs: number }) {
  const { colors, radius } = useMobileTheme();
  const today = localDay(nowMs);
  const start = new Date(entry.startedAt).getTime() < today.startMs ? "00:00" : formatTime(entry.startedAt);
  return (
    <View style={[styles.entry, { backgroundColor: colors.control, borderRadius: radius.row }]}>
      <Badge tone={KIND_TONES[entry.kind]} label={TIME_ENTRY_KIND_LABELS[entry.kind]} />
      <AppText variant="secondary" style={[styles.grow, styles.numbers]}>
        {start} do {entry.endedAt ? formatTime(entry.endedAt) : "teraz"}
      </AppText>
      <AppText style={styles.numbers}>{formatDuration(durationWithinDay(entry, nowMs, today))}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flexGrow: 1, flexShrink: 1, gap: 2 },
  header: { flexDirection: "row", alignItems: "center", paddingVertical: 8, paddingRight: 8 },
  status: { gap: 16 },
  statusLine: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 12,
    rowGap: 8,
  },
  statusName: { gap: 4 },
  inline: { flexDirection: "row", alignItems: "center", gap: 10 },
  clock: { fontVariant: ["tabular-nums"] },
  numbers: { fontVariant: ["tabular-nums"] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  action: { flexGrow: 1, paddingHorizontal: 12 },
  entriesTitle: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: 12,
  },
  entry: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
});
