# Usunięcie danych firmy (K-26, ADR-0120)

Przykład: umowa Acme skończyła się 1 marca, a Anna pobrała eksport. 31 marca Core zleca usunięcie. TimoTime usuwa godziny, poprawki i miesiące wszystkich osób z Acme i potwierdza to w Core. Dopiero wtedy Core usuwa firmę u siebie.

## Przebieg

1. Core wysyła `organization.data_deletion.requested`. `event-feed.ts` tylko budzi pętlę.
2. `startDataDeletions` (`createDataDeletions` z `@monorise-team/sdk`) odbiera zlecenie z Core. Bez zdarzenia pyta co `TIMOTIME_DATA_DELETIONS_INTERVAL_MS` (domyślnie 5 minut, `0` wyłącza).
3. `deleteCompanyData` wpisuje firmę do `company_removals`, a potem usuwa jej wiersze tabela po tabeli, każdą w osobnej transakcji.
4. Pętla potwierdza zlecenie w Core. Po błędzie wraca ono po 30 minutach, a następna próba usuwa resztę.

## Co znika, a co zostaje

Znika wszystko z danymi firmy, także ewidencja trzymana przez 10 lat po usunięciu danych osoby. Obowiązek przechowywania ma firma, a dostała ją w eksporcie.

| Zostaje                   | Powód                                                          |
| ------------------------- | -------------------------------------------------------------- |
| `company_removals`        | znacznik (identyfikator firmy, numer zlecenia, data)           |
| `event_feed_cursors`      | miejsce w kanale zdarzeń wspólne dla wszystkich firm           |
| `processed_events`        | losowe identyfikatory zdarzeń, bez firmy i osoby               |
| `event_resource_versions` | losowe identyfikatory nieobecności z HiraHR, bez firmy i osoby |

## Zasady

- Dane firmy usuwa tylko transakcja `withCompanyRemoval` z `@timotime/db`. RLS pozwala w niej czytać i usuwać wiersze jednej firmy, i to tylko oznaczonej w `company_removals`. Niczego nie da się w niej zmienić.
- Odbiorca zdarzeń pomija firmy z `company_removals` (`skipRemovedCompanies`), więc spóźnione zdarzenie niczego nie odtworzy. Blokada firmy sprawia, że usuwanie czeka na trwający zapis zdarzenia.
- Nowa tabela z danymi firmy: dopisz ją do `DELETE_BY_MODEL` (najpierw wiersze zależne) i dodaj w migracji polityki `company_removal_select` i `company_removal_delete`. Każda polityka zezwalająca zaczyna się od `organization_id = current_organization_id()`, bo inaczej baza przestaje używać indeksów firmy (pilnuje tego `packages/db/test/rls-indexes.test.ts`). Tabelę bez danych firmy dopisz do `KEPT_MODELS` z powodem.

Testy: `apps/web/test/data-deletions-db.test.ts` (PostgreSQL i atrapa Core).
