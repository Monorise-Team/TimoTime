# Eksport danych firmy (K-26, ADR-0120)

Przykład: Anna, Owner Acme, zleca eksport w Portalu. TimoTime odbiera swoją część, pakuje czas pracy całej firmy do `TimoTime-1.zip` i wysyła go do magazynu Core. Anna pobiera plik w Portalu i otwiera tabele w Excelu.

## Przebieg

1. Core wysyła `organization.data_export.requested`. `event-feed.ts` tylko budzi pętlę, niczego nie zapisuje.
2. `startDataExports` (`createDataExports` z `@monorise-team/sdk/exports`) odbiera część z Core, pakuje dane, wysyła archiwum i potwierdza część. Bez zdarzenia pyta Core co `TIMOTIME_DATA_EXPORTS_INTERVAL_MS` (domyślnie 5 minut, `0` wyłącza).
3. Po błędzie część wraca z Core, gdy minie jej dzierżawa (30 minut). W logu jest tylko numer eksportu i opis błędu.

## Zawartość

| Tabela           | Co zawiera                                                      |
| ---------------- | --------------------------------------------------------------- |
| `czas-pracy`     | wpisy wszystkich osób, także przerwy                            |
| `poprawki-czasu` | zgłoszone poprawki z decyzją                                    |
| `miesiace`       | zatwierdzone miesiące z sumami                                  |
| `dni-miesiecy`   | dni z zatwierdzonych miesięcy, takie jak w chwili zatwierdzenia |

Każda tabela jest w CSV i JSON. Imiona i nazwiska pochodzą z katalogu Core. Gdy firma nie ma już dostępu do TimoTime, zostają same identyfikatory, które łączą się z częścią Core.

## Zasady

- Dane czyta tylko `withCompanyExport` z `@timotime/db`: transakcja tylko do odczytu, zakres całej jednej firmy, strony po 500 wierszy.
- Nową tabelę w bazie dopisz do `collectCompanyData` i `EXPORTED_MODELS` albo do `NOT_EXPORTED_MODELS` z powodem. Kopii z innych aplikacji nie eksportujemy, bo robi to ich właściciel.

Testy: `apps/web/test/data-exports-db.test.ts` (PostgreSQL i atrapa Core).
