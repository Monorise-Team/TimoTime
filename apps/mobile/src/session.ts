import { createAppSession, createExpoSignIn, createSecureTokenStore } from "@monorise-team/mobile";
import { createQrScanner } from "@monorise-team/mobile/scanner";
import Constants from "expo-constants";

const extra = Constants.expoConfig?.extra as
  { apiUrl?: string; apiResource?: string; coreAuthUrl?: string; coreApiUrl?: string } | undefined;

export const API_URL = extra?.apiUrl ?? "http://127.0.0.1:3300";
export const CORE_API = extra?.coreApiUrl ?? "http://localhost:3200";

/** Sesja telefonu: logowanie kontem Monorise, osobne tokeny dla API TimoTime i dla Core API. */
export const session = createAppSession(
  createExpoSignIn({
    issuer: extra?.coreAuthUrl ?? "http://localhost:3100",
    clientId: "timotime-mobile",
    scheme: "timotime",
    resources: [extra?.apiResource ?? "http://time.localhost:3300", CORE_API],
  }),
  createSecureTokenStore("timotime.refresh-token"),
);

/** Skaner kodu QR z komputera (ADR-0126); `undefined` w telefonie bez skanera systemowego. */
export const scanQrCode = createQrScanner();
