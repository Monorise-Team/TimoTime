# Miesiąc czasu pracy (K-11, ADR-0122)

Osoba widzi swój miesiąc i zgłasza poprawki wpisów, a kierownik z `timotime.entries.approve` w zakresie tej osoby je rozpatruje i zatwierdza miesiąc. Zatwierdzony miesiąc trafia do HiraHR jako zdarzenie.

## Baza

Migracja `20261222200000_timesheets`. Zasad pilnuje baza, a nie tylko serwer:

- **`time_corrections`**: dodanie, zmiana albo usunięcie zakończonego wpisu, z powodem. Zgłasza tylko osoba, której dotyczy wpis. Treść jest niezmienna, osoba może poprawkę tylko wycofać, a jeden wpis ma naraz jedną nierozpatrzoną poprawkę. `entry_id` przy `ADD` to identyfikator, który wpis dostanie po przyjęciu.
- **`timesheets`**: jeden wiersz na osobę i miesiąc. Brak wiersza oznacza miesiąc jeszcze niezatwierdzony. `APPROVED` zamyka wpisy od `period_start` do `period_end`, a `REOPENED` je odblokowuje. `days` i `totals` to migawka ostatniego zatwierdzenia w kształcie zdarzenia, `revision` to numer zatwierdzenia, a `resource_version` rośnie przy zatwierdzeniu i przy ponownym otwarciu.
- **`outbox_events`**: skrzynka nadawcza jak w HiraHR. Zdarzenie powstaje tylko w transakcji zatwierdzania albo ponownego otwarcia.
- Rola aplikacji nie ma prawa `DELETE` do tych tabel, bo są dowodem dla ewidencji.

## Ścieżki zapisu (`@timotime/db`)

| Funkcja                  | Do czego                             | Co wolno                                                                                       |
| ------------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `withUser`               | własne wpisy i poprawki              | zgłosić i wycofać swoją poprawkę                                                               |
| `withCorrectionDecision` | rozpatrzenie jednej poprawki         | zapisać wpis z tej poprawki, tylko na wartości z tej poprawki, a potem decyzję                 |
| `withTimesheetApproval`  | zatwierdzenie albo otwarcie miesiąca | zapisać miesiąc jednej osoby i zdarzenie; wpisów nie da się zmienić                            |
| `lockEmployeeTime`       | wyłączna blokada czasu pracy osoby   | wywołaj przed odczytem wpisów przy zatwierdzaniu i przed zapisem wpisu przy przyjęciu poprawki |
| `withOutboxWorker`       | wysyłka zdarzeń do Core              | czytać zdarzenia wszystkich firm i zmieniać tylko stan wysyłki                                 |

- **Kolejność przy przyjęciu poprawki:** najpierw zapis wpisu, potem status `ACCEPTED`. Rozpatrzona poprawka nie daje już prawa zapisu.
- **Zakres uprawnienia sprawdza serwer** przed wywołaniem. Funkcje przyjmują jednego pracownika i nie rozszerzają zakresu same.
- **Zamknięty miesiąc:** wyzwalacze wpisów i poprawek zgłaszają błąd z `TIMESHEET_CLOSED` w treści. Serwer sprawdza to wcześniej i odpowiada 409, a wyzwalacz łapie resztę, na przykład zmianę w trakcie zatwierdzania.

## Liczenie (`apps/web/src/server/timesheet-rules.ts`)

- Czas pracy to `WORK`, `REMOTE` i `BUSINESS_TRIP`. Przerwy się nie liczą, a wpis przez północ dzieli się między dni w strefie firmy.
- Norma dnia pochodzi z efektywnego wymiaru pracy osoby w Core. Dzień z zerem w wymiarze albo wolny w kalendarzu firmy ma normę 0 i `dayOff`, a cała praca w nim liczy się jako praca w dzień wolny, a nie nadgodziny.
- Nieobecność z HiraHR ustawia `absent` i nie zmienia normy. TimoTime nie zna jej rodzaju.
- Noc trwa od 21:00 do 7:00 w strefie firmy, także w dniu zmiany czasu.
- Zatwierdzony miesiąc pochodzi z migawki, każdy inny z bieżących danych. Katalog Core nie podaje daty zatrudnienia, więc osoba przyjęta w połowie miesiąca ma normę całego miesiąca.

## Serwer (`timesheets.ts`, `time-corrections.ts`, `outbox.ts`)

- **Zakres:** wszystko w zespole wymaga `timotime.entries.approve`, a nie `timotime.entries.read`. Wyjątkiem jest operator w trybie wsparcia, który miesiące tylko ogląda ([support-mode.md](support-mode.md)). Osoba spoza zakresu daje 404, a w zatwierdzaniu wielu osób `NOT_ALLOWED`. Własny miesiąc i własne poprawki rozpatruje tylko osoba z zakresem całej firmy (`canDecideFor`).
- **Przeszkody (`blockers`):** miesiąc trwa, osoba nie ma wymiaru pracy, ma trwający wpis albo czekającą poprawkę.
- **Strefa firmy:** `requireTeamTimeZone` nie ma wartości zastępczej. Przy awarii Core miesiąca nie da się zatwierdzić, bo zła strefa zapisałaby złe granice.
- **Poprawki:** najwyżej 12 miesięcy wstecz i bez czasu z przyszłości. Zgłoszenie zakłada, że pozostałe czekające poprawki zostaną przyjęte, a przyjęcie sprawdza nakładanie się z prawdziwymi wpisami.
- **Ponowne otwarcie:** powód trafia do dziennika firmy w Core (`timotime.timesheet.reopened`) przed otwarciem. Bez tego wpisu miesiąc zostaje zamknięty. Zdarzenie powodu nie zawiera.
- **Zdarzenia:** `timotime.timesheet.approved` i `timotime.timesheet.reopened` wychodzą zaraz po zapisie, a po awarii ponawia je pętla `TIMOTIME_OUTBOX_INTERVAL_MS` (domyślnie 5000, `0` wyłącza). Nowsza wersja miesiąca nie wyprzedza starszej.
- **Pliki:** XLSX, PDF i CSV wymagają też `timotime.reports.export` i zapisują w dzienniku `timotime.timesheet.exported` z miesiącem, formatem (`csv`, `xlsx` albo `pdf`) i liczbą osób, bez nazwisk.

## Testy

`packages/db/test/timesheets.test.ts` (wymaga PostgreSQL) sprawdza separację firm i osób, próby zapisu poza poprawką, granice miesiąca w strefie firmy oraz zmianę wpisu w trakcie zatwierdzania. W `apps/web/test` czyste reguły sprawdza `timesheet-rules.test.ts`, a usługi z bazą i atrapą Core `timesheets-db.test.ts`.

## Ekrany

Widok „Miesiąc” w `apps/web/src/app/app/` (`#miesiac`, `#miesiac/zespol`, `#miesiac/zespol/<employeeId>`, `?month=YYYY-MM`, skrót `g c`):

- `MonthView.tsx` trzyma wybrany miesiąc, zakładki „Mój miesiąc” / „Zespół” (tylko przy obu uprawnieniach) oraz obsługę cofnięcia do poprzedniego miesiąca po `422` dla domyślnego miesiąca.
- `MyMonth.tsx` i `CorrectionDialog.tsx` obsługują własny miesiąc, zgłaszanie i wycofywanie poprawek z walidacją `422` przy polach.
- `TeamMonth.tsx` pokazuje przeszkody, pomija osoby z zerowym czasem pracy przy „Zaznacz wszystkie”, wysyła zatwierdzenie w partiach po `MAX_APPROVED_TIMESHEETS` i udostępnia menu pobierania plików XLSX, PDF i CSV.
- `PersonMonth.tsx` pokazuje czekające poprawki na górze, zatwierdzanie i ponowne otwarcie z powodem oraz odświeża dane po `409`.
- `TimesheetDaysTable.tsx` współdzieli nagłówek stanu, 6 sum i tabelę dni z rozwijanymi wpisami.
- `apps/web/src/lib/zoned-time.ts` i `month-helpers.ts` zawierają czyste funkcje czasu w strefie firmy (także przy zmianach czasu DST), odmiany, opisy przeszkód, zaznaczania i podziału na partie.
