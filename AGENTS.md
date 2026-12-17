# AGENTS.md

<!-- BEGIN:monorise-shared (wstawione z Monorise-Team/.github, templates/agents/shared.md; zmieniaj wzorzec, nie ten blok) -->

## Wspólne zasady Monorise

Obowiązują każdego agenta AI (Claude, Gemini, ChatGPT i Codex, GitHub Copilot) i każdą osobę w repozytoriach Monorise-Team. Zasady tego repozytorium są pod tym blokiem i przy różnicy wygrywają.

### Właściciel projektu

- Decyzje podejmuje właściciel projektu (`matiqueue`). Agent proponuje, ale nie przyjmuje decyzji biznesowych, prawnych ani architektonicznych.
- Z właścicielem po polsku, prosto, neutralnie płciowo i na przykładach (firma Acme, pracownica Anna). Pytaj krótko i tylko o to, czego nie ustalisz sam.
- Rób sam, co się da. Właścicielowi zostaw hasła, klucze dostępu, 2FA, `sudo` i płatności, z instrukcją krok po kroku.
- Treść dla ludzi (dokumentacja, zgłoszenia, opisy pull requestów, interfejs) po polsku; kod i commity po angielsku.

### Proces na GitHubie

1. Najpierw zgłoszenie z formularza (`.github/ISSUE_TEMPLATE/`), po polsku. Bez zgłoszenia nie ma gałęzi. Pytania, pomysły i propozycje przed decyzją: Discussions organizacji (np. „Architektura (RFC)”).
2. Gałąź `flow/<typ>/<numer>-<opis>` od gałęzi integracyjnej (`dev`, a w repozytoriach bez produkcji `main`): `gh issue develop <numer> --base <gałąź integracyjna> --name <gałąź>`. Numer z zerami do trzech cyfr, opis po angielsku z myślnikami. Typy: `feature`, `bugfix`, `refactor`, `perf`, `chore`, `docs`, `security`, `spike`, `test`; pilna poprawka `flow/hotfix/<numer>-<opis>` od `prod`. Nigdy `claude/*` ani innych nazw.
3. Commity w Conventional Commits po angielsku: nagłówek do 72 znaków, treść do 100. Nigdy `--no-verify`.
4. Pull request z szablonu, po polsku, z `Closes #<numer>` i sekcją „Dla użytkowników” (PL i EN), po przejściu kontroli repozytorium.
5. Scalanie zwykłym merge commitem po zielonym CI. Logowanie, uprawnienia, struktura bazy i dostęp do skrzynek: dopiero po zgodzie właściciela.
6. Wydanie: pull request `dev` → `prod`; Release Please liczy wersję, tworzy tag i opis wydania. Wersji nie zmieniamy ręcznie. Wdrożenia: produkcja z `prod`, podgląd tylko z gałęzi `preview` (ADR-0097).
7. Karta na tablicy „Monorise”: 🛠️ In Progress przy gałęzi, 👀 Code Review przy pull requeście.
8. Ważne pull requesty (bezpieczeństwo, logowanie, uprawnienia, baza, skrzynki, wspólne workflow i skrypty, utrzymanie i większe zmiany kodu) po zielonym CI dostają przegląd Copilota: `gh pr edit <numer> --add-reviewer "@copilot"`. Jego uwagi poprawiasz albo odpowiadasz na nie przed scaleniem.

Szczegóły: [zasady współpracy](https://github.com/Monorise-Team/.github/blob/main/CONTRIBUTING.md).

### Zanim uznasz zadanie za gotowe

- README (repozytorium i zmienionej paczki) oraz część o repozytorium w `AGENTS.md` opisują nowy stan.
- Zgłoszenie ma typ, pola (`Priority`, `Effort`, `Start date`, `Target date`), relacje, milestone, kartę, gałąź rozwojową i etykiety `area:` (nowy obszar dopisz w `labels/repos.json` w Monorise-Team/.github); pull request ma `area:`, milestone i `Closes #<numer>`. Etykiet `type:`, `prio:` i `meta:` nie używamy; braki uzupełnia `node scripts/repo-setup.mjs meta` w Monorise-Team/.github.
- Opis, strona i tematy repozytorium na GitHubie zgadzają się z `labels/repos.json` w Monorise-Team/.github.
- Zmiana decyzji, stanu budowy albo otwartych spraw: osobne zgłoszenie i pull request w MonoriseDocumentation.
- Nowa trwała zasada albo zmiana kierunku trafia do wzorca tych zasad. Nie zostawiaj wiedzy tylko w rozmowie.

### Bezpieczeństwo i decyzje

- Żadnych sekretów, haseł, tokenów ani danych osobowych w kodzie, logach, zgłoszeniach i opisach. Do testów konta w domenach `.test`.
- Bez force push, `git reset --hard`, `git clean`, przepisywania historii i usuwania `dev`, `prod` i `main`. Nie usuwaj plików spoza zadania.
- Podatność, którą da się wykorzystać, zgłoś prywatnie według `SECURITY.md`.
- Decyzje są w ADR-ach w MonoriseDocumentation; zmiana decyzji to nowy ADR po zgodzie właściciela. Niczego nie wymyślaj: modeli danych, endpointów, zdarzeń, usług ani zależności.
- Stałe ustalenia: pnpm i Turborepo, jedna wersja paczek `@monorise-team/*`, wygląd, ikony i tapety tylko z `@monorise-team/ui` i tokenów (źródło zasobów: MonoriseAssets, ADR-0113), API `{ data, meta, error }`, firma z tokenu albo sesji i dane firm przez RLS, PostgreSQL z Prismą.
- Paczki `@monorise-team/*` są prywatne w GitHub Packages. Przed `pnpm install` ustaw `GITHUB_PACKAGES_TOKEN` (lokalnie `$(gh auth token)`); repozytorium, które korzysta z paczki, potrzebuje do niej dostępu („Manage Actions access”). Paczki z zewnątrz instalujemy dopiero 3 dni po publikacji.

### Agenci AI

- Claude jest tech leadem: architektura, podział pracy, przegląd i integracja. Gemini (przez Relay Bridge), ChatGPT i Codex oraz GitHub Copilot dostają dobrze określone zadania.
- Agent wykonawczy pracuje na gałęzi z zadania, uruchamia kontrole, commituje, otwiera najwyżej szkic pull requestu i raportuje. Nie scala, nie wypycha na `dev`, `prod` ani `main`, nie zmienia architektury i nie zleca pracy dalej.
- Dla Claude: Use the relay-bridge skill: delegate well-defined work to Gemini, review it, integrate it yourself. Najpierw zgłoszenie; gałąź zakłada samo zlecenie (`branch`, `base_ref`), więc bez `gh issue develop`; `push` i `open_pull_request` włączone; `working_directory` to katalog główny repozytorium. Przed scaleniem przejrzyj diff, uruchom kontrole, sprawdź `review_checklist` i `report_mismatches`, potem `cleanup_task_worktree`. Bez sekretów i danych klientów w zleceniu.

### Nowe repozytorium (np. TimoTime)

Nazwę i przeznaczenie ustala właściciel. Potem: wpis w `labels/repos.json` w Monorise-Team/.github, `scripts/repo-setup.mjs` z poleceniami `labels`, `sync`, `about` i `protect`, część o repozytorium w `AGENTS.md`, README, dostęp do paczek i Renovate, wpis w MonoriseDocumentation. Wzór: produkt jak AvenMail, biblioteki jak MonoriseShared.

### Kierunek

Gotowe biblioteki: `config`, `tokens`, `ui`, `auth` (ADR-0098), `permissions`, `events`, `sdk` i `testing`. Zasoby graficzne (ikony i znaki produktów i marki, tapety sześciu motywów, dalej banery) mają jedno źródło w publicznym MonoriseAssets (ADR-0113, podgląd <https://monorise-team.github.io/monorise-assets/>); `ui` codziennie je synchronizuje (`ProductIcon`, `MonoriseMark`, favikony, `WALLPAPER_URLS`), a każdy produkt startuje we własnym motywie z `productThemes` (AvenMail Moonlight, TimoTime Gold, KivoTasks Ruby, HiraHR Amethyst, FynraFinance Emerald; Portal i Core Mono). Core (`/core/v1`, OpenAPI z kodu) ma strukturę firmy, role z zakresem, zaproszenia z kolejką e-maili, dostęp do aplikacji, migawkę uprawnień, dziennik, kanał zdarzeń z pełnym katalogiem zdarzeń Core, zdarzeniami produktów i wpisami audytu z produktów (ADR-0100, ADR-0105), `Idempotency-Key`, edycję i wyłączanie kont, dane firmy i domeny (ADR-0101), reset hasła, powiadomienia (ADR-0048) oraz wymiar pracy i strefę czasową firmy. MonorisePortal (panel firmy) i TimoTime (próba integracji z Core, przypomnienia według wymiaru pracy) korzystają z tych bibliotek i wyglądu `ui`. KivoTasks (zadania i projekty wzorem Linear, ADR-0103) ma etapy 0–3: szkielet; zespoły, zadania, wyszukiwanie, lista, tablica, karta zadania i ⌘K; komentarze ze wzmiankami, historia, obserwujący, skrzynka i załączniki w magazynie zgodnym z S3; projekty z kamieniami i osią czasu, cykle, triage (ADR-0108), zapisane widoki i goście w projekcie (ADR-0109: zakres `RESOURCE`, widoczni i odbierani w Portalu), a z etapu 4 grupowanie listy, szablony, archiwum zadań oraz inicjatywy z mapą drogową (oś czasu według inicjatyw), terminy reakcji SLA (reguły zespołu według priorytetu w godzinach albo dniach roboczych z kalendarza firmy, ostrzeżenia i przekroczenia w skrzynce) i statystyki (zakładka zespołu z tempem tygodniowym, czasem realizacji i podziałem otwartych zadań, przebieg cyklu i projektu w czasie; wykresy `BarList`, `LineChart` i `StatTile` w `ui`) oraz import z CSV i Jiry (zakładka „Import” w ustawieniach zespołu: podgląd z dopasowaniem kolumn, statusów i osób po imieniu i nazwisku, import bez powiadomień i SLA, cofnięcie całego importu) oraz integracja z GitHubem (ADR-0112: aplikacja GitHub tylko do odczytu pull requestów, osobna na środowisko, lokalnie `pnpm github:app` i `pnpm github:relay` przez smee.io; „Połącz z GitHubem” na stronie „Integracje” z uprawnieniem `kivotasks.integrations.manage` tylko w zakresie całej firmy i sprawdzeniem dostępu osoby w GitHubie, „Odłącz” odinstalowuje aplikację; podpisany webhook, pull requesty przy zadaniach po identyfikatorze w gałęzi, tytule i opisie oraz ręcznie po adresie, automatyczne statusy zespołu tylko do przodu) oraz integracja ze Slackiem (ADR-0114, części 4h-1 i 4h-2: „Połącz ze Slackiem” na stronie „Integracje” z tym samym uprawnieniem, przestrzeń tylko dla jednej firmy, token aplikacji zaszyfrowany z wymianą kluczy; konto osoby łączone prywatnym linkiem ważnym 10 minut i potwierdzane na stronie `/slack`, bez dopasowania po e-mailu; zadania z wiadomości i `/kivotasks` na świeżych uprawnieniach połączonej osoby; powiadomienia zespołu na jednym kanale przez kolejkę w bazie, bez opisu i nigdy na kanałach współdzielonych z inną firmą; podgląd linków tylko dla połączonych osób z dostępem do zadania; lokalnie testowa aplikacja Slack z manifestu (`pnpm slack:app`) i przekaźnik Socket Mode (`pnpm slack:relay`) z lokalnym adresem HTTPS powrotu z autoryzacji, w testach atrapa API przez `SLACK_API_URL`). HiraHR (kadry wzorem Personio i polskiego prawa pracy, ADR-0104) ma etap 0 (szkielet: logowanie, uprawnienia `hirahr.*` z danymi wrażliwymi tylko w zakresie całej firmy, powłoka), etap 1 (kartoteka: dane osobowe, umowy z historią, stanowiska, dane wrażliwe szyfrowane AES-256-GCM z dziennikiem dostępu, widoczność z katalogu Core), etap 2 (urlopy: salda 20/26 dni z etatu, wnioski w dniach pracy z wymiaru Core i polskich świąt, akceptacja kierownika, wpisy kadr, zwolnienia lekarskie tylko dla kadr firmy, kalendarz zespołu, e-maile o wnioskach przez Core w kategorii `hirahr.leave`) i etap 3 (akta osobowe w częściach A–E: pliki szyfrowane w aplikacji w magazynie zgodnym z S3, lokalnie MinIO, dostęp `documents.*` w zasięgu, dziennik akt, termin przechowywania z art. 94 pkt 9b KP). Podstawy HiraHR są gotowe. Gotowe integracje (`Plans/integrations/analiza.md`): nieobecności z HiraHR w TimoTime i KivoTasks (K-05), wspólny kalendarz dni wolnych firmy w Core (święta ustawowe i dni wolne ustawiane w Portalu; HiraHR liczy z niego urlopy, TimoTime przypomnienia, KivoTasks pokazuje dni wolne przy terminach; ADR-0107), zespoły KivoTasks śledzą strukturę firmy (K-12) i zmiany kadrowe z HiraHR w Core: umowy, zatrudnianie nowej osoby i nazwy stanowisk (K-06, ADR-0106: zakres `core:employees.sync` tylko dla HiraHR, konto zostaje w Portalu) oraz czas pracy na zadaniach w KivoTasks z raportem „Obecność a czas na zadaniach” w TimoTime (K-09 i K-10, ADR-0115: dzienne sumy osób przez kanał zdarzeń Core). FynraFinance (finanse firmy wzorem Pleo i Spendesk, ADR-0111) ma etap 0 (logowanie, uprawnienia `fynrafinance.*` z ustawieniami tylko w zakresie całej firmy, powłoka; port 3700, baza 5438), etap 1 (wydatki: dokument w magazynie zgodnym z S3, kwoty w groszach z VAT, waluty z kursem średnim NBP albo ręcznym, jednostki Core jako MPK, kategorie, akceptacja kierownika z powodem odrzucenia, rozliczenie przez księgowość, e-maile przez Core w kategorii `fynrafinance.expenses`), etap 2 (przychody z dokumentami i kategoriami bez akceptacji, budżety jednostek na miesiąc, kwartał albo rok, ogólne albo na kategorię, z planem i wykonaniem netto w złotych, ostrzeżenia przy 80% i 100% w skrzynce i e-mailem w kategorii `fynrafinance.budgets`, wpływ wydatku na budżety przed akceptacją) i etap 3 (raport przychodów, kosztów i wyniku jednostek z poddrzewem za miesiąc, kwartał albo rok, według kategorii i miesięcy, z plikiem CSV, `reports.read`; eksport miesiąca dla biura rachunkowego w ZIP z plikami CSV dla polskiego Excela i dokumentami, `entries.manage`, z wpisem w dzienniku Core; termin przechowywania dokumentu do 31 grudnia szóstego roku po roku dokumentu). Podstawy FynraFinance są gotowe. Dalej: według wyboru właściciela kolejne pozycje analizy integracji (`K-14` e-maile o wzmiankach i terminach przez Core). AvenMail czeka (jego warstwa platformy jest już podłączona do Core).

### Utrzymanie tych zasad

Ten blok, `GEMINI.md`, `.github/copilot-instructions.md` i `sync-shared.yml` powstają z `templates/agents/` w Monorise-Team/.github; zmieniaj je tylko tam. Codzienna synchronizacja sama dodaje, zmienia i usuwa je w repozytoriach. Tech lead aktualizuje „Kierunek” po każdym większym kroku.

Pod tym blokiem w `AGENTS.md` trzymaj tylko zasady repozytorium i linki; szczegóły (opisy modułów, funkcje bazy, polecenia, przykłady) przenoś do `docs/agents/<temat>.md` i linkuj z `AGENTS.md`. Limit `AGENTS.md` w Antigravity to 24 000 bajtów UTF-8 (ostrzeżenie powyżej 20 000).

<!-- END:monorise-shared -->

Instrukcje dla agentów AI (i ludzi) pracujących w repozytorium TimoTime.

## Czym jest TimoTime

Ewidencja czasu pracy Monorise w przeglądarce i na telefonie (ADR-0095). Logowanie kontem Monorise przez MonoriseCore (`@monorise-team/auth`), baza PostgreSQL z Prismą i RLS (ADR-0096). Przestrzeń robocza pnpm z Turborepo. Decyzje są w repozytorium MonoriseDocumentation.

| Gdzie                | Co                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web`           | Next.js (port 3300): `time.` (strona produktu, API `/api/v1`) i `timo-time.` (aplikacja); routing w `src/proxy.ts`, serwer w `src/server/` |
| `apps/mobile`        | Expo (iOS, Android); własne ekrany, tokeny z `@monorise-team/tokens`, tokeny w `expo-secure-store`                                         |
| `packages/contracts` | schematy zod, typy API, manifest uprawnień (`definePermissions`) i gotowe role (`TIMOTIME_ROLE_TEMPLATES`)                                 |
| `packages/client`    | typowany klient API (ciasteczko w przeglądarce, token na telefonie) i `createAppSession`                                                   |
| `packages/db`        | baza `timo_time`: schemat Prisma, migracje z RLS i indeksem jednego otwartego wpisu, `withUser`, `withTeamScope` i `withEventSync`         |

## Zasady kodu

1. **Osoba, pracownik i firma tylko z tokenu albo sesji** (`requireUser` w `apps/web/src/server/auth.ts`), nigdy z treści żądania ani adresu (ADR-0037). TimoTime nie ma własnych kont.
2. **Dane osób i firm tylko przez `withUser`, `withTeamScope` i `withEventSync`** z `@timotime/db`: `withUser` ustawia `app.organization_id` i `app.account_id` (własne wpisy, odczyt i zapis), `withTeamScope` dodaje zakres odczytu zespołu (`app.team_scope` / `app.team_employee_ids`, tylko `SELECT` dla `time_entries` i `employee_absences`), a `withEventSync` / `applyEventSyncScope` służy wyłącznie odbiorcy zdarzeń do zapisu i usuwania nieobecności z HiraHR (`app.event_sync = 'on'`) w obrębie jednej firmy (także dzienne sumy czasu na zadaniach z KivoTasks w `task_time_daily_totals`, ADR-0115). `withReportScheduler` służy wyłącznie harmonogramowi e-maili z raportem (`app.report_scheduler = 'true'`, odczyt ustawień `report_email_subscriptions` i zapis okresu ostatniej wysyłki). Każda nowa tabela z danymi osób albo firm dostaje w migracji RLS (`ENABLE` + `FORCE`) i test izolacji.
3. **API** w formacie `{ data, meta, error }` ze stałymi kodami błędów (`packages/contracts`, w tym `PRODUCT_ACCESS_REQUIRED` dla braku dostępu do produktu i `PERMISSION_DENIED` dla braku uprawnienia); każda trasa przez `route()` z `apps/web/src/server/api.ts` i opisana w katalogu `apps/web/src/server/routes.ts` (`openapi/timotime-api.json` generowany przez `pnpm openapi`, weryfikowany w `pnpm openapi:check`).
4. **Komunikacja z MonoriseCore tylko przez `@monorise-team/sdk`** (`apps/web/src/server/core.ts`, w tym klient maszynowy z tokenem z `apps/web/src/server/core-machine.ts`), bez ręcznego `fetch` do Core API (wyjątek: rejestracja uprawnień i ról w `apps/web/src/server/core-registration.ts`). W testach używaj `createFakeCore`, `defineProductContractTests` i `checkTenantIsolation` z `@monorise-team/testing`.
5. **Uprawnienia i gotowe role deklarowane w kodzie** w `packages/contracts/src/permissions.ts` (`definePermissions("timotime", ...)` i `TIMOTIME_ROLE_TEMPLATES`), rejestrowane w Core przez `pnpm permissions:register`. Sprawdzanie wyłącznie w `apps/web/src/server/permissions.ts` przez `createPermissionCache`, `can()` i `scopeOf()` z `@monorise-team/permissions` na migawce z Core (`authz_rev` z tokenu).
6. **Wygląd** tylko z `@monorise-team/ui` i tokenów `@monorise-team/tokens` (ADR-0091), bez kolorów wpisywanych na sztywno.
7. **Jedna wersja**: po zmianie zależności `@monorise-team/*` używaj `pnpm shared:update`; `pnpm check:versions` musi przechodzić.
8. **Teksty interfejsu** po polsku, bez półpauz i myślników jako separatorów zdań.

## Wyjątki i zasady tego repozytorium

- `pnpm check` wymaga uruchomionej lokalnej bazy PostgreSQL (`pnpm db:up && pnpm db:migrate`).
- Zmiany w logowaniu, uprawnieniach i strukturze bazy scalane są dopiero po zgodzie właściciela projektu.
- Token maszynowy serwera (`timotime-web`, `apps/web/src/server/core-machine.ts`) korzysta z zakresów `core:permissions.read core:directory.read core:events.read core:notifications.send core:audit.write`.
- Odbiorca kanału zdarzeń Core (`apps/web/src/server/event-feed.ts`) obsługuje `organization.permissions.changed`, `organization.calendar.updated` (ADR-0107, unieważnia cache kalendarza w `apps/web/src/server/company-calendar.ts`) oraz `hirahr.absence.approved` / `hirahr.absence.cancelled` (K-05, ADR-0105) z tombstonem wersji w `event_resource_versions`; TimoTime nie przechowuje ani nie pokazuje rodzaju nieobecności (tylko „Nieobecność”). Obsługuje też `kivotasks.time_log.daily_total_changed` (K-10, ADR-0115): dzienne sumy czasu na zadaniach z wersją w tym samym wierszu `task_time_daily_totals`.
- Raport „Obecność a czas na zadaniach” (`apps/web/src/server/reconciliation.ts`, czyste reguły w `reconciliation-rules.ts`), plik CSV z wpisem w dzienniku Core (`audit-log.ts`) i e-maile z linkiem do raportu (`report-email.ts`, kategoria `timotime.reports`, `TIMOTIME_REPORT_EMAILS_INTERVAL_MS`); opis w README.
- Zadanie w tle wysyłające przypomnienia e-mail (`timotime.reminders`, `TIMOTIME_REMINDERS_INTERVAL_MS`, domyślnie co 5 min) startuje w `apps/web/src/instrumentation.ts`; szczegóły w [docs/agents/reminders.md](docs/agents/reminders.md).

## Polecenia

```bash
pnpm install && pnpm setup:env && pnpm db:up && pnpm db:migrate
pnpm permissions:register # rejestracja manifestu uprawnień i gotowych ról w MonoriseCore
pnpm openapi             # generowanie openapi/timotime-api.json z kodu (`pnpm openapi:check` w CI)
pnpm dev                 # time.localhost:3300 i timo-time.localhost:3300 (logowanie: MonoriseCore na localhost:3100)
pnpm dev:mobile          # Expo (łączy się z http://127.0.0.1:3300)
pnpm check               # obowiązkowo przed pull requestem (wymaga pnpm db:up)
pnpm test
```
