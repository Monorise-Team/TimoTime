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
- Stałe ustalenia: pnpm i Turborepo, jedna wersja paczek `@monorise-team/*`, wygląd, ikony i tapety tylko z `@monorise-team/ui` i tokenów (źródło zasobów: MonoriseAssets, ADR-0113), aplikacje na telefon (AvenMail, TimoTime, KivoTasks) w React Native (Expo) na iPhone'a i Androida, z wyglądem wersji webowej z `@monorise-team/mobile`, API `{ data, meta, error }`, firma z tokenu albo sesji i dane firm przez RLS, PostgreSQL z Prismą.
- Paczki `@monorise-team/*` są prywatne w GitHub Packages. Przed `pnpm install` ustaw `GITHUB_PACKAGES_TOKEN` (lokalnie `$(gh auth token)`); repozytorium, które korzysta z paczki, potrzebuje do niej dostępu („Manage Actions access”). Paczki z zewnątrz instalujemy dopiero 3 dni po publikacji.

### Agenci AI

- Claude jest tech leadem: architektura, podział pracy, przegląd i integracja. Gemini (przez Relay Bridge), ChatGPT i Codex oraz GitHub Copilot dostają dobrze określone zadania.
- Agent wykonawczy pracuje na gałęzi z zadania, uruchamia kontrole, commituje, otwiera najwyżej szkic pull requestu i raportuje. Nie scala, nie wypycha na `dev`, `prod` ani `main`, nie zmienia architektury i nie zleca pracy dalej.
- Dla Claude: Use the relay-bridge skill: delegate well-defined work to Gemini, review it, integrate it yourself. Najpierw zgłoszenie; gałąź zakłada samo zlecenie (`branch`, `base_ref`), więc bez `gh issue develop`; `push` i `open_pull_request` włączone; `working_directory` to katalog główny repozytorium. Przed scaleniem przejrzyj diff, uruchom kontrole, sprawdź `review_checklist` i `report_mismatches`, potem `cleanup_task_worktree`. Bez sekretów i danych klientów w zleceniu.

### Nowe repozytorium (np. TimoTime)

Nazwę i przeznaczenie ustala właściciel. Potem: wpis w `labels/repos.json` w Monorise-Team/.github, `scripts/repo-setup.mjs` z poleceniami `labels`, `sync`, `about` i `protect`, część o repozytorium w `AGENTS.md`, README, dostęp do paczek i Renovate, wpis w MonoriseDocumentation. Wzór: produkt jak AvenMail, biblioteki jak MonoriseShared.

### Kierunek

Gotowe biblioteki: `config`, `tokens`, `ui`, `mobile` (ADR-0124), `auth` (ADR-0098), `permissions`, `events`, `sdk` i `testing`. Zasoby graficzne `ui` codziennie synchronizuje z MonoriseAssets (ADR-0113), a każdy produkt startuje we własnym motywie z `productThemes` (AvenMail Moonlight, TimoTime Gold, KivoTasks Ruby, HiraHR Amethyst, FynraFinance Emerald; Portal i Core Mono). Core (`/core/v1`, OpenAPI z kodu) ma strukturę firmy, role z zakresem, zaproszenia, dostęp do aplikacji, migawkę uprawnień, dziennik, kanał zdarzeń z katalogiem zdarzeń Core i produktów oraz audytem z produktów (ADR-0100, ADR-0105), `Idempotency-Key`, konta, dane i domeny firmy (ADR-0101), reset hasła, MFA (aplikacja z kodami, klucze dostępu, kody zapasowe; wymagane od Ownera, przy uprawnieniach zmieniających Core i z `mfa: true` w produktach albo od całej firmy, pole `mfa` w tokenach, ADR-0117), powiadomienia e-mail z kategoriami produktów (ADR-0048), wymiar pracy, strefę czasową i kalendarz dni wolnych firmy (ADR-0107). Z tych bibliotek korzystają MonorisePortal (panel firmy), MonoriseAdmin (panel operatorów Monorise: `/core/admin/v1`, osobne logowanie tylko kluczem dostępu, ADR-0025) i TimoTime (czas pracy z przypomnieniami). Na serwerach wszystko działa w kontenerach na AWS (ADR-0125): produkty, Portal i Admin budują obraz ze wspólnego przepisu `containers/` w Monorise-Team/.github, a nowe wymagane ustawienie serwera dopisz do `required-settings.ts`, `container.json` i MonoriseInfrastructure (OpenTofu, serwery testowe na żądanie).

Produkty (szczegóły w kartach w MonoriseDocumentation i w `docs/agents/` repozytoriów): KivoTasks (zadania i projekty wzorem Linear, ADR-0103) ma etapy 0–3 (zadania, projekty, cykle, triage z ADR-0108, zapisane widoki, goście z ADR-0109) i z etapu 4 grupowanie, szablony, archiwum, inicjatywy z mapą drogową, SLA w dniach roboczych, statystyki, import z CSV i Jiry oraz integracje z GitHubem (ADR-0112) i Slackiem (ADR-0114), obie z uprawnieniem `kivotasks.integrations.manage` tylko w zakresie całej firmy. HiraHR (kadry, ADR-0104) ma podstawy: kartotekę z danymi wrażliwymi szyfrowanymi AES-256-GCM i dostępnymi tylko w zakresie całej firmy, urlopy z saldami i akceptacją oraz akta osobowe w częściach A–E. FynraFinance (finanse firmy, ADR-0111) ma podstawy: wydatki z akceptacją i rozliczeniem, przychody, budżety jednostek z ostrzeżeniami, raport wyniku i eksport miesiąca dla biura rachunkowego; ustawienia tylko w zakresie całej firmy.

Gotowe integracje (`Plans/integrations/analiza.md`): nieobecności z HiraHR w TimoTime i KivoTasks (K-05), wspólny kalendarz dni wolnych w Core (ADR-0107), zespoły KivoTasks według struktury firmy (K-12), zmiany kadrowe z HiraHR w Core (K-06, ADR-0106, `core:employees.sync` tylko dla HiraHR), czas pracy na zadaniach w KivoTasks z porównaniem w TimoTime (K-09 i K-10, ADR-0115), e-maile z KivoTasks (K-14), kilka kont w jednej przeglądarce z „Przełącz konto” (K-01, ADR-0116, najwyżej 5), zaproszenie jednym krokiem i przełącznik aplikacji `AppSwitcher` (K-23, ADR-0118), listy przyjęć i odejść w KivoTasks (K-07, ADR-0123: daty z umów w HiraHR przez `hirahr.employment.*`, bez HiraHR ze zdarzeń Core), zatwierdzanie miesiąca w TimoTime z ewidencją czasu pracy w HiraHR (K-11, ADR-0122: zamkniętego miesiąca pilnuje baza, `timotime.timesheet.*` z rosnącą wersją), wspólny limit miejsca na pliki firmy (K-22, ADR-0121: `createStorageLimit` z `sdk`, blokada tylko nowych plików), faktury za Monorise z numerem KSeF (K-20, ADR-0127: operator dodaje XML, UPO i PDF w MonoriseAdmin, firma ma „Rozliczenia” w Portalu z rolą „Rozliczenia”, FynraFinance robi z nich wydatki; dodana faktura się nie zmienia, błąd poprawia korekta), koszty pracy i rentowność projektów (K-19, ADR-0128: HiraHR po kliknięciu przekazuje FynraFinance tylko sumy od trzech osób, zdarzeniem skierowanym, które w `events` ma stałych odbiorców; pensje osób nie wychodzą z HiraHR) oraz eksport danych firmy, usunięcie danych osoby i usunięcie firmy 30 dni po końcu umowy (K-26, ADR-0120: zlecenia i potwierdzenia w Core, `createDataExports`, `createPersonRemovals` i `createDataDeletions` z `sdk`; nową tabelę produktu dopisz do eksportu i usuwania, a jej polityki RLS zaczynaj od warunku firmy, bo inaczej baza nie używa indeksów; pilnują tego testy). HiraHR, FynraFinance i KivoTasks oznaczają wrażliwe uprawnienia `mfa: true` (K-02). Aplikacje mają jedno miejsce „Ustawienia” w stopce paska (`SettingsLayout`, „Wygląd” pierwszy, sekcje firmy z uprawnieniem); nowe ustawienia dodawaj tam, zasady są w kontrakcie produktu. Dostęp serwisowy (K-24, ADR-0119): Owner daje w Portalu czasową zgodę na wybrane aplikacje, a operator ogląda je z MonoriseAdmin w trybie wsparcia, tylko do odczytu. Odczyty dla operatora oznacz `support: true` (nigdy dane wrażliwe ani razem z `mfa: true`), a przy nowej trasie produktu sprawdź listę tras trybu wsparcia. Na telefonie działają KivoTasks z push (K-21, ADR-0124), AvenMail (zakres jak w przeglądarce) i logowanie kodem QR z komputera (K-03, ADR-0126); została próba na prawdziwych telefonach. Lista integracji jest skończona, następne są serwery testowe na AWS (ADR-0125).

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
| `apps/mobile`        | Expo (iOS, Android); własne ekrany, a logowanie, sejf, motyw i elementy z `@monorise-team/mobile`                                          |
| `packages/contracts` | schematy zod, typy API, manifest uprawnień (`definePermissions`) i gotowe role (`TIMOTIME_ROLE_TEMPLATES`)                                 |
| `packages/client`    | typowany klient API (ciasteczko w przeglądarce, token na telefonie)                                                                        |
| `packages/db`        | baza `timo_time`: schemat Prisma, migracje z RLS i indeksem jednego otwartego wpisu, `withUser`, `withTeamScope` i `withEventSync`         |

## Zasady kodu

1. **Osoba, pracownik i firma tylko z tokenu albo sesji** (`requireUser` w `apps/web/src/server/auth.ts`), nigdy z treści żądania ani adresu (ADR-0037). TimoTime nie ma własnych kont.
2. **Dane osób i firm tylko przez `withUser`, `withTeamScope` i `withEventSync`** z `@timotime/db`: `withUser` ustawia `app.organization_id` i `app.account_id` (własne wpisy, odczyt i zapis), `withTeamScope` dodaje zakres odczytu zespołu (`app.team_scope` / `app.team_employee_ids`, tylko `SELECT` dla `time_entries` i `employee_absences`), a `withEventSync` / `applyEventSyncScope` służy wyłącznie odbiorcy zdarzeń do zapisu i usuwania nieobecności z HiraHR (`app.event_sync = 'on'`) w obrębie jednej firmy (także dzienne sumy czasu na zadaniach z KivoTasks w `task_time_daily_totals`, ADR-0115). `withReportScheduler` służy wyłącznie harmonogramowi e-maili z raportem (`app.report_scheduler = 'true'`, odczyt ustawień `report_email_subscriptions` i zapis okresu ostatniej wysyłki). Każda nowa tabela z danymi osób albo firm dostaje w migracji RLS (`ENABLE` + `FORCE`) i test izolacji. Poprawki, zatwierdzone miesiące i skrzynka nadawcza (K-11) mają własne ścieżki zapisu: `withCorrectionDecision`, `withTimesheetApproval` i `withOutboxWorker`, opisane w `docs/agents/timesheets.md`.
3. **API** w formacie `{ data, meta, error }` ze stałymi kodami błędów (`packages/contracts`, w tym `PRODUCT_ACCESS_REQUIRED` dla braku dostępu do produktu i `PERMISSION_DENIED` dla braku uprawnienia); każda trasa przez `route()` z `apps/web/src/server/api.ts` i opisana w katalogu `apps/web/src/server/routes.ts` (`openapi/timotime-api.json` generowany przez `pnpm openapi`, weryfikowany w `pnpm openapi:check`).
4. **Komunikacja z MonoriseCore tylko przez `@monorise-team/sdk`** (`apps/web/src/server/core.ts`, w tym klient maszynowy z tokenem z `apps/web/src/server/core-machine.ts`), bez ręcznego `fetch` do Core API (wyjątek: rejestracja uprawnień i ról w `apps/web/src/server/core-registration.ts`). W testach używaj `createFakeCore`, `defineProductContractTests` i `checkTenantIsolation` z `@monorise-team/testing`.
5. **Uprawnienia i gotowe role deklarowane w kodzie** w `packages/contracts/src/permissions.ts` (`definePermissions("timotime", ...)` i `TIMOTIME_ROLE_TEMPLATES`), rejestrowane w Core przez `pnpm permissions:register`. Sprawdzanie wyłącznie w `apps/web/src/server/permissions.ts` przez `createPermissionCache`, `can()` i `scopeOf()` z `@monorise-team/permissions` na migawce z Core (`authz_rev` z tokenu).
6. **Wygląd** tylko z `@monorise-team/ui` i tokenów `@monorise-team/tokens` (ADR-0091), bez kolorów wpisywanych na sztywno.
7. **Jedna wersja**: po zmianie zależności `@monorise-team/*` używaj `pnpm shared:update`; `pnpm check:versions` musi przechodzić.
8. **Teksty interfejsu** po polsku, bez półpauz i myślników jako separatorów zdań.

## Wyjątki i zasady tego repozytorium

- `pnpm check` wymaga uruchomionej lokalnej bazy PostgreSQL (`pnpm db:up && pnpm db:migrate`).
- Zmiany w logowaniu, uprawnieniach i strukturze bazy scalane są dopiero po zgodzie właściciela projektu.
- Token maszynowy serwera (`timotime-web`, `apps/web/src/server/core-machine.ts`) korzysta z zakresów `core:permissions.read core:directory.read core:events.read core:events.publish core:notifications.send core:audit.write`; osobny token ma `core:data_requests.write`.
- Odbiorca kanału zdarzeń Core (`apps/web/src/server/event-feed.ts`) obsługuje `organization.permissions.changed`, `organization.calendar.updated` (ADR-0107, unieważnia cache kalendarza w `apps/web/src/server/company-calendar.ts`) oraz `hirahr.absence.approved` / `hirahr.absence.cancelled` (K-05, ADR-0105) z tombstonem wersji w `event_resource_versions`; TimoTime nie przechowuje ani nie pokazuje rodzaju nieobecności (tylko „Nieobecność”). Obsługuje też `kivotasks.time_log.daily_total_changed` (K-10, ADR-0115): dzienne sumy czasu na zadaniach z wersją w tym samym wierszu `task_time_daily_totals`.
- Raport „Obecność a czas na zadaniach” (`apps/web/src/server/reconciliation.ts`, czyste reguły w `reconciliation-rules.ts`), plik CSV z wpisem w dzienniku Core (`audit-log.ts`) i e-maile z linkiem do raportu (`report-email.ts`, kategoria `timotime.reports`, `TIMOTIME_REPORT_EMAILS_INTERVAL_MS`); opis w README.
- Miesiąc czasu pracy (K-11, ADR-0122): poprawki, zatwierdzanie i zdarzenia dla HiraHR (`timesheets.ts`, `time-corrections.ts`, `outbox.ts`, `TIMOTIME_OUTBOX_INTERVAL_MS`); przed zmianą przeczytaj [docs/agents/timesheets.md](docs/agents/timesheets.md).
- Usunięcie danych osoby (K-26, ADR-0120, `person-removals.ts`, `TIMOTIME_PERSON_REMOVALS_INTERVAL_MS`): każda nowa tabela z danymi osoby musi się w nim znaleźć; zasady w [docs/agents/person-removals.md](docs/agents/person-removals.md).
- Eksport danych firmy (K-26, ADR-0120, `data-exports.ts`, `TIMOTIME_DATA_EXPORTS_INTERVAL_MS`): nową tabelę dopisz do eksportu albo do `NOT_EXPORTED_MODELS`; zasady w [docs/agents/data-exports.md](docs/agents/data-exports.md).
- Usunięcie danych firmy po końcu umowy (K-26, ADR-0120, `data-deletions.ts`, `TIMOTIME_DATA_DELETIONS_INTERVAL_MS`): nową tabelę dopisz do usuwania i jego polityk RLS albo do `KEPT_MODELS`; zasady w [docs/agents/data-deletions.md](docs/agents/data-deletions.md).
- Tryb wsparcia (ADR-0119): operator ma tylko uprawnienia z `support: true`, a nowa trasa `GET` jest dla niego zapisem w dzienniku i samym odczytem; zasady w [docs/agents/support-mode.md](docs/agents/support-mode.md).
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
