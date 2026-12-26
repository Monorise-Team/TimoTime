# Tryb wsparcia (K-24, ADR-0119)

Operator Monorise ogląda dane firmy za zgodą Ownera, tylko do odczytu i do końca zgody. Przykład: Anna z Acme zgłasza brak godzin w miesiącu Jana i daje dostęp na 48 godzin. Operator otwiera TimoTime Acme, widzi miesiąc Jana, a Acme widzi w dzienniku, co obejrzał.

Zasad logowania, odczytu i dziennika pilnuje opcja `support` w `createWebAuth` (`apps/web/src/server/auth.ts`). Opisuje je README paczki `@monorise-team/auth`.

## Kto to jest

- `requireUser` zwraca wtedy `caller.support` (`{ grantId, operatorId, expiresAt }`) i `caller.readOnly = true`.
- `accountId` i `employeeId` to identyfikator wejścia, a nie osoba z firmy. Nie zapisuj ich i nie szukaj po nich w katalogu.
- Core API nie przyjmuje tokenu operatora. Dane z Core pobieraj klientem maszynowym (`getMachineCoreClient`), tak jak `getSupportProfile` w `core.ts`.

## Co widzi

- Uprawnienia z `support: true` w `packages/contracts/src/permissions.ts`: `entries.read` i `reports.reconciliation`, w zakresie całej firmy.
- Miesiące zespołu bez `entries.approve`: `requireMonthsScope` daje mu zakres podglądu, a `canDecideFor` zawsze odpowiada `false`.
- Bez plików raportów (XLSX, PDF i CSV), bo `reports.export` nie ma `support`. Dane firmy nie wychodzą poza aplikację.

Oznaczaj tylko odczyt. Nie oznaczaj uprawnienia, które odsłania dane wrażliwe, na przykład rodzaj nieobecności.

## Czego pilnuje baza

`withUser`, `withTeamScope`, `withCorrectionDecision` i `withTimesheetApproval` z `actor.readOnly` zaczynają transakcję od `SET TRANSACTION READ ONLY`. Zapis przy okazji odczytu kończy się błędem. Nowa funkcja z `Actor` też musi wołać `applyAccessMode`.

## Nowa trasa

- `GET` opisany w `routes.ts` działa od razu, a jego `summary` jest nazwą widoku w dzienniku firmy.
- Trasa, która nie pokazuje danych firmy, może trafić do `support.skip`. Na razie jest tam tylko `/api/v1/me`.
- Dopisz ją do `CONTRACT_ROUTES` w `apps/web/test/helpers/api-routes.ts`. `support-mode-db.test.ts` sprawdzi wpis w dzienniku, odmowę zmian i brak danych przy awarii dziennika.

## Ekran

`GET /api/v1/me` zwraca `support.expiresAt`, a `TimoTimeShell` pokazuje `SupportBanner`. Ukryte są „Mój czas”, „Przełącz konto”, przełącznik aplikacji, e-mail z raportem i wszystkie przyciski zmiany danych. Po końcu sesji operator widzi „Tryb wsparcia się skończył” zamiast ekranu logowania.
