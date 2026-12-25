import brandAssets from "@monorise-team/ui/icons/manifest.json";
import type { ExpoConfig } from "expo/config";
import pkg from "./package.json";

/**
 * Wersja aplikacji to wersja TimoTime z package.json (ADR-0087: jedna wersja wszystkich części). Numer
 * kompilacji dla App Store i Google Play wyliczamy z niej: 1.2.3 → 10203, więc zawsze rośnie razem z wersją.
 */
const [major = 0, minor = 0, patch = 0] = pkg.version.split(/[.-]/).map(Number);
// Android przyjmuje tylko numery od 1, a przed pierwszym wydaniem wersja to 0.0.0
const build = Math.max(1, major * 10_000 + minor * 100 + patch);

/**
 * Ikona aplikacji z MonoriseAssets przez `@monorise-team/ui` (zmienia się razem z wersją bibliotek): na iOS pełny
 * kwadrat z tłem motywu, na Androidzie adaptacyjna ikona z pierwszego planu i koloru tła.
 */
const appIcon = brandAssets.products.find((product) => product.slug === "timotime")?.app;
if (!appIcon) throw new Error("Brak ikony aplikacji TimoTime w @monorise-team/ui/icons/manifest.json.");
// app.config.ts działa w Node, ale typy React Native nie znają `require.resolve`.
const nodeRequire = require as unknown as { resolve: (id: string) => string };
const brandFile = (path: string): string => nodeRequire.resolve(`@monorise-team/ui/icons/${path}`);

const config: ExpoConfig = {
  name: "TimoTime",
  slug: "timotime",
  scheme: "timotime",
  version: pkg.version,
  orientation: "portrait",
  icon: brandFile(appIcon.png.icon),
  userInterfaceStyle: "automatic",
  ios: {
    bundleIdentifier: "studio.monorise.timotime",
    buildNumber: String(build),
    supportsTablet: true,
  },
  plugins: [
    // Przezroczysty pasek systemu na dole Androida, z przyciskami w kolorze pasującym do trybu
    ["expo-navigation-bar", { enforceContrast: false }],
    // Aparat tylko do skanera przy logowaniu kodem QR (ADR-0126); mikrofonu aplikacja nie używa
    [
      "expo-camera",
      {
        cameraPermission: "TimoTime używa aparatu tylko do zeskanowania kodu QR przy logowaniu.",
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
  ],
  android: {
    package: "studio.monorise.timotime",
    // Kod QR skanuje aplikacja Google, więc nasza nie prosi o aparat
    blockedPermissions: ["android.permission.CAMERA"],
    versionCode: build,
    adaptiveIcon: {
      foregroundImage: brandFile(appIcon.png.foreground),
      backgroundColor: appIcon.backgroundColor,
    },
  },
  extra: {
    /** Adres serwera TimoTime, z którym łączy się telefon (symulator iOS: 127.0.0.1). */
    apiUrl: process.env.EXPO_PUBLIC_TIMOTIME_API ?? "http://127.0.0.1:3300",
    /** Identyfikator API TimoTime w Core (odbiorca tokenów); na produkcji równy adresowi API. */
    apiResource: process.env.EXPO_PUBLIC_TIMOTIME_API_RESOURCE ?? "http://time.localhost:3300",
    /** Serwer logowania MonoriseCore. */
    coreAuthUrl: process.env.EXPO_PUBLIC_CORE_AUTH_URL ?? "http://localhost:3100",
    /** Core API (dane osoby i firmy); na produkcji https://api.monorise.studio. */
    coreApiUrl: process.env.EXPO_PUBLIC_CORE_API_URL ?? "http://localhost:3200",
  },
};

export default config;
