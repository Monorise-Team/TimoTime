import {
  AppText,
  Button,
  Card,
  Loading,
  MobileThemeProvider,
  Notice,
  Screen,
  SignInCard,
  useMobileTheme,
} from "@monorise-team/mobile/ui";
import { createCoreClient, type Me as CoreMe } from "@monorise-team/sdk";
import { productNames, productThemes } from "@monorise-team/tokens";
import { ApiError, createClient, TIME_ENTRY_KIND_LABELS, type TimeEntry, type TimeEntryKind } from "@timotime/client";
import { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { API_URL, CORE_API, session } from "./session";

const client = createClient({ baseUrl: API_URL, getToken: () => session.accessToken() });
const coreClient = createCoreClient({ baseUrl: CORE_API, getAccessToken: () => session.accessToken(CORE_API) });

/** Aktualny czas do licznika. Wołane w obsłudze zdarzeń i w efektach, nigdy w renderze. */
function readClock(): number {
  return Date.now();
}

const STATUS_ACTIONS: { kind: TimeEntryKind; label: string }[] = [
  { kind: "WORK", label: "Rozpocznij pracę" },
  { kind: "BREAK", label: "Przerwa" },
  { kind: "REMOTE", label: "Praca zdalna" },
  { kind: "BUSINESS_TRIP", label: "Wyjście służbowe" },
];

const formatDuration = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours} godz. ${minutes} min`;
  if (minutes > 0) return `${minutes} min`;
  return `${seconds} sek.`;
};

const formatClock = (iso: string): string => {
  const date = new Date(iso);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
};

const localDayBounds = (nowMs: number) => {
  const now = new Date(nowMs);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const nextStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  return {
    startMs: start.getTime(),
    nextStartMs: nextStart.getTime(),
    from: start.toISOString(),
    to: end.toISOString(),
  };
};

/** Część czasu trwania wpisu przypadająca na podany lokalny dzień (podział o północy). */
const durationWithinDayMs = (entry: TimeEntry, nowMs: number, dayStartMs: number, nextDayStartMs: number): number => {
  const start = Math.max(new Date(entry.startedAt).getTime(), dayStartMs);
  const end = Math.min(entry.endedAt ? new Date(entry.endedAt).getTime() : nowMs, nextDayStartMs);
  return Math.max(0, end - start);
};

const formatError = (error: unknown) =>
  error instanceof ApiError ? error.message : "Brak połączenia z serwerem TimoTime. Sprawdź adres i sieć.";

const isAccessDeniedError = (error: unknown): error is ApiError =>
  error instanceof ApiError &&
  (error.code === "PRODUCT_ACCESS_REQUIRED" || error.code === "PERMISSION_DENIED" || error.status === 403);

const profileHeader = (me: CoreMe): string => {
  const fullName = `${me.employee.firstName} ${me.employee.lastName}`.trim() || me.account.email;
  return `${fullName} · ${me.organization.name}`;
};

/**
 * TimoTime na telefonie: logowanie kontem Monorise (PKCE), profil bezpośrednio z Core API (`@monorise-team/sdk`),
 * bieżący status, przyciski start/przerwa/stop i lista dzisiejszych wpisów.
 */
export function App() {
  const [signedIn, setSignedIn] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    void session.isSignedIn().then(setSignedIn);
    return session.subscribe(setSignedIn);
  }, []);

  return (
    <MobileThemeProvider theme={productThemes.timotime}>
      <Screen>
        {signedIn === undefined ? (
          <Loading />
        ) : signedIn ? (
          <Tracker onSignOut={() => void session.signOut()} />
        ) : (
          <SignInCard product={productNames.timotime} onSignIn={() => session.signIn()} />
        )}
      </Screen>
    </MobileThemeProvider>
  );
}

function Tracker({ onSignOut }: { onSignOut: () => void }) {
  const { colors, radius, gap } = useMobileTheme();
  const [me, setMe] = useState<CoreMe | null>(null);
  const [current, setCurrent] = useState<TimeEntry | null>(null);
  const [entries, setEntries] = useState<TimeEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accessDeniedMessage, setAccessDeniedMessage] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const fetchTrackerData = useCallback(async () => {
    const { from, to } = localDayBounds(readClock());
    const [active, list] = await Promise.all([client.time.current(), client.time.entries({ from, to })]);
    return { active, entries: list.entries };
  }, []);

  const load = useCallback(async () => {
    setError(null);
    setAccessDeniedMessage(null);
    try {
      const data = await fetchTrackerData();
      setCurrent(data.active);
      setEntries(data.entries);
      setNowMs(readClock());
    } catch (e) {
      if (isAccessDeniedError(e)) {
        setAccessDeniedMessage(e.message);
      } else {
        setError(formatError(e));
      }
    } finally {
      setLoading(false);
    }
  }, [fetchTrackerData]);

  useEffect(() => {
    let cancelled = false;
    void coreClient
      .getMe()
      .then((profile) => {
        if (!cancelled) setMe(profile);
      })
      .catch(() => null);

    fetchTrackerData().then(
      (data) => {
        if (cancelled) return;
        setCurrent(data.active);
        setEntries(data.entries);
        setAccessDeniedMessage(null);
        setNowMs(readClock());
        setLoading(false);
      },
      (e: unknown) => {
        if (cancelled) return;
        if (isAccessDeniedError(e)) {
          setAccessDeniedMessage(e.message);
        } else {
          setError(formatError(e));
        }
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [fetchTrackerData]);

  useEffect(() => {
    if (!current) return;
    const id = setInterval(() => setNowMs(readClock()), 1000);
    return () => clearInterval(id);
  }, [current]);

  async function startKind(kind: TimeEntryKind) {
    setBusy(true);
    setError(null);
    try {
      await client.time.start({ kind });
      setNowMs(readClock());
      await load();
    } catch (e) {
      if (isAccessDeniedError(e)) {
        setAccessDeniedMessage(e.message);
      } else {
        setError(formatError(e));
      }
    } finally {
      setBusy(false);
    }
  }

  async function stopEntry() {
    setBusy(true);
    setError(null);
    try {
      await client.time.stop();
      setNowMs(readClock());
      await load();
    } catch (e) {
      if (isAccessDeniedError(e)) {
        setAccessDeniedMessage(e.message);
      } else {
        setError(formatError(e));
      }
    } finally {
      setBusy(false);
    }
  }

  const { startMs: dayStartMs, nextStartMs: nextDayStartMs } = localDayBounds(nowMs);
  const todayWorkMs = entries.reduce((sum, entry) => {
    if (entry.kind === "BREAK") return sum;
    return sum + durationWithinDayMs(entry, nowMs, dayStartMs, nextDayStartMs);
  }, 0);

  return (
    <View style={styles.fill}>
      <View style={styles.header}>
        <View style={styles.person}>
          <AppText variant="muted" style={styles.brand}>
            TIMOTIME
          </AppText>
          {me ? <AppText variant="muted">{profileHeader(me)}</AppText> : null}
        </View>
        <Pressable onPress={onSignOut} accessibilityRole="button" hitSlop={12}>
          <AppText variant="muted">Wyloguj</AppText>
        </Pressable>
      </View>

      {loading ? (
        <Loading />
      ) : accessDeniedMessage ? (
        <Notice
          title="Brak dostępu do TimoTime"
          text={accessDeniedMessage}
          action={{
            label: "Spróbuj ponownie",
            onPress: () => {
              setLoading(true);
              void load();
            },
          }}
        />
      ) : (
        <FlatList
          data={entries}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: gap, gap: 8 }}
          ListHeaderComponent={
            <View style={styles.section}>
              <Card>
                <AppText variant="muted">Bieżący status</AppText>
                <AppText variant="title">{current ? TIME_ENTRY_KIND_LABELS[current.kind] : "Poza pracą"}</AppText>
                {current ? (
                  <AppText variant="muted">
                    Od {formatClock(current.startedAt)} ({formatDuration(nowMs - new Date(current.startedAt).getTime())}
                    )
                  </AppText>
                ) : null}
                <View style={styles.actions}>
                  {STATUS_ACTIONS.map((action) => (
                    <Button
                      key={action.kind}
                      label={action.label}
                      variant={current?.kind === action.kind ? "primary" : "secondary"}
                      disabled={busy}
                      onPress={() => void startKind(action.kind)}
                    />
                  ))}
                  <Button
                    label="Zakończ"
                    variant="danger"
                    disabled={busy || !current}
                    onPress={() => void stopEntry()}
                  />
                </View>
                {error ? <AppText variant="error">{error}</AppText> : null}
              </Card>

              <View style={styles.summaryRow}>
                <AppText variant="heading">Dzisiaj</AppText>
                <AppText variant="muted">Suma pracy: {formatDuration(todayWorkMs)}</AppText>
              </View>
            </View>
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <AppText variant="muted">Brak wpisów z dzisiaj.</AppText>
            </View>
          }
          renderItem={({ item }) => {
            const startedBeforeToday = new Date(item.startedAt).getTime() < dayStartMs;
            const duration = durationWithinDayMs(item, nowMs, dayStartMs, nextDayStartMs);
            return (
              <View style={[styles.row, { backgroundColor: colors.card, borderRadius: radius.row }]}>
                <View>
                  <AppText>{TIME_ENTRY_KIND_LABELS[item.kind]}</AppText>
                  <AppText variant="muted">
                    {startedBeforeToday ? "00:00" : formatClock(item.startedAt)} do{" "}
                    {item.endedAt ? formatClock(item.endedAt) : "teraz"}
                  </AppText>
                </View>
                <AppText>{formatDuration(duration)}</AppText>
              </View>
            );
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  person: { flexShrink: 1 },
  brand: { fontSize: 12, fontWeight: "600", letterSpacing: 1.5 },
  section: { gap: 12, marginBottom: 8 },
  summaryRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 4 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 6 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  empty: { paddingVertical: 24, alignItems: "center" },
});
