# TimoTime

Ewidencja czasu pracy Monorise w przeglądarce i na telefonie: start i stop pracy, przerwy, praca zdalna i wyjścia służbowe. Logowanie tylko kontem Monorise przez MonoriseCore (`@monorise-team/auth`), baza PostgreSQL z Prismą i RLS (ADR-0095, ADR-0096).

| Część                                      | Co                                                                                                                              | Adres                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| [`apps/web`](apps/web)                     | Next.js: strona produktu i API `/api/v1`, a pod drugim adresem aplikacja w przeglądarce                                         | `time.monorise.studio`, `timo-time.monorise.studio` |
| [`apps/mobile`](apps/mobile)               | Expo (iOS, Android) z `@monorise-team/mobile`                                                                                   | iOS, Android                                        |
| [`packages/contracts`](packages/contracts) | typy i schematy API, manifest uprawnień (`definePermissions`) i gotowe role produktu                                            |                                                     |
| [`packages/client`](packages/client)       | typowany klient API dla przeglądarki i telefonu                                                                                 |                                                     |
| [`packages/db`](packages/db)               | baza `timo_time`: schemat Prisma, migracje z RLS, indeks jednego otwartego wpisu, `withUser`, `withTeamScope` i `withEventSync` |                                                     |

## Uruchomienie lokalne

Potrzebne: Node.js 24 (`.nvmrc`), pnpm 11, Docker (lokalna baza PostgreSQL) oraz działający lokalnie [MonoriseCore](https://github.com/Monorise-Team/MonoriseCore) (logowanie na `localhost:3100` i Core API na `localhost:3200`).

```bash
# raz: dostęp do paczek @monorise-team/* w GitHub Packages
gh auth refresh -h github.com -s read:packages
export GITHUB_PACKAGES_TOKEN=$(gh auth token)

# raz, w MonoriseCore: klienci OAuth timotime-web i timotime-mobile oraz sekrety (apps/auth/.data/oauth-clients.json)
pnpm oauth:seed

pnpm install
pnpm setup:env          # apps/web/.env.local i packages/db/.env; sekret timotime-web bierze z MonoriseCore
pnpm db:up              # PostgreSQL w Dockerze (kontener timo-time-database, port 5435)
pnpm db:migrate         # migracje bazy timo_time i bazy testów timo_time_test
pnpm dev                # http://time.localhost:3300 (strona i API) i http://timo-time.localhost:3300 (aplikacja)
```

Jeśli repozytorium albo git worktree nie leży obok katalogu `MonoriseCore`, wskaż plik z sekretami OAuth Core przez zmienną `CORE_OAUTH_SECRETS_FILE`, na przykład:

```bash
CORE_OAUTH_SECRETS_FILE=/sciezka/do/MonoriseCore/apps/auth/.data/oauth-clients.json pnpm setup:env
```

Logowanie: TimoTime korzysta z kont Monorise, więc obok musi działać MonoriseCore (`pnpm dev` w MonoriseCore: logowanie na `localhost:3100`, Core API na `localhost:3200`). Przycisk „Zaloguj się kontem Monorise” przekierowuje na ekran logowania Core i wraca do aplikacji z sesją BFF w ciasteczku `HttpOnly`.

### Aplikacja na telefon

```bash
pnpm dev:mobile         # Expo; adresy: EXPO_PUBLIC_TIMOTIME_API (domyślnie http://127.0.0.1:3300) i EXPO_PUBLIC_CORE_API_URL (http://localhost:3200)
```

Logowanie na telefonie: przycisk „Zaloguj się kontem Monorise” otwiera ekran logowania Core w przeglądarce systemowej (PKCE, klient `timotime-mobile`) z prośbą o dostęp do obu zasobów (API TimoTime i Core API). Powrót działa przez `timotime://oauth/callback` (w Expo Go przez `exp://127.0.0.1:8081/--/oauth/callback`, dlatego Metro startuje z `--localhost`). Dane osoby i firmy aplikacja pobiera bezpośrednio z Core API przez `@monorise-team/sdk` osobnym tokenem Core API.

Logowanie, sesja, systemowy sejf, motyw i podstawowe elementy ekranów pochodzą z `@monorise-team/mobile` (ADR-0124), wspólnego dla aplikacji Monorise; TimoTime podaje tylko adresy w `apps/mobile/src/session.ts`. W sejfie leży tylko token odświeżania, a logowanie zawsze pyta o konto, bo przeglądarka telefonu pamięta poprzednią osobę. Aplikacja startuje w motywie Gold, jasnym albo ciemnym jak w telefonie, i wygląda jak TimoTime w przeglądarce: tapeta motywu, szklane karty, te same ikony i kolory statusów (`apps/mobile/src/MyTime.tsx`). Pociągnięcie ekranu w dół odświeża dane.

Na nowym telefonie można też wybrać „Zaloguj kodem QR” (ADR-0126): kod pokazuje komputer na stronie konta Monorise („Zaloguj telefon”), a osoba wpisuje tam numer z telefonu. Skaner pochodzi z `@monorise-team/mobile/scanner` (`expo-camera`). W symulatorze iPhone'a przycisk jest, ale skaner się nie otworzy, a na emulatorze Androida bez usług Google przycisku nie ma.

Zbudowanie aplikacji w symulatorze iPhone'a (Xcode i CocoaPods): `pnpm exec expo prebuild --platform ios` w `apps/mobile`, a potem `pnpm exec expo run:ios`. Katalogi `ios/` i `android/` powstają z `app.config.ts` i nie trafiają do repozytorium.

Zbudowanie aplikacji na emulatorze Androida (Android Studio z SDK, a w terminalu `ANDROID_HOME` i `JAVA_HOME` z Android Studio). Polecenia `adb reverse` łączą emulator z lokalnymi serwerami i trzeba je powtórzyć po każdym jego uruchomieniu:

```bash
for port in 3100 3200 3300 8081; do adb reverse tcp:$port tcp:$port; done
cd apps/mobile && pnpm exec expo run:android
```

### Baza danych

PostgreSQL z Prismą (ADR-0096), lokalnie w Dockerze na porcie 5435. Serwer łączy się rolą `timo_time_app`, którą zawsze obowiązuje RLS: własne wpisy czasu pracy widzi i zmienia tylko ich właściciel w swojej firmie (`withUser`, polityka `owner_isolation`, ADR-0037), a widok kierownika rozszerza wyłącznie odczyt (`SELECT`) do pracowników w zakresie uprawnień kierownika tej samej firmy (`withTeamScope`, polityki `team_read_isolation` na `time_entries` oraz `absences_team_read_isolation` na `employee_absences`). Wpisy zapisuje ich właściciel, a kierownik tylko przy przyjęciu poprawki. Zapisy nieobecności w `employee_absences` są dopuszczone tylko w transakcji synchronizacji zdarzeń (`withEventSync` / `applyEventSyncScope`, polityka `absences_event_sync_isolation`). Częściowy indeks unikalny na `ended_at IS NULL` gwarantuje w bazie najwyżej jeden otwarty wpis na osobę. Dzienne sumy czasu na zadaniach z KivoTasks (`task_time_daily_totals`, ADR-0115) mają te same zasady co nieobecności: zapis tylko w synchronizacji zdarzeń, odczyt w zakresie zespołu. Ustawienie e-maila z raportem (`report_email_subscriptions`) widzi i zmienia tylko jego właściciel, a harmonogram wysyłki działa w `withReportScheduler` (bez firmy i osoby, odczyt wszystkich ustawień i zapis wyłącznie okresu ostatniej wysyłki, pilnowany wyzwalaczem).

Cudzy wpis da się zmienić tylko przy przyjęciu konkretnej poprawki, a wpisów z zatwierdzonego miesiąca nie zmieni nikt, dopóki miesiąc nie zostanie ponownie otwarty (K-11, ADR-0122, [docs/agents/timesheets.md](docs/agents/timesheets.md)).

Zmiana schematu: edytuj `packages/db/prisma/schema.prisma`, wygeneruj migrację w `packages/db` (`pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`) do nowego katalogu w `packages/db/prisma/migrations/` i dodaj polityki RLS dla nowych tabel z danymi osób lub firm.

## Uprawnienia z MonoriseCore i widok kierownika

### Jak serwer TimoTime sprawdza uprawnienia

Serwer TimoTime pobiera w MonoriseCore token maszynowy OAuth 2.1 (`grant_type=client_credentials`, poufny klient `timotime-web`, zakresy `core:permissions.read core:directory.read core:events.read core:events.publish core:notifications.send core:audit.write`, pamięć podręczna do 30 sekund przed wygaśnięciem) i przez `@monorise-team/sdk` odczytuje migawkę uprawnień (`GET /core/v1/products/timotime/permission-snapshot`), katalog firm i pracowników oraz zleca powiadomienia e-mail. Identyfikatory firmy (`org_id`), konta (`sub`) oraz wersja uprawnień (`authz_rev`) pochodzą wyłącznie ze zweryfikowanego tokenu lub sesji użytkownika.

Migawki trzyma jedna pamięć podręczna `createPermissionCache` z `@monorise-team/permissions` (maksymalnie 5 minut, odświeżana od razu po wzroście `authz_rev` w tokenie). Sprawdzanie uprawnień odbywa się w jednym miejscu (`apps/web/src/server/permissions.ts`):

- brak `"timotime"` w `snapshot.products` kończy się błędem `403 PRODUCT_ACCESS_REQUIRED` z czytelnym komunikatem dla użytkownika (brak konkretnego uprawnienia nadal zwraca `403 PERMISSION_DENIED`),
- własne wpisy wymagają `timotime.entries.read_own` (odczyt) oraz `timotime.entries.write_own` (start i stop),
- `GET /api/v1/me` (przeglądarka BFF) zwraca dodatkowo `capabilities: { trackOwnTime, viewTeam }` (na podstawie których interfejs pokazuje albo ukrywa zakładkę „Zespół”) oraz pole `apps: { products, portal }` z MonoriseCore (ADR-0118). Na jego podstawie przełącznik aplikacji w nagłówku paska bocznego pokazuje dostępne aplikacje i prowadzi przez logowanie docelowej aplikacji z `login_hint`, aby przy kilku kontach w przeglądarce pozostać na tym samym koncie (ADR-0116). W środowiskach podglądu bez stałych adresów (ADR-0097) przełącznik pozostaje ukryty.

Oba klienty Core API (`createUserCoreClient` i `getMachineCoreClient` w `apps/web/src/server/core.ts`) ponawiają żądania przy krótkich błędach sieci oraz odpowiedziach `429`, `502`, `503` i `504` (domyślnie do 3 prób z odstępem 200 ms do 2000 ms i z uwzględnieniem nagłówka `Retry-After`). Przy dłuższej awarii MonoriseCore sprawdzanie uprawnień nie podaje przestarzałej migawki z pamięci podręcznej, lecz bezpiecznie odmawia dostępu błędem `503` („MonoriseCore jest chwilowo niedostępny”).

### Zdarzenia z kanału Core (uprawnienia, nieobecności z HiraHR i czas na zadaniach z KivoTasks)

Serwer TimoTime pobiera numerowany kanał HTTP produktu (`GET /core/v1/products/timotime/events`) przez `@monorise-team/sdk` (token maszynowy z zakresem `core:events.read`) i przetwarza zdarzenia katalogów `coreEvents`, `hirahrEvents` oraz `kivotasksEvents` przez `@monorise-team/events`:

- po odebraniu `organization.permissions.changed` natychmiast czyści pamięć podręczną uprawnień dla wskazanej firmy i konta,
- po odebraniu `organization.calendar.updated` (ADR-0107) natychmiast czyści pamięć podręczną kalendarza dni wolnych firmy dla wskazanej firmy i roku,
- po odebraniu `hirahr.absence.approved` i `hirahr.absence.cancelled` (integracja K-05, ADR-0105) zapisuje lub usuwa zatwierdzone nieobecności pracownika w `employee_absences` (wyłącznie identyfikator pracownika z Core oraz zakres dat `YYYY-MM-DD`, bez rodzaju nieobecności). Kolejność wersji pilnuje tabela `event_resource_versions` po `resourceId` łącznie dla obu typów zdarzeń, więc spóźnione starsze `approved` nigdy nie odtworzy odwołanej nieobecności,
- po odebraniu `kivotasks.time_log.daily_total_changed` (integracja K-10, ADR-0115) zapisuje dzienną sumę czasu osoby na zadaniach w `task_time_daily_totals` (identyfikator pracownika, dzień w strefie firmy i minuty, bez treści zadań). Zasób zdarzenia musi wskazywać tę samą osobę i ten sam dzień co dane; wersja leży w tym samym wierszu, więc starsza suma nigdy nie nadpisze nowszej, a suma 0 zostaje zapisana,
- nieznane typy zdarzeń są bezpiecznie ignorowane i przesuwają kursor,
- interwał odpytywania ustawia zmienna `TIMOTIME_EVENT_FEED_INTERVAL_MS` w milisekundach (domyślnie `5000`; `0` albo niepoprawna wartość również wyłącza odpytywanie),
- przy starcie serwera Node.js odpytywanie uruchamia `apps/web/src/instrumentation.ts`,
- stan kanału trzymają trzy tabele techniczne w schemacie `public` bez RLS (nie zawierają danych osób ani firm): `event_feed_cursors` (ostatni przetworzony numer `sequence` dla kanału `core`), `processed_events` (deduplikacja przetworzonych zdarzeń) oraz `event_resource_versions` (ostatnia zastosowana wersja zasobu / tombstone),
- ograniczenie: pamięć uprawnień jest w pamięci procesu, a kursor i przetworzone zdarzenia są wspólne w bazie, więc przy kilku instancjach serwera zdarzenie wyczyści pamięć tylko w tej, która je pobrała (pozostałe odświeżą migawkę najpóźniej po 5 minutach albo od razu przy wyższym `authz_rev` w tokenie). Dziś TimoTime działa jako jeden proces; przed skalowaniem potrzebna jest wspólna pamięć podręczna albo kursor na instancję.

### Przypomnienia e-mail o czasie pracy

Serwer TimoTime uruchamia przy starcie (`apps/web/src/instrumentation.ts`) cykliczne zadanie przypomnień wysyłanych przez moduł powiadomień MonoriseCore (`timotime.reminders`, ADR-0048) na podstawie strefy czasowej firmy, efektywnego grafiku pracy i kalendarza dni wolnych firmy z Core Directory (`GET /core/v1/products/timotime/directory/organization`, `.../employees` i `.../calendar`, ADR-0107). MonoriseCore samodzielnie sprawdza aktywny dostęp pracownika oraz jego ustawienia powiadomień, a deterministyczny nagłówek `Idempotency-Key` pilnuje, aby każde przypomnienie wyszło najwyżej raz. Jeśli kalendarz firmy nie jest osiągalny w Core, TimoTime nie wysyła w tym cyklu przypomnień dla tej firmy.

- **Brak godzin:** od 09:00 czasu lokalnego firmy w dzień pracy pracownika, gdy poprzedni dzień pracy (z pominięciem dni wolnych z grafiku, nieobecności z HiraHR oraz dni wolnych z kalendarza Core: świąt ustawowych i dni wolnych firmy; maksymalnie 14 dni wstecz) nie ma żadnego wpisu `WORK`.
- **Zapomniany stoper:** otwarty wpis `WORK` trwający dłużej niż plan dnia startu + 120 minut (albo 600 minut przy braku grafiku lub w dzień wolny, dzień z kalendarza Core albo nieobecność).
- **Podsumowanie tygodnia:** od 15:00 czasu lokalnego w ostatni dzień pracy tygodnia ISO, gdy czas wpisów `WORK` (łącznie z trwającym stoperem) jest poniżej planu tygodnia pomniejszonego o dni wolne z kalendarza Core i nieobecności z HiraHR; treść wskazuje brakujący czas zaokrąglony do 15 minut.
- **Konfiguracja:** interwał ustawia `TIMOTIME_REMINDERS_INTERVAL_MS` w milisekundach (domyślnie `300000`, czyli co 5 minut; `0` wyłącza zadanie; przykładowe zmienne w [`.env.example`](.env.example), szczegóły techniczne w [`docs/agents/reminders.md`](docs/agents/reminders.md)).

### Czego potrzebuje osoba, aby korzystać z TimoTime

1. **Dostęp firmy do produktu (`Entitlement`)**: firma musi mieć aktywny dostęp do produktu `timotime` w MonoriseCore.
2. **Włączony dostęp do aplikacji (`AppAccess`)**: Owner firmy ma dostęp automatycznie, gdy firma ma `Entitlement`. Pozostałym pracownikom Owner (albo osoba z `core.app_access.manage`) włącza aplikację `timotime`.
3. **Rola w TimoTime**: zwykły pracownik potrzebuje gotowej roli „Pracownik” (`timotime.employee`, uprawnienia `entries.read_own` i `entries.write_own`), a kierownik roli „Kierownik” (`timotime.manager`, z `timotime.entries.read`) nadanej w zakresie jednostki (`UNIT`) albo całej firmy (`ORGANIZATION`). Owner ma wszystkie uprawnienia produktu po włączeniu `Entitlement`.

### Konfiguracja lokalna w MonoriseCore

Po uruchomieniu MonoriseCore (`pnpm oauth:seed` i `pnpm dev` w MonoriseCore) oraz rejestracji uprawnień i szablonów ról TimoTime (`pnpm permissions:register` w TimoTime):

```bash
# 1. W MonoriseCore: przyznaj firmie dostęp do produktu timotime
pnpm entitlement:grant -- --organization acme.test --product timotime
```

Następnie w Core API (`http://localhost:3200/core/v1`, z tokenem Ownera firmy):

- włącz aplikację pracownikowi: `POST /core/v1/app-access` z `{ "accountId": "<uuid>", "product": "timotime" }`,
- sprawdź identyfikatory gotowych ról TimoTime: `GET /core/v1/roles?product=timotime`,
- nadaj rolę „Pracownik” albo „Kierownik” w wybranym zakresie (`ORGANIZATION` albo `UNIT`): `POST /core/v1/role-assignments`.

### Widok kierownika (Zespół)

Osoby z uprawnieniem `timotime.entries.read` (np. Kierownik oddziału albo Owner) widzą w przeglądarce zakładkę „Zespół” obok rejestracji własnego czasu pracy. Trasy `GET /api/v1/team/current` (kto teraz pracuje i kto jest dzisiaj nieobecny) oraz `GET /api/v1/team/entries?from&to` (wpisy i nieobecności z przedziału do 31 dni, w tym zmiany nocne) wyliczają zakres przez `scopeOf(snapshot, "timotime.entries.read")`:

- `ORGANIZATION`: wszyscy pracownicy firmy,
- `LIMITED`: pracownicy z rozwiniętego poddrzewa jednostek `scope.unitIds` pobierani z Core Directory (`listProductDirectoryUnitMembers` ze stronicowaniem `paginate`); nadania zakresu `RESOURCE` są na tym etapie pomijane,
- `NONE`: odmowa `403 PERMISSION_DENIED`.

Imiona i nazwiska potrzebnych pracowników serwer dociąga z Core Directory (`listProductDirectoryEmployees`, w paczkach po 100 identyfikatorów). Nieobecności z HiraHR wyświetlane są wyłącznie jako „Nieobecność” z zakresem dat (bez rodzaju nieobecności), zarówno w sekcji „Nieobecni dzisiaj”, jak i w wybranym okresie („Dzisiaj” / „Ten tydzień”). Widok zespołu nie obejmuje jeszcze aplikacji mobilnej.

### Raport „Obecność a czas na zadaniach” (K-10, ADR-0115)

Przykład: Jan, kierownik oddziału Kraków, otwiera raport za poprzedni tydzień. Anna była w pracy 40 godzin, a na zadaniach w KivoTasks zapisała 34 godziny; w piątek pracowała 8 godzin bez czasu na zadaniach. Serwer API:

- `GET /api/v1/time/task-time?from&to`: własne dzienne sumy czasu na zadaniach (do 31 dni, `timotime.entries.read_own`),
- `GET /api/v1/reports/reconciliation?period=2026-W51` albo `?period=2026-12`: raport za tydzień od poniedziałku albo miesiąc w strefie firmy, z uprawnieniem `timotime.reports.reconciliation` w zakresie jak widok zespołu. Dla każdej osoby czas pracy (`WORK`, `REMOTE`, `BUSINESS_TRIP`, bez `BREAK`, podzielony na dni), czas na zadaniach i różnica, a w dniach oznaczenia: praca bez czasu na zadaniach, zadania ponad czas pracy i nieobecność z HiraHR,
- `GET /api/v1/reports/reconciliation/{csv|xlsx|pdf}?period=…`: plik raportu (CSV dla polskiego Excela, Excel XLSX albo PDF A4 poziomo), wymaga też `timotime.reports.export` i zapisuje w dzienniku Core akcję `timotime.report.reconciliation_exported` (okres, format, rodzaj zakresu, liczba osób; bez danych z raportu),
- `GET`, `PUT` i `DELETE /api/v1/me/report-email`: e-mail z linkiem do raportu co tydzień w wybrany dzień albo co miesiąc w dniu 1–28, o 9:00 w strefie firmy, za poprzedni okres. Harmonogram (`apps/web/src/server/report-email.ts`, `TIMOTIME_REPORT_EMAILS_INTERVAL_MS`, domyślnie co 5 min, `0` wyłącza) sprawdza uprawnienie na świeżej migawce Core i wysyła przez powiadomienia Core w kategorii `timotime.reports` ze stałym `Idempotency-Key`; e-mail nie zawiera liczb ani nazwisk,
- `GET /api/v1/me` ma w `capabilities` także `hasTaskTime` (firma ma już sumy z KivoTasks), `viewReconciliation` i `exportReconciliation`.

W przeglądarce widok „Mój czas” pokazuje dzienną sumę czasu na zadaniach obok każdego dnia (gdy `hasTaskTime` jest włączone), a zakładka „Raport” (`#raporty`, skrót `g r`, link `/?period=<okres>#raporty`, widoczna przy `viewReconciliation` i `hasTaskTime`) pozwala przełączać tygodnie i miesiące, rozwijać dni osób z oznaczeniami oraz pobierać plik XLSX, PDF albo CSV. Ustawienia wyglądu oraz cotygodniowe lub comiesięczne e-maile z linkiem do raportu są zebrane w jednej zakładce „Ustawienia” (`#ustawienia`, skrót `g o`; sekcje `#ustawienia/wyglad` i `#ustawienia/e-mail-z-raportem`, stary adres `#wyglad` i skrót `g w` dalej otwierają wygląd).

### Miesiąc czasu pracy (K-11, ADR-0122)

Przykład: Anna zgłasza brakujący wpis z 12 listopada od 8:00 do 16:00. Jan, kierownik oddziału Kraków, przyjmuje poprawkę i w grudniu zatwierdza listopad całego oddziału. HiraHR dostaje dni i sumy każdej osoby. Serwer API:

- `GET /api/v1/time/months/2026-11`: własny miesiąc dzień po dniu (czas pracy, norma, nadgodziny, godziny nocne, dni wolne, nieobecności), wpisy i poprawki,
- `POST /api/v1/time/corrections` i `POST /api/v1/time/corrections/{id}/withdraw`: zgłoszenie i wycofanie poprawki własnego zakończonego wpisu, do 12 miesięcy wstecz,
- `GET /api/v1/team/months/2026-11` i `GET …/employees/{id}`: miesiąc osób w zakresie `timotime.entries.approve` z przeszkodami w zatwierdzeniu,
- `POST /api/v1/team/corrections/{id}/decision`: przyjęcie albo odrzucenie poprawki,
- `POST /api/v1/team/months/2026-11/approve`: zatwierdzenie jednej osoby albo wielu naraz; zamyka wpisy miesiąca,
- `POST …/employees/{id}/reopen`: ponowne otwarcie z powodem, który trafia do dziennika firmy w Core,
- `GET /api/v1/team/months/2026-11/{csv|xlsx|pdf}?rows=SUMMARY|DAYS`: pliki raportu dla firm bez HiraHR, wymagają też `timotime.reports.export`.

Zdarzenia do Core wychodzą ze skrzynki nadawczej, a ponawianie w tle ustawia `TIMOTIME_OUTBOX_INTERVAL_MS`. Zasady liczenia i zapisu: [`docs/agents/timesheets.md`](docs/agents/timesheets.md).

W przeglądarce widok „Miesiąc” (`#miesiac`, `#miesiac/zespol`, `#miesiac/zespol/<id>`, parametr `?month=2026-11`, skrót `g c`, widoczny przy `trackOwnTime` albo `viewTeamMonths`) pokazuje dni i sumy w strefie firmy, pozwala zgłaszać i wycofywać poprawki wpisów, rozpatrywać zgłoszenia zespołu, zatwierdzać miesiące pojedynczo lub partiami, ponownie je otwierać z powodem oraz pobierać pliki XLSX, PDF i CSV.

### Usunięcie danych osoby (K-26, ADR-0120)

Gdy firma usunie w Core dane osoby, TimoTime od razu usuwa jej notatki, ustawienia i sesje. Ewidencję czasu pracy trzyma przez 10 lat, a potem usuwa ją sam i zgłasza to Core. Szczegóły: [`docs/agents/person-removals.md`](docs/agents/person-removals.md).

### Dane całej firmy (K-26, ADR-0120)

Na zlecenie Core TimoTime pakuje czas pracy firmy do [eksportu](docs/agents/data-exports.md), a 30 dni po końcu umowy [usuwa wszystkie jej dane](docs/agents/data-deletions.md) i to potwierdza.

### Tryb wsparcia (ADR-0119)

Gdy Owner zgodzi się na dostęp serwisowy, operator Monorise ogląda w TimoTime zespół, miesiące i raport firmy. Niczego nie zmienia i nie pobiera plików, a każdy obejrzany widok trafia do dziennika firmy. Szczegóły: [`docs/agents/support-mode.md`](docs/agents/support-mode.md).

## Rejestracja uprawnień w MonoriseCore

TimoTime deklaruje w kodzie (`packages/contracts/src/permissions.ts`) swój manifest uprawnień (`TIMOTIME_PERMISSION_MANIFEST`) oraz gotowe role produktu (`TIMOTIME_ROLE_TEMPLATES`: Pracownik i Kierownik). Polecenie rejestracji pobiera w MonoriseCore token maszynowy OAuth 2.1 (`grant_type=client_credentials`, zakres `core:permissions.register`), po czym wysyła najpierw manifest na `PUT /core/v1/products/timotime/permissions`, a następnie szablony ról na `PUT /core/v1/products/timotime/role-templates`. Operacja jest idempotentna: ponowne uruchomienie bez zmian niczego nie modyfikuje.

Kiedy uruchamiać: lokalnie po `pnpm oauth:seed` i uruchomieniu MonoriseCore oraz po zmianie uprawnień albo gotowych ról w TimoTime. Po uruchomieniu wdrożeń TimoTime i Core (ADR-0097) to samo polecenie będzie wywoływał krok workflow przy wdrożeniu.

```bash
pnpm permissions:register
```

Wymagane zmienne środowiskowe (lokalnie z fallbackiem do `apps/web/.env.local`, który tworzy `pnpm setup:env`):

- `CORE_AUTH_URL`: adres serwera logowania MonoriseCore (np. `http://localhost:3100`),
- `CORE_API_URL`: adres Core API i odbiorca tokenu maszynowego (np. `http://localhost:3200`),
- `TIMOTIME_OAUTH_CLIENT_ID`: identyfikator poufnego klienta produktu (`timotime-web`),
- `TIMOTIME_OAUTH_CLIENT_SECRET`: sekret tego klienta (lokalnie z `pnpm oauth:seed` w MonoriseCore).

## Zgodność z kontraktem produktu

TimoTime jest sprawdzane wspólną biblioteką `@monorise-team/testing` (ADR-0046, ADR-0075) z atrapą MonoriseCore (`createFakeCore`) i opisem OpenAPI 3.1 generowanym z kodu (`apps/web/src/server/routes.ts`, `apps/web/src/server/openapi.ts`, schematy Zod z `@timotime/contracts`):

- **Obowiązek 1 (uwierzytelnienie i uprawnienia)**: `apps/web/test/contract.test.ts` (`defineProductContractTests`) sprawdza, że każda chroniona trasa `/api/v1/*` odrzuca brak tokenu oraz niepoprawne tokeny (`401 UNAUTHENTICATED`), a poprawny token bez uprawnienia kończy się `403 PERMISSION_DENIED` w kopercie błędu `{ data: null, meta: { requestId }, error }`.
- **Obowiązek 6 (dostęp firmy i konta do produktu)**: brak `Entitlement` firmy lub wyłączony `AppAccess` konta zwraca `403 PRODUCT_ACCESS_REQUIRED` na wszystkich trasach chronionych dostępem do produktu; trasa BFF `GET /api/v1/me` pozostaje dostępna, aby interfejs pokazał stan braku dostępu.
- **Obowiązek 7 (OpenAPI 3.1)**: plik [`openapi/timotime-api.json`](openapi/timotime-api.json) opisuje wszystkie trasy `/api/v1/*`, oba schematy uwierzytelnienia (`bearerAuth` i `sessionCookie`), wspólny schemat błędu `ApiErrorResponse` oraz zapytania zakresowe `entries` (`from`, `to`, do 31 dni, bez stronicowania kursorowego).
- **Separacja firm (RLS, ADR-0037)**: `apps/web/test/tenant-isolation.test.ts` (`checkTenantIsolation`) weryfikuje na testowej bazie PostgreSQL, że firma B nigdy nie odczyta wpisów firmy A przez `withUser` ani `withTeamScope`.

```bash
pnpm openapi                                                         # generuje openapi/timotime-api.json z kodu
pnpm openapi:check                                                   # sprawdza aktualność openapi/timotime-api.json
pnpm --filter @timotime/web exec vitest run test/contract.test.ts    # testy kontraktu produktu (bez bazy)
```

## Kontrole

```bash
pnpm check              # formatowanie, zgodność wersji, OpenAPI, lint, typy, testy (kontrakt, RLS i API), build (wymaga pnpm db:up)
pnpm openapi:check      # sprawdzenie aktualności openapi/timotime-api.json
pnpm test               # testy wszystkich paczek i aplikacji
```

## Kontener dla serwerów

Aplikacja działa na serwerach jako obraz kontenera (ADR-0125). Workflow `Containers` buduje go wspólnym przepisem z [Monorise-Team/.github](https://github.com/Monorise-Team/.github/tree/main/containers) i uruchamia z pustą bazą oraz atrapą Core. Ustawienia próby są w `apps/web/container.json`.

- Obraz nie zawiera adresów ani sekretów: serwer bierze je ze zmiennych środowiskowych. Nazwę, pod którą działa aplikacja, poznaje z `TIMOTIME_APP_URL`.
- Wymagane ustawienia wymienia `apps/web/src/server/required-settings.ts`. Gdy na serwerze któregoś brakuje, `/api/v1/health` zwraca błąd, a jego nazwa jest w logach. Nowe wymagane ustawienie dopisz tam i do `container.json`.
- Obraz `tools` służy do migracji (`pnpm --filter "./packages/db" run migrate:deploy`) i rejestracji uprawnień (`pnpm --filter "./apps/web" run permissions:register`).
- Na serwery testowe kod wchodzi tylko z gałęzi `preview` (ADR-0097): przy pull requeście wydania albo po `gh workflow run deploy-preview.yml`. Kroki opisuje [README organizacji](https://github.com/Monorise-Team/.github#wdrożenia-na-serwery-testowe).

## Wersje

Jedna wersja wszystkich części (ADR-0087): Release Please wylicza ją z commitów i aktualizuje `package.json` wszystkich aplikacji i paczek; Expo czyta ją z `apps/mobile/package.json`. `pnpm check:versions` odrzuca każdą rozbieżność.

Wspólne biblioteki `@monorise-team/*` mają w TimoTime zawsze jedną, dokładną wersję. Aktualizacja: Renovate (pull request co tydzień) albo ręcznie `pnpm shared:update` (`latest`, `dev` albo numer wersji).

Zasady pracy: [CONTRIBUTING.md organizacji](https://github.com/Monorise-Team/.github/blob/main/CONTRIBUTING.md).
