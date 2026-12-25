import { LoadingCard, MobileThemeProvider, Screen, SignInCard } from "@monorise-team/mobile/ui";
import { productThemes } from "@monorise-team/tokens";
import { useEffect, useState } from "react";
import { MyTime } from "./MyTime";
import { scanQrCode, session } from "./session";

/** TimoTime na telefonie: logowanie kontem Monorise i ekran „Mój czas” w wyglądzie wersji webowej. */
export function App() {
  const [signedIn, setSignedIn] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    void session.isSignedIn().then(setSignedIn);
    return session.subscribe(setSignedIn);
  }, []);

  return (
    <MobileThemeProvider theme={productThemes.timotime}>
      <Screen>
        {signedIn === undefined ? (
          <LoadingCard product="timotime" />
        ) : signedIn ? (
          <MyTime onSignOut={() => void session.signOut()} />
        ) : (
          <SignInCard
            product="timotime"
            description="Rejestruj czas pracy kontem Monorise, tym samym co w przeglądarce."
            onSignIn={(options) => session.signIn(options)}
            onScanQrCode={scanQrCode}
          />
        )}
      </Screen>
    </MobileThemeProvider>
  );
}
