# Usunięcie danych osoby (K-26, ADR-0120)

Przykład: Acme usuwa w Core dane Jana, który ostatni raz pracował 27 listopada 2026. TimoTime od razu usuwa jego notatki, a godziny pracy trzyma do 31.12.2036. W styczniu 2037 usuwa resztę i mówi Core, że nic już nie zostało.

## Przebieg

1. `event-feed.ts` odbiera `organization.employee.anonymized` i w tej samej transakcji woła `removePersonInTx` (`apps/web/src/server/person-removals.ts`).
2. Zlecenie trafia do `person_removals`: numer z Core, firma, pracownik, termin przechowywania i data potwierdzenia. Tabela nie ma RLS, bo trzyma tylko identyfikatory, a pętla w tle czyta zlecenia wszystkich firm.
3. `startPersonRemovals` (`createPersonRemovals` z `@monorise-team/sdk`, `TIMOTIME_PERSON_REMOVALS_INTERVAL_MS`, domyślnie 15 s) potwierdza wynik w Core i usuwa ewidencję po terminie. Zakres `core:data_requests.write` ma osobny token.

## Co znika, a co zostaje

| Dane                                                                   | Od razu                                                  | Po terminie    |
| ---------------------------------------------------------------------- | -------------------------------------------------------- | -------------- |
| Notatki, powody poprawek i ponownego otwarcia, uwagi do decyzji        | znikają (`Treść usunięta` tam, gdzie pole jest wymagane) | już ich nie ma |
| Czas na zadaniach z KivoTasks, e-mail z raportem, sesje, trwający wpis | znikają                                                  | już ich nie ma |
| Zakończone wpisy, poprawki, zatwierdzone miesiące, nieobecności        | zostają                                                  | znikają        |

Termin to 31 grudnia, 10 lat po roku ostatniego wpisu, miesiąca albo nieobecności. Osoba bez wpisów i miesięcy znika od razu w całości (nieobecności to tylko kopia z HiraHR). Terminy z przepisów ma potwierdzić prawnik.

## Zasady

- Ewidencję zmienia i usuwa tylko transakcja po `applyPersonRemovalScope`, w której jest zlecenie dla tej osoby. Wyzwalacze przepuszczają wtedy wyłącznie zmianę tekstu, a polityka RLS blokuje usuwanie, dopóki zlecenie ma `retained_until`.
- Nowa tabela z danymi osoby: dopisz ją do `removePersonInTx` albo do `deleteRecords` i do tabeli powyżej, a nową kolumnę z tekstem do `clearRecordTexts` i strażnika w migracji.
- Odbiorca zdarzeń z innych aplikacji sprawdza `isPersonRemoved`, żeby spóźnione zdarzenie nie przywróciło danych.
- Kierownik może po usunięciu nadal rozpatrzyć poprawkę i zatwierdzić miesiąc „Usuniętej osoby #1”.

Testy: `apps/web/test/person-removals-db.test.ts` (PostgreSQL i atrapa Core).
