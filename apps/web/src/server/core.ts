import "server-only";
import type { SupportAccess } from "@monorise-team/auth";
import type { Session } from "@monorise-team/auth/next";
import { createCoreClient, type CoreClient, type CoreRetryConfig, type CoreRetryOption } from "@monorise-team/sdk";
import { TIMOTIME_PERMISSIONS, type Me } from "@timotime/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { config } from "./config";
import { CORE_DATA_REQUESTS_WRITE_SCOPE, CORE_MACHINE_SCOPES, createMachineTokenProvider } from "./core-machine";

const getMachineConfig = () => ({
  coreAuthUrl: config.coreAuthUrl,
  coreApiUrl: config.coreApiUrl,
  clientId: config.oauthClientId,
  clientSecret: config.oauthClientSecret,
});
const machineTokenProvider = createMachineTokenProvider({ getConfig: getMachineConfig, scope: CORE_MACHINE_SCOPES });
const dataRequestsTokenProvider = createMachineTokenProvider({
  getConfig: getMachineConfig,
  scope: CORE_DATA_REQUESTS_WRITE_SCOPE,
});

/**
 * Domyślna polityka ponawiania żądań do Core API przy chwilowych błędach sieci, 429 oraz 502/503/504.
 * Pozwala przetrwać krótkie niedostępności MonoriseCore bez przerywania żądania użytkownika.
 */
export const DEFAULT_CORE_RETRY = {
  attempts: 3,
  baseDelayMs: 200,
  maxDelayMs: 2000,
} as const satisfies CoreRetryConfig;

let coreRetryOption: CoreRetryOption = DEFAULT_CORE_RETRY;

/** Nadpisuje politykę ponawiania żądań do Core API (używane w testach; bez argumentu przywraca domyślną). */
export function setCoreRetryForTests(retry: CoreRetryOption = DEFAULT_CORE_RETRY): void {
  coreRetryOption = retry;
}

/**
 * Klient Core API po stronie serwera z tokenem zalogowanej osoby (`@monorise-team/sdk`).
 * Działa wyłącznie z sesją BFF przeglądarki, bo tylko ona ma token odświeżania pozwalający pobrać
 * token dla odbiorcy Core API (token bearer z telefonu ma odbiorcę API TimoTime).
 */
export function createUserCoreClient(session: Session): CoreClient {
  return createCoreClient({
    baseUrl: config.coreApiUrl,
    getAccessToken: () => session.accessToken(config.coreApiUrl),
    retry: coreRetryOption,
  });
}

/**
 * Klient Core API po stronie serwera z tokenem maszynowym produktu (`timotime-web`,
 * zakresy `core:permissions.read core:directory.read core:events.read core:notifications.send`).
 * Służy do pobierania migawki uprawnień, katalogu firm, jednostek i pracowników, kanału zdarzeń
 * oraz zlecania powiadomień e-mail przez `@monorise-team/sdk`.
 */
export function getMachineCoreClient(): CoreClient {
  return createCoreClient({
    baseUrl: config.coreApiUrl,
    getAccessToken: () => machineTokenProvider.getAccessToken(),
    retry: coreRetryOption,
  });
}

/**
 * Klient Core API do potwierdzania usunięcia danych osób (ADR-0120). Zakres `core:data_requests.write` ma osobny token,
 * więc jego brak w Core nie odbiera TimoTime pozostałych uprawnień. Zlecenia ponawia `createPersonRemovals`.
 */
export function getDataRequestsCoreClient(): CoreClient {
  return createCoreClient({
    baseUrl: config.coreApiUrl,
    getAccessToken: () => dataRequestsTokenProvider.getAccessToken(),
  });
}

/** Czyści pamięć podręczną tokenów maszynowych (używane głównie w testach). */
export function resetMachineCoreTokenCache(): void {
  machineTokenProvider.clear();
  dataRequestsTokenProvider.clear();
}

/**
 * Zwraca osobę, pracownika i firmę z MonoriseCore (`GET /core/v1/me`), aby nagłówek pokazał np. „Anna Nowak · Acme”.
 * Pola `capabilities` dokłada trasa `/api/v1/me` na podstawie migawki uprawnień z Core.
 */
export async function getCurrentProfile(caller: Caller): Promise<Omit<Me, "capabilities">> {
  if (!caller.session) {
    throw new ApiFailure(
      403,
      "PERMISSION_DENIED",
      "Aplikacja na telefon pobiera dane osoby i firmy bezpośrednio z Core API",
    );
  }
  if (caller.support) return getSupportProfile(caller, caller.support);
  const core = createUserCoreClient(caller.session);
  const me = await core.getMe();
  const fullName = `${me.employee.firstName} ${me.employee.lastName}`.trim();
  return {
    account: {
      id: me.account.id,
      email: me.account.email,
    },
    employee: {
      id: me.employee.id,
      firstName: me.employee.firstName,
      lastName: me.employee.lastName,
      fullName: fullName || me.account.email,
      jobTitle: me.employee.jobTitle,
    },
    organization: {
      id: me.organization.id,
      name: me.organization.name,
    },
    apps: {
      products: me.apps.products,
      portal: me.apps.portal,
    },
    support: null,
  };
}

/**
 * Profil operatora Monorise w trybie wsparcia (ADR-0119). Core API nie przyjmuje jego tokenu, więc nazwę firmy
 * podaje katalog, a przełącznik aplikacji jest pusty: zgoda dotyczy tylko tej aplikacji.
 */
async function getSupportProfile(caller: Caller, support: SupportAccess): Promise<Omit<Me, "capabilities">> {
  const organization = await getMachineCoreClient().getProductDirectoryOrganization({
    path: { productKey: TIMOTIME_PERMISSIONS.product },
    query: { organizationId: caller.organizationId },
  });
  return {
    account: { id: caller.accountId, email: null },
    employee: {
      id: caller.employeeId,
      firstName: "Zespół",
      lastName: "Monorise",
      fullName: "Zespół Monorise",
      jobTitle: null,
    },
    organization: { id: organization.id, name: organization.name },
    apps: { products: [], portal: false },
    support: { expiresAt: support.expiresAt.toISOString() },
  };
}

/**
 * Nazwa firmy do nagłówka PDF pobierana tak samo jak w `/api/v1/me` (tokenem osoby). Gdy brak sesji
 * albo Core nie odpowie, plik PDF powstaje bez nazwy firmy.
 */
export async function getOrganizationNameForReport(caller: Caller): Promise<string | null> {
  if (!caller.session) return null;
  try {
    const me = await createUserCoreClient(caller.session).getMe();
    return me.organization.name.trim() || null;
  } catch {
    return null;
  }
}
