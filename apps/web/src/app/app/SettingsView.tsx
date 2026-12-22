"use client";

import type { TimoTimeClient } from "@timotime/client";
import { AppearanceControls, SettingsLayout, type SettingsNavItem } from "@monorise-team/ui";
import { Mail, Palette } from "lucide-react";
import { useMemo } from "react";
import { ReportEmailSettings } from "./ReportEmailSettings";
import { getVisibleSettingsSections, type SettingsSection } from "./app-views";

export interface SettingsViewProps {
  section: SettingsSection;
  canViewReports: boolean;
  client: TimoTimeClient;
  onSectionChange: (section: SettingsSection) => void;
  onUnauthorized: () => void;
  /** Zwiększany przez paletę poleceń („Odśwież”), aby przeładować aktywne ustawienia z serwera. */
  refreshSignal: number;
}

/** Wspólny ekran ustawień TimoTime osadzony w karcie treści aplikacji. */
export function SettingsView({
  section,
  canViewReports,
  client,
  onSectionChange,
  onUnauthorized,
  refreshSignal,
}: SettingsViewProps) {
  const items = useMemo<SettingsNavItem[]>(
    () =>
      getVisibleSettingsSections({ canViewReports }).map((item) => ({
        id: item.id,
        label: item.label,
        description: item.description,
        href: item.href,
        icon: item.id === "report-email" ? <Mail aria-hidden /> : <Palette aria-hidden />,
      })),
    [canViewReports],
  );

  return (
    <SettingsLayout
      surface="none"
      items={items}
      activeId={section}
      onActiveChange={(id) => onSectionChange(id as SettingsSection)}
    >
      {section === "report-email" && canViewReports ? (
        <ReportEmailSettings client={client} onUnauthorized={onUnauthorized} refreshSignal={refreshSignal} />
      ) : (
        <AppearanceControls />
      )}
    </SettingsLayout>
  );
}
