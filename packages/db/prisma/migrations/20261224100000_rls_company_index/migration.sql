-- Indeksy firmy przy odczycie (K-26, ADR-0120).
--
-- Baza łączy polityki jednej operacji przez OR. Gdy każda zaczyna się od tego samego warunku firmy, wyciąga go przed OR
-- i używa indeksów po "organization_id". Polityki usuwania nie miały go na początku, więc zwykły odczyt przeglądał
-- wiersze wszystkich firm. Znaczenie polityk się nie zmienia: ich funkcje i tak sprawdzają bieżącą firmę.
DO $$
DECLARE
  "name" text;
BEGIN
  FOREACH "name" IN ARRAY ARRAY[
    'time_entries', 'time_corrections', 'timesheets', 'employee_absences', 'task_time_daily_totals',
    'report_email_subscriptions', 'outbox_events'
  ] LOOP
    EXECUTE format(
      'ALTER POLICY company_removal_select ON "public".%I
         USING ("organization_id" = "public"."current_organization_id"()
           AND current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'ALTER POLICY company_removal_delete ON "public".%I
         USING ("organization_id" = "public"."current_organization_id"()
           AND current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
  END LOOP;
END;
$$;

DO $$
DECLARE
  "name" text;
BEGIN
  FOREACH "name" IN ARRAY ARRAY['time_entries', 'time_corrections', 'timesheets'] LOOP
    EXECUTE format(
      'ALTER POLICY person_removal_select ON "public".%I
         USING ("organization_id" = "public"."current_organization_id"()
           AND "employee_id" = "public"."current_removed_employee_id"()
           AND "public"."is_person_removal"("organization_id", "employee_id"))', "name");
    EXECUTE format(
      'ALTER POLICY person_removal_update ON "public".%I
         USING ("organization_id" = "public"."current_organization_id"()
           AND "employee_id" = "public"."current_removed_employee_id"()
           AND "public"."is_person_removal"("organization_id", "employee_id"))', "name");
    EXECUTE format(
      'ALTER POLICY person_removal_delete ON "public".%I
         USING ("organization_id" = "public"."current_organization_id"()
           AND "employee_id" = "public"."current_removed_employee_id"()
           AND "public"."is_person_purge"("organization_id", "employee_id"))', "name");
  END LOOP;
END;
$$;
