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

## Testy

`packages/db/test/timesheets.test.ts` (wymaga PostgreSQL) sprawdza separację firm i osób, próby zapisu poza poprawką, granice miesiąca w strefie firmy oraz zmianę wpisu w trakcie zatwierdzania.
