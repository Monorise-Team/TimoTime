-- Nieobecności pracowników z HiraHR (integracja K-05, ADR-0105) oraz tabela wersji zasobów
-- kanału zdarzeń (tombstone chroniący przed odtworzeniem odwołanej nieobecności przez spóźnione zdarzenie).

-- CreateTable
CREATE TABLE "public"."event_resource_versions" (
    "consumer" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "resource_version" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "event_resource_versions_pkey" PRIMARY KEY ("consumer", "resource_type", "resource_id"),
    CONSTRAINT "event_resource_versions_resource_version_check" CHECK ("resource_version" >= 0)
);

-- CreateTable
CREATE TABLE "public"."employee_absences" (
    "organization_id" UUID NOT NULL,
    "resource_id" TEXT NOT NULL,
    "employee_id" UUID NOT NULL,
    "start_date" TEXT NOT NULL,
    "end_date" TEXT NOT NULL,
    "resource_version" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "employee_absences_pkey" PRIMARY KEY ("organization_id", "resource_id"),
    CONSTRAINT "employee_absences_dates_format_check" CHECK (
        "start_date" ~ '^\d{4}-\d{2}-\d{2}$'
        AND "end_date" ~ '^\d{4}-\d{2}-\d{2}$'
        AND "end_date" >= "start_date"
    ),
    CONSTRAINT "employee_absences_resource_version_check" CHECK ("resource_version" >= 0)
);

-- CreateIndex
CREATE INDEX "employee_absences_org_dates_idx"
    ON "public"."employee_absences"("organization_id", "start_date", "end_date");

-- CreateIndex
CREATE INDEX "employee_absences_org_employee_dates_idx"
    ON "public"."employee_absences"("organization_id", "employee_id", "start_date", "end_date");

-- ── Separacja firm i zakresu zespołu (RLS, ADR-0037) ───────────────────────────────────────────────
-- Odczyt nieobecności (widok zespołu i zadanie przypomnień) odbywa się wyłącznie przez withTeamScope
-- w obrębie wskazanej firmy. Zapisy (upsert / delete) są dozwolone wyłącznie w transakcji synchronizacji
-- zdarzeń (app.event_sync = 'on') dla konkretnej firmy (app.organization_id).
CREATE FUNCTION "public"."is_event_sync"() RETURNS boolean
    LANGUAGE sql STABLE
    AS $$ SELECT current_setting('app.event_sync', true) = 'on' $$;

ALTER TABLE "public"."employee_absences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."employee_absences" FORCE ROW LEVEL SECURITY;

CREATE POLICY absences_team_read_isolation ON "public"."employee_absences"
    FOR SELECT
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND (
            "public"."current_team_scope"() = 'ALL'
            OR "employee_id" = ANY("public"."current_team_employee_ids"())
        )
    );

CREATE POLICY absences_event_sync_isolation ON "public"."employee_absences"
    FOR ALL
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND "public"."is_event_sync"()
    )
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "public"."is_event_sync"()
    );

-- Jawne uprawnienia dla roli aplikacji (event_resource_versions bez danych firmowych, bez RLS).
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."employee_absences" TO timo_time_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."event_resource_versions" TO timo_time_app;
