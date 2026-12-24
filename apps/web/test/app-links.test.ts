import { MONORISE_APP_URLS } from "@monorise-team/config/apps";
import { describe, expect, it } from "vitest";
import { appSwitchHref } from "@/app/app/app-links";

describe("budowanie linków w przełączniku aplikacji", () => {
  it("zwraca link logowania z returnTo=/ i login_hint w środowisku lokalnym i produkcyjnym", () => {
    const email = "anna@acme.test";
    const cases = [
      {
        origin: "http://timo-time.localhost:3300",
        app: "kivotasks" as const,
        targetOrigin: MONORISE_APP_URLS.local.kivotasks,
      },
      {
        origin: "http://timo-time.localhost:3300",
        app: "portal" as const,
        targetOrigin: MONORISE_APP_URLS.local.portal,
      },
      {
        origin: MONORISE_APP_URLS.production.timotime,
        app: "kivotasks" as const,
        targetOrigin: MONORISE_APP_URLS.production.kivotasks,
      },
      {
        origin: MONORISE_APP_URLS.production.timotime,
        app: "portal" as const,
        targetOrigin: MONORISE_APP_URLS.production.portal,
      },
    ];

    for (const testCase of cases) {
      const href = appSwitchHref(testCase.app, email, testCase.origin);
      expect(href).toBeDefined();
      const parsed = new URL(href!);
      expect(parsed.origin).toBe(testCase.targetOrigin);
      expect(parsed.pathname).toBe("/api/auth/sign-in");
      expect(parsed.searchParams.get("returnTo")).toBe("/");
      expect(parsed.searchParams.get("login_hint")).toBe(email);
    }
  });

  it("na serwerze testowym prowadzi do aplikacji testowych", () => {
    const href = appSwitchHref("portal", "anna@acme.test", MONORISE_APP_URLS.staging.timotime);
    expect(new URL(href!).origin).toBe(MONORISE_APP_URLS.staging.portal);
  });

  it("nie zwraca linku na podglądzie ani przy niepoprawnym originie", () => {
    expect(appSwitchHref("kivotasks", "anna@acme.test", "https://timotime-preview-123.vercel.app")).toBeUndefined();
    expect(appSwitchHref("portal", "anna@acme.test", "nie-adres")).toBeUndefined();
  });
});
