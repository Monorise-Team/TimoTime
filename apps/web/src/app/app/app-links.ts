import { monoriseAppEnvironment, monoriseAppSwitchUrl } from "@monorise-team/config/apps";
import type { AppSwitcherApp } from "@monorise-team/ui";

/**
 * Buduje adres przejścia do wskazanej aplikacji w przełączniku aplikacji (ADR-0118) z `login_hint` aktywnego konta.
 * W nieznanym środowisku (np. na podglądzie) zwraca `undefined`, więc przełącznik pomija kafelek albo się ukrywa.
 */
export function appSwitchHref(app: AppSwitcherApp, email: string, origin: string): string | undefined {
  const environment = monoriseAppEnvironment(origin);
  if (!environment) return undefined;
  return monoriseAppSwitchUrl(app, { environment, loginHint: email });
}
