"use client";

import type { Me, TimeEntryKind } from "@timotime/client";
import {
  AppShell,
  AppSwitcher,
  Banner,
  Card,
  CommandPalette,
  ThemedProductIcon,
  ShortcutsHelp,
  SidebarCollapseButton,
  SidebarItem,
  SidebarLink,
  SidebarNav,
  SidebarShell,
  SupportBanner,
  cn,
  useCommandPalette,
  useHotkeys,
  useSidebar,
  type AppSwitcherApps,
  type CommandPaletteGroup,
  type CommandPaletteItem,
  type ShortcutHelpCategory,
} from "@monorise-team/ui";
import {
  ArrowLeftRight,
  Briefcase,
  CalendarDays,
  Clock,
  Coffee,
  FileSpreadsheet,
  Home,
  Keyboard,
  LogOut,
  Mail,
  Palette,
  Play,
  RefreshCw,
  Settings,
  Square,
  Users,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { appSwitchHref } from "./app-links";
import {
  VIEW_HASHES,
  buildSwitchAccountHref,
  getVisibleSettingsSections,
  type AppView,
  type SettingsSection,
} from "./app-views";

function switchAccount() {
  window.location.assign(buildSwitchAccountHref(window.location));
}

export interface TimoTimeShellProps {
  organizationName: string;
  personName: string;
  /** `null` w trybie wsparcia. */
  accountEmail: string | null;
  apps: AppSwitcherApps;
  /** Tryb wsparcia (ADR-0119): pasek z terminem, bez przełączania kont i aplikacji oraz ustawień osoby. */
  support: Me["support"];
  view: AppView;
  canTrackOwn: boolean;
  canViewMonth: boolean;
  canViewTeam: boolean;
  canViewReports: boolean;
  hasActiveEntry: boolean;
  busy: boolean;
  actionError: string | null;
  onDismissActionError: () => void;
  onNavigate: (view: AppView) => void;
  onNavigateSettings: (section: SettingsSection) => void;
  onStart: (kind: TimeEntryKind) => void;
  onStop: () => void;
  onRefresh: () => void;
  onSignOut: () => void;
  children: ReactNode;
}

/**
 * Szkielet zalogowanej aplikacji TimoTime: tapeta pod szklanymi kartami, zwijany pasek boczny,
 * aktywny widok na karcie do czytania, paleta poleceń (⌘K / Ctrl+K) oraz skróty `g …` i `?`.
 */
export function TimoTimeShell({
  organizationName,
  personName,
  accountEmail,
  apps,
  support,
  view,
  canTrackOwn,
  canViewMonth,
  canViewTeam,
  canViewReports,
  hasActiveEntry,
  busy,
  actionError,
  onDismissActionError,
  onNavigate,
  onNavigateSettings,
  onStart,
  onStop,
  onRefresh,
  onSignOut,
  children,
}: TimoTimeShellProps) {
  const palette = useCommandPalette();
  const showMyTime = !support;
  const showReportEmail = canViewReports && !support;
  const [helpOpen, setHelpOpen] = useState(false);

  const hotkeys = useMemo(
    () => [
      ...(showMyTime ? [{ shortcut: "g m", handler: () => onNavigate("my-time") }] : []),
      ...(canViewMonth ? [{ shortcut: "g c", handler: () => onNavigate("month") }] : []),
      ...(canViewTeam ? [{ shortcut: "g z", handler: () => onNavigate("team") }] : []),
      ...(canViewReports ? [{ shortcut: "g r", handler: () => onNavigate("reports") }] : []),
      { shortcut: "g o", handler: () => onNavigate("settings") },
      { shortcut: "g w", handler: () => onNavigateSettings("appearance") },
    ],
    [canViewMonth, canViewReports, canViewTeam, onNavigate, onNavigateSettings, showMyTime],
  );

  useHotkeys(hotkeys, { ignoreWhenModalOpen: true });

  const groups = useMemo<CommandPaletteGroup[]>(() => {
    const goItems: CommandPaletteItem[] = [
      ...(showMyTime
        ? [
            {
              id: "go-my-time",
              label: "Mój czas",
              icon: <Clock size={16} aria-hidden />,
              shortcut: "g m",
              keywords: ["czas", "moj", "status", "wpisy", "zegar"],
              onSelect: () => onNavigate("my-time"),
            },
          ]
        : []),
      ...(canViewMonth
        ? [
            {
              id: "go-month",
              label: "Miesiąc",
              icon: <CalendarDays size={16} aria-hidden />,
              shortcut: "g c",
              keywords: [
                "miesiac",
                "ewidencja",
                "poprawki",
                "zatwierdzanie",
                "norma",
                "nadgodziny",
                "csv",
                "excel",
                "xlsx",
                "pdf",
              ],
              onSelect: () => onNavigate("month"),
            },
          ]
        : []),
      ...(canViewTeam
        ? [
            {
              id: "go-team",
              label: "Zespół",
              icon: <Users size={16} aria-hidden />,
              shortcut: "g z",
              keywords: ["zespol", "pracownicy", "kierownik", "ludzie"],
              onSelect: () => onNavigate("team"),
            },
          ]
        : []),
      ...(canViewReports
        ? [
            {
              id: "go-reports",
              label: "Raport",
              icon: <FileSpreadsheet size={16} aria-hidden />,
              shortcut: "g r",
              keywords: ["raport", "obecnosc", "zadania", "kivotasks", "zestawienie", "csv", "excel", "xlsx", "pdf"],
              onSelect: () => onNavigate("reports"),
            },
          ]
        : []),
      {
        id: "go-settings",
        label: "Ustawienia",
        icon: <Settings size={16} aria-hidden />,
        shortcut: "g o",
        keywords: ["ustawienia", "opcje", "settings"],
        onSelect: () => onNavigate("settings"),
      },
      ...getVisibleSettingsSections({ canViewReports: showReportEmail }).map((section) => ({
        id: `go-settings-${section.id}`,
        label: section.label,
        icon: section.id === "report-email" ? <Mail size={16} aria-hidden /> : <Palette size={16} aria-hidden />,
        shortcut: section.shortcut,
        keywords: [...section.keywords],
        onSelect: () => onNavigateSettings(section.id),
      })),
      {
        id: "go-shortcuts",
        label: "Skróty klawiszowe",
        icon: <Keyboard size={16} aria-hidden />,
        shortcut: "shift+?",
        keywords: ["skroty", "klawiatura", "pomoc", "klawisze"],
        onSelect: () => setHelpOpen(true),
      },
    ];

    const actionItems: CommandPaletteItem[] = [
      ...(canTrackOwn
        ? [
            {
              id: "action-work",
              label: "Rozpocznij pracę",
              icon: <Play size={16} aria-hidden />,
              keywords: ["start", "praca", "rozpocznij", "pracuj"],
              disabled: busy,
              onSelect: () => onStart("WORK"),
            },
            {
              id: "action-break",
              label: "Przerwa",
              icon: <Coffee size={16} aria-hidden />,
              keywords: ["przerwa", "pauza", "kawa", "obiad"],
              disabled: busy,
              onSelect: () => onStart("BREAK"),
            },
            {
              id: "action-remote",
              label: "Praca zdalna",
              icon: <Home size={16} aria-hidden />,
              keywords: ["zdalna", "dom", "remote", "home"],
              disabled: busy,
              onSelect: () => onStart("REMOTE"),
            },
            {
              id: "action-business-trip",
              label: "Wyjście służbowe",
              icon: <Briefcase size={16} aria-hidden />,
              keywords: ["wyjscie", "sluzbowe", "delegacja", "teren", "klient"],
              disabled: busy,
              onSelect: () => onStart("BUSINESS_TRIP"),
            },
          ]
        : []),
      ...(canTrackOwn && hasActiveEntry
        ? [
            {
              id: "action-stop",
              label: "Zakończ",
              icon: <Square size={16} aria-hidden />,
              keywords: ["stop", "zakoncz", "koniec", "zatrzymaj"],
              disabled: busy,
              onSelect: onStop,
            },
          ]
        : []),
      {
        id: "action-refresh",
        label: "Odśwież",
        icon: <RefreshCw size={16} aria-hidden />,
        keywords: ["odswiez", "pobierz", "aktualizuj", "reload"],
        disabled: busy,
        onSelect: onRefresh,
      },
      ...(support
        ? []
        : [
            {
              id: "action-switch-account",
              label: "Przełącz konto",
              icon: <ArrowLeftRight size={16} aria-hidden />,
              keywords: ["przelacz", "zmien", "konto", "inne konto", "switch", "account"],
              disabled: busy,
              onSelect: switchAccount,
            },
          ]),
      {
        id: "action-sign-out",
        label: "Wyloguj",
        icon: <LogOut size={16} aria-hidden />,
        keywords: ["wyloguj", "wyjdz", "sesja", "konto"],
        disabled: busy,
        onSelect: onSignOut,
      },
    ];

    return [
      { id: "go", label: "Przejdź do", items: goItems },
      { id: "actions", label: "Działania", items: actionItems },
    ];
  }, [
    busy,
    canTrackOwn,
    canViewMonth,
    canViewReports,
    canViewTeam,
    hasActiveEntry,
    onNavigate,
    onNavigateSettings,
    onRefresh,
    onSignOut,
    onStart,
    onStop,
    showMyTime,
    showReportEmail,
    support,
  ]);

  const shortcutCategories = useMemo<ShortcutHelpCategory[]>(
    () => [
      {
        category: "Ogólne",
        items: [
          { label: "Paleta poleceń", shortcut: "mod+k" },
          { label: "Skróty klawiszowe", shortcut: "shift+?" },
        ],
      },
      {
        category: "Przejdź do",
        items: [
          ...(showMyTime ? [{ label: "Mój czas", shortcut: "g m" }] : []),
          ...(canViewMonth ? [{ label: "Miesiąc", shortcut: "g c" }] : []),
          ...(canViewTeam ? [{ label: "Zespół", shortcut: "g z" }] : []),
          ...(canViewReports ? [{ label: "Raport", shortcut: "g r" }] : []),
          { label: "Ustawienia", shortcut: "g o" },
          { label: "Wygląd", shortcut: "g w" },
        ],
      },
    ],
    [canViewMonth, canViewReports, canViewTeam, showMyTime],
  );

  return (
    <AppShell titleBar={support ? <SupportBanner expiresAt={support.expiresAt} /> : undefined}>
      <SidebarShell
        aria-label="Nawigacja TimoTime"
        footer={<SidebarFooter view={view} busy={busy} canSwitchAccount={!support} onSignOut={onSignOut} />}
      >
        <SidebarHeader
          organizationName={organizationName}
          personName={personName}
          accountEmail={accountEmail}
          apps={apps}
        />
        <SidebarNav>
          {showMyTime ? (
            <SidebarLink
              href={VIEW_HASHES["my-time"]}
              icon={<Clock aria-hidden />}
              label="Mój czas"
              active={view === "my-time"}
            />
          ) : null}
          {canViewMonth ? (
            <SidebarLink
              href={VIEW_HASHES.month}
              icon={<CalendarDays aria-hidden />}
              label="Miesiąc"
              active={view === "month"}
            />
          ) : null}
          {canViewTeam ? (
            <SidebarLink href={VIEW_HASHES.team} icon={<Users aria-hidden />} label="Zespół" active={view === "team"} />
          ) : null}
          {canViewReports ? (
            <SidebarLink
              href={VIEW_HASHES.reports}
              icon={<FileSpreadsheet aria-hidden />}
              label="Raport"
              active={view === "reports"}
            />
          ) : null}
        </SidebarNav>
      </SidebarShell>

      <Card surface="reading" className="relative min-w-0 flex-1 overflow-y-auto">
        <main className="mx-auto flex max-w-4xl flex-col gap-6 p-6">
          {actionError ? <Banner tone="danger" message={actionError} onDismiss={onDismissActionError} /> : null}
          {children}
        </main>
      </Card>

      <CommandPalette
        open={palette.open}
        onOpenChange={palette.onOpenChange}
        groups={groups}
        placeholder="Szukaj w TimoTime…"
        emptyText="Nic nie pasuje."
      />
      <ShortcutsHelp open={helpOpen} onOpenChange={setHelpOpen} bindShortcut categories={shortcutCategories} />
    </AppShell>
  );
}

function SidebarHeader({
  organizationName,
  personName,
  accountEmail,
  apps,
}: {
  organizationName: string;
  personName: string;
  accountEmail: string | null;
  apps: AppSwitcherApps;
}) {
  const { collapsed } = useSidebar();
  const switcher =
    accountEmail === null ? null : (
      <AppSwitcher
        apps={apps}
        current="timotime"
        hrefFor={(app) => appSwitchHref(app, accountEmail, window.location.origin)}
        className={collapsed ? undefined : "-my-1.5"}
      />
    );
  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-2 pt-3 pb-2">
        <div title={`TimoTime · ${organizationName} · ${personName}`}>
          <ThemedProductIcon product="timotime" size={32} alt="" />
        </div>
        {switcher}
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2.5 px-3 pt-3 pb-2">
      <ThemedProductIcon product="timotime" size={32} alt="" className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium tracking-wide text-text-tertiary uppercase">TimoTime</p>
          {switcher}
        </div>
        <p className="truncate text-sm font-semibold text-text-primary">{organizationName}</p>
        <p className="truncate text-xs text-text-secondary">{personName}</p>
      </div>
    </div>
  );
}

function SidebarFooter({
  view,
  busy,
  canSwitchAccount,
  onSignOut,
}: {
  view: AppView;
  busy: boolean;
  canSwitchAccount: boolean;
  onSignOut: () => void;
}) {
  const { collapsed } = useSidebar();
  return (
    <div className={cn("flex w-full flex-col gap-1", collapsed && "items-center")}>
      <SidebarLink
        href={VIEW_HASHES.settings}
        icon={<Settings aria-hidden />}
        label="Ustawienia"
        active={view === "settings"}
      />
      {canSwitchAccount ? (
        <SidebarItem
          icon={<ArrowLeftRight aria-hidden />}
          label="Przełącz konto"
          onClick={switchAccount}
          disabled={busy}
        />
      ) : null}
      <SidebarItem icon={<LogOut aria-hidden />} label="Wyloguj" onClick={onSignOut} disabled={busy} />
      <SidebarCollapseButton />
    </div>
  );
}
