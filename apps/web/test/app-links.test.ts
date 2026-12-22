import { MONORISE_APP_URLS } from "@monorise-team/config/apps";
import { describe, expect, it } from "vitest";
import { appEnvironment, appSwitchHref } from "@/app/app/app-links";

describe("rozpoznawanie środowiska adresów aplikacji", () => {
  it("rozpoznaje lokalny origin dla localhost, subdomen .localhost i 127.0.0.1", () => {
    expect(appEnvironment("http://timo-time.localhost:3300")).toBe("local");
    expect(appEnvironment("http://localhost:3300")).toBe("local");
    expect(appEnvironment("http://127.0.0.1:3300")).toBe("local");
  });

  it("rozpoznaje produkcyjny origin TimoTime z @monorise-team/config/apps", () => {
    expect(appEnvironment(MONORISE_APP_URLS.production.timotime)).toBe("production");
  });

  it("zwraca null dla podglądu i niepoprawnego originu", () => {
    expect(appEnvironment("https://timotime-preview-123.vercel.app")).toBeNull();
    expect(appEnvironment("")).toBeNull();
    expect(appEnvironment("nie-adres")).toBeNull();
  });
});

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

  it("nie zwraca linku na podglądzie ani przy niepoprawnym originie", () => {
    expect(appSwitchHref("kivotasks", "anna@acme.test", "https://timotime-preview-123.vercel.app")).toBeUndefined();
    expect(appSwitchHref("portal", "anna@acme.test", "nie-adres")).toBeUndefined();
  });
});
