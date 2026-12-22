import { MONORISE_APP_URLS, monoriseAppSwitchUrl, type MonoriseAppEnvironment } from "@monorise-team/config/apps";
import type { AppSwitcherApp } from "@monorise-team/ui";

/**
 * Środowisko adresów aplikacji na podstawie bieżącego originu TimoTime.
 * Stałych adresów podglądu jeszcze nie ma (ADR-0097), więc poza środowiskiem lokalnym i produkcyjnym zwraca `null`.
 */
export function appEnvironment(origin: string): MonoriseAppEnvironment | null {
  try {
    const parsed = new URL(origin);
    if (parsed.hostname === "localhost" || parsed.hostname.endsWith(".localhost") || parsed.hostname === "127.0.0.1") {
      return "local";
    }
    return parsed.origin === MONORISE_APP_URLS.production.timotime ? "production" : null;
  } catch {
    return null;
  }
}

/**
 * Buduje adres przejścia do wskazanej aplikacji w przełączniku aplikacji (ADR-0118) z `login_hint` aktywnego konta.
 * W nieznanym środowisku (np. na podglądzie) zwraca `undefined`, więc przełącznik pomija kafelek albo się ukrywa.
 */
export function appSwitchHref(app: AppSwitcherApp, email: string, origin: string): string | undefined {
  const environment = appEnvironment(origin);
  if (!environment) return undefined;
  return monoriseAppSwitchUrl(app, { environment, loginHint: email });
}
