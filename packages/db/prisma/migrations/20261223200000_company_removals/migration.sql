-- Usunięcie danych firmy po końcu umowy (K-26, ADR-0120).
--
-- Core zleca usunięcie, a TimoTime usuwa wszystkie wiersze firmy, także ewidencję, którą trzymał z mocy prawa: obowiązek
-- przechowywania ma firma, a dostała ją w eksporcie. Baza pilnuje, że:
--   1. usuwać może tylko transakcja w trybie usuwania jednej firmy, dla której jest wpis w "company_removals",
--   2. ten tryb pozwala wyłącznie czytać i usuwać, niczego nie zmienia.

-- Znacznik usuniętej firmy: tylko identyfikatory i data, bez RLS, jak "person_removals". Zostaje na stałe, żeby spóźnione
-- zdarzenie z innej aplikacji nie odtworzyło danych.
CREATE TABLE "public"."company_removals" (
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_removals_pkey" PRIMARY KEY ("organization_id")
);

REVOKE ALL ON "public"."company_removals" FROM timo_time_app;
GRANT SELECT, INSERT ON "public"."company_removals" TO timo_time_app;

-- ── Kontekst transakcji (withCompanyRemoval w @timotime/db) ───────────────────────────────────────
CREATE FUNCTION "public"."is_company_removal"("target_organization_id" uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT COALESCE(
      current_setting('app.company_removal', true) = 'on'
      AND "target_organization_id" = "public"."current_organization_id"()
      AND EXISTS (
        SELECT 1 FROM "public"."company_removals" r WHERE r."organization_id" = "target_organization_id"
      ), false) $$;

-- Ustawienie transakcji jest sprawdzane pierwsze, bo jest tanie: w zwykłych zapytaniach funkcja się nie wykonuje.
DO $$
DECLARE
  "name" text;
BEGIN
  FOREACH "name" IN ARRAY ARRAY[
    'time_entries', 'time_corrections', 'timesheets', 'employee_absences', 'task_time_daily_totals',
    'report_email_subscriptions', 'outbox_events'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY company_removal_select ON "public".%I FOR SELECT
         USING (current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_delete ON "public".%I FOR DELETE
         USING (current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
  END LOOP;
END;
$$;

-- Do tej pory rola aplikacji nie mogła usuwać zdarzeń. Teraz pozwala na to tylko polityka powyżej.
GRANT DELETE ON "public"."outbox_events" TO timo_time_app;

-- Zlecenia usunięcia danych osób nie mają RLS, więc pilnuje ich wyzwalacz.
GRANT DELETE ON "public"."person_removals" TO timo_time_app;
CREATE FUNCTION "public"."guard_person_removal_delete"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT "public"."is_company_removal"(OLD."organization_id") THEN
    RAISE EXCEPTION 'Zlecenie usunięcia danych osoby znika tylko razem z firmą';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER "person_removals_delete_guard"
  BEFORE DELETE ON "public"."person_removals"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."guard_person_removal_delete"();

-- Zamknięty miesiąc nie jest przeszkodą, gdy znika cała firma.
CREATE OR REPLACE FUNCTION "public"."guard_time_entry_closed_month"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (
    "public"."is_company_removal"(OLD."organization_id")
    OR "public"."is_person_removal"(OLD."organization_id", OLD."employee_id")
  ) THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND "public"."is_person_removal"(OLD."organization_id", OLD."employee_id") THEN
    PERFORM "public"."assert_only_text_removed"(to_jsonb(OLD), to_jsonb(NEW), ARRAY['note']);
    RETURN NEW;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM "public"."assert_timesheet_open"(OLD."organization_id", OLD."employee_id", OLD."started_at", OLD."ended_at");
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM "public"."assert_timesheet_open"(NEW."organization_id", NEW."employee_id", NEW."started_at", NEW."ended_at");
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$;
