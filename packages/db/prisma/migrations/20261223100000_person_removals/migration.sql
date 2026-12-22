-- Usunięcie danych osoby (K-26, ADR-0120).
--
-- Core zleca usunięcie, a TimoTime od razu usuwa teksty i dane bez obowiązku przechowywania. Ewidencja czasu pracy
-- (wpisy, poprawki, zatwierdzone miesiące, nieobecności) zostaje do "retained_until". Baza pilnuje, że:
--   1. zapisy zmienia tylko transakcja usuwania danych jednej osoby, dla której jest zlecenie,
--   2. w zatrzymanej ewidencji zmienia się wyłącznie tekst,
--   3. ewidencji nie da się usunąć, dopóki zlecenie ma ustawiony termin przechowywania.

-- Zlecenia: tylko identyfikatory (osoba w Core nie ma już wtedy danych) i daty, dlatego bez RLS, jak "processed_events".
-- Proces w tle czyta z niej zlecenia wszystkich firm.
CREATE TABLE "public"."person_removals" (
    "request_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "retained_until" DATE,
    "confirmed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "person_removals_pkey" PRIMARY KEY ("request_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "person_removals_organization_id_employee_id_key" ON "public"."person_removals"("organization_id", "employee_id");

REVOKE ALL ON "public"."person_removals" FROM timo_time_app;
GRANT SELECT, INSERT, UPDATE ON "public"."person_removals" TO timo_time_app;

-- ── Kontekst transakcji (applyPersonRemovalScope w @timotime/db) ──────────────────────────────────
-- app.removed_employee_id = '<uuid>' w firmie z app.organization_id. Samo ustawienie nie wystarcza, musi być zlecenie.
CREATE FUNCTION "public"."current_removed_employee_id"() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.removed_employee_id', true), '')::uuid $$;

CREATE FUNCTION "public"."is_person_removal"("target_organization_id" uuid, "target_employee_id" uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT COALESCE(
      "target_organization_id" = "public"."current_organization_id"()
      AND "target_employee_id" = "public"."current_removed_employee_id"()
      AND EXISTS (
        SELECT 1 FROM "public"."person_removals" r
        WHERE r."organization_id" = "target_organization_id" AND r."employee_id" = "target_employee_id"
      ), false) $$;

CREATE FUNCTION "public"."is_person_purge"("target_organization_id" uuid, "target_employee_id" uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT "public"."is_person_removal"("target_organization_id", "target_employee_id")
           AND NOT EXISTS (
             SELECT 1 FROM "public"."person_removals" r
             WHERE r."organization_id" = "target_organization_id" AND r."employee_id" = "target_employee_id"
               AND r."retained_until" IS NOT NULL
           ) $$;

-- Porównanie osoby jest pierwsze, bo jest tanie: w zwykłych zapytaniach funkcja ze zleceniem się nie wykonuje.
DO $$
DECLARE
  "name" text;
BEGIN
  FOREACH "name" IN ARRAY ARRAY['time_entries', 'time_corrections', 'timesheets'] LOOP
    EXECUTE format(
      'CREATE POLICY person_removal_select ON "public".%I FOR SELECT
         USING ("employee_id" = "public"."current_removed_employee_id"()
           AND "public"."is_person_removal"("organization_id", "employee_id"))', "name");
    EXECUTE format(
      'CREATE POLICY person_removal_update ON "public".%I FOR UPDATE
         USING ("employee_id" = "public"."current_removed_employee_id"()
           AND "public"."is_person_removal"("organization_id", "employee_id"))
         WITH CHECK ("public"."is_person_removal"("organization_id", "employee_id"))', "name");
    EXECUTE format(
      'CREATE POLICY person_removal_delete ON "public".%I FOR DELETE
         USING ("employee_id" = "public"."current_removed_employee_id"()
           AND "public"."is_person_purge"("organization_id", "employee_id"))', "name");
  END LOOP;
END;
$$;

-- Do tej pory rola aplikacji nie mogła usuwać poprawek i miesięcy. Teraz pozwala na to tylko polityka powyżej.
GRANT DELETE ON "public"."time_corrections", "public"."timesheets" TO timo_time_app;

-- ── Wyzwalacze ewidencji ──────────────────────────────────────────────────────────────────────────
-- Podczas usuwania danych osoby zmienia się tylko tekst, a zamknięty miesiąc i podjęta decyzja nie są przeszkodą.
CREATE FUNCTION "public"."assert_only_text_removed"("old_row" jsonb, "new_row" jsonb, "text_columns" text[]) RETURNS void
  LANGUAGE plpgsql IMMUTABLE
  AS $$
BEGIN
  IF ("new_row" - "text_columns" - 'updated_at') IS DISTINCT FROM ("old_row" - "text_columns" - 'updated_at') THEN
    RAISE EXCEPTION 'Usuwanie danych osoby zmienia w ewidencji tylko tekst';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."guard_time_entry_closed_month"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF TG_OP = 'DELETE' AND "public"."is_person_removal"(OLD."organization_id", OLD."employee_id") THEN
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

-- Wyzwalacze poprawek i miesięcy pomijamy tylko w tej transakcji; zastępuje je strażnik tekstu.
CREATE FUNCTION "public"."guard_person_removal_update"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM "public"."assert_only_text_removed"(to_jsonb(OLD), to_jsonb(NEW), TG_ARGV);
  RETURN NEW;
END;
$$;

DROP TRIGGER "time_corrections_update_guard" ON "public"."time_corrections";
CREATE TRIGGER "time_corrections_update_guard"
  BEFORE UPDATE ON "public"."time_corrections"
  FOR EACH ROW
  WHEN (NOT "public"."is_person_removal"(OLD."organization_id", OLD."employee_id"))
  EXECUTE FUNCTION "public"."guard_time_correction_update"();
CREATE TRIGGER "time_corrections_person_removal_guard"
  BEFORE UPDATE ON "public"."time_corrections"
  FOR EACH ROW
  WHEN ("public"."is_person_removal"(OLD."organization_id", OLD."employee_id"))
  EXECUTE FUNCTION "public"."guard_person_removal_update"('note', 'reason', 'decision_note');

DROP TRIGGER "timesheets_update_guard" ON "public"."timesheets";
CREATE TRIGGER "timesheets_update_guard"
  BEFORE UPDATE ON "public"."timesheets"
  FOR EACH ROW
  WHEN (NOT "public"."is_person_removal"(OLD."organization_id", OLD."employee_id"))
  EXECUTE FUNCTION "public"."guard_timesheet_update"();
CREATE TRIGGER "timesheets_person_removal_guard"
  BEFORE UPDATE ON "public"."timesheets"
  FOR EACH ROW
  WHEN ("public"."is_person_removal"(OLD."organization_id", OLD."employee_id"))
  EXECUTE FUNCTION "public"."guard_person_removal_update"('reopen_reason');
