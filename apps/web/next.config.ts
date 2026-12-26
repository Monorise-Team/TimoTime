import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Kontener na AWS albo serwer Node: jeden katalog z serwerem i zależnościami (ADR-0096)
  output: "standalone",
  serverExternalPackages: ["pdfkit", "pg"],
  // Czcionki raportów PDF (`src/server/pdf.ts`): Next.js pomija dowiązania pnpm, więc bez tego nie ma ich na serwerze
  outputFileTracingIncludes: {
    "/api/v1/**": [
      "./node_modules/@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf",
      "./node_modules/@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf",
    ],
  },
  experimental: { globalNotFound: true },
  poweredByHeader: false,
  // Znaczek trybu deweloperskiego w prawym dolnym rogu, żeby nie zasłaniał przycisku zwijania paska bocznego
  devIndicators: { position: "bottom-right" },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
