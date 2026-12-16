-- Porównanie obecności z czasem na zadaniach z KivoTasks (K-10, ADR-0115, TimoTime#101).
-- Dzienne sumy czasu na zadaniach przychodzą zdarzeniem `kivotasks.time_log.daily_total_changed` przez kanał
-- Core i są zapisywane tak jak nieobecności z HiraHR. Ustawienie e-maila z raportem należy do osoby, a harmonogram
-- wysyłki ma osobny kontekst (`withReportScheduler`) i zmienia tylko okres ostatniej wysyłki.

-- CreateEnum
CREATE TYPE "public"."ReportEmailFrequency" AS ENUM ('WEEKLY', 'MONTHLY');

-- CreateTable
CREATE TABLE "public"."task_time_daily_totals" (
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "work_date" TEXT NOT NULL,
    "minutes" INTEGER NOT NULL,
    "resource_version" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "task_time_daily_totals_pkey" PRIMARY KEY ("organization_id","employee_id","work_date"),
    CONSTRAINT "task_time_daily_totals_work_date_format_check" CHECK ("work_date" ~ '^\d{4}-\d{2}-\d{2}$'),
    CONSTRAINT "task_time_daily_totals_minutes_check" CHECK ("minutes" BETWEEN 0 AND 1440),
    CONSTRAINT "task_time_daily_totals_resource_version_check" CHECK ("resource_version" >= 0)
);

-- CreateTable
CREATE TABLE "public"."report_email_subscriptions" (
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "frequency" "public"."ReportEmailFrequency" NOT NULL,
    "weekday" SMALLINT,
    "month_day" SMALLINT,
    "last_sent_period" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "report_email_subscriptions_pkey" PRIMARY KEY ("organization_id","account_id"),
    CONSTRAINT "report_email_subscriptions_day_check" CHECK (
        ("frequency" = 'WEEKLY' AND "weekday" IS NOT NULL AND "weekday" BETWEEN 1 AND 7 AND "month_day" IS NULL)
        OR ("frequency" = 'MONTHLY' AND "month_day" IS NOT NULL AND "month_day" BETWEEN 1 AND 28 AND "weekday" IS NULL)
    ),
    CONSTRAINT "report_email_subscriptions_period_check" CHECK (
        "last_sent_period" IS NULL OR "last_sent_period" ~ '^\d{4}-(W\d{2}|\d{2})$'
    )
);

-- CreateIndex
CREATE INDEX "task_time_daily_totals_org_date_idx" ON "public"."task_time_daily_totals"("organization_id", "work_date");

-- ── Kontekst harmonogramu e-maili z raportem ──────────────────────────────────────────────────────
-- Harmonogram działa bez firmy i osoby (app.report_scheduler = 'true'), widzi ustawienia wszystkich firm
-- i może zmienić wyłącznie okres ostatniej wysyłki.
CREATE FUNCTION "public"."is_report_scheduler"() RETURNS boolean
    LANGUAGE sql STABLE
    AS $$ SELECT current_setting('app.report_scheduler', true) = 'true'
             AND "public"."current_organization_id"() IS NULL
             AND "public"."current_account_id"() IS NULL $$;

CREATE FUNCTION "public"."guard_report_scheduler_update"() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF "public"."is_report_scheduler"() AND (
    NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
    OR NEW."account_id" IS DISTINCT FROM OLD."account_id"
    OR NEW."frequency" IS DISTINCT FROM OLD."frequency"
    OR NEW."weekday" IS DISTINCT FROM OLD."weekday"
    OR NEW."month_day" IS DISTINCT FROM OLD."month_day"
  ) THEN
    RAISE EXCEPTION 'Harmonogram może zmienić tylko okres ostatniej wysyłki';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "report_email_subscriptions_scheduler_guard"
    BEFORE UPDATE ON "public"."report_email_subscriptions"
    FOR EACH ROW
    EXECUTE FUNCTION "public"."guard_report_scheduler_update"();

-- ── Separacja firm, zakresu zespołu i osoby (RLS, ADR-0037) ──────────────────────────────────────
ALTER TABLE "public"."task_time_daily_totals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."task_time_daily_totals" FORCE ROW LEVEL SECURITY;

CREATE POLICY task_time_team_read_isolation ON "public"."task_time_daily_totals"
    FOR SELECT
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND (
            "public"."current_team_scope"() = 'ALL'
            OR "employee_id" = ANY("public"."current_team_employee_ids"())
        )
    );

CREATE POLICY task_time_event_sync_isolation ON "public"."task_time_daily_totals"
    FOR ALL
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND "public"."is_event_sync"()
    )
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "public"."is_event_sync"()
    );

ALTER TABLE "public"."report_email_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_email_subscriptions" FORCE ROW LEVEL SECURITY;

CREATE POLICY report_subscriptions_owner_isolation ON "public"."report_email_subscriptions"
    FOR ALL
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND "account_id" = "public"."current_account_id"()
    )
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "account_id" = "public"."current_account_id"()
    );

CREATE POLICY report_subscriptions_scheduler_select ON "public"."report_email_subscriptions"
    FOR SELECT
    USING ("public"."is_report_scheduler"());

CREATE POLICY report_subscriptions_scheduler_update ON "public"."report_email_subscriptions"
    FOR UPDATE
    USING ("public"."is_report_scheduler"())
    WITH CHECK ("public"."is_report_scheduler"());

-- Jawne uprawnienia dla roli aplikacji
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."task_time_daily_totals" TO timo_time_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."report_email_subscriptions" TO timo_time_app;
