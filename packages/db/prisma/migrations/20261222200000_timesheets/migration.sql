-- Miesiąc w TimoTime (K-11, ADR-0122): poprawki wpisów, zatwierdzone miesiące i skrzynka nadawcza zdarzeń.
--
-- Zasady pilnowane przez bazę, niezależnie od serwera:
--   1. Kierownik zapisuje cudzy wpis tylko w transakcji przyjęcia jednej poprawki i tylko na wartości z tej poprawki.
--   2. Wpisów z zatwierdzonego miesiąca nie zmieni nikt, także ich właściciel, aż do ponownego otwarcia miesiąca.
--   3. Treść poprawki i raz podjęta decyzja się nie zmieniają, a numer zatwierdzenia miesiąca tylko rośnie.

-- CreateEnum
CREATE TYPE "public"."time_correction_action" AS ENUM ('ADD', 'CHANGE', 'REMOVE');
CREATE TYPE "public"."time_correction_status" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'WITHDRAWN');
CREATE TYPE "public"."timesheet_status" AS ENUM ('APPROVED', 'REOPENED');

-- CreateTable
CREATE TABLE "public"."time_corrections" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "action" "public"."time_correction_action" NOT NULL,
    "entry_id" UUID NOT NULL,
    "original_kind" "public"."time_entry_kind",
    "original_started_at" TIMESTAMPTZ(3),
    "original_ended_at" TIMESTAMPTZ(3),
    "kind" "public"."time_entry_kind",
    "started_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "note" TEXT,
    "reason" TEXT NOT NULL,
    "status" "public"."time_correction_status" NOT NULL DEFAULT 'PENDING',
    "decided_by_account_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "time_corrections_pkey" PRIMARY KEY ("id"),
    -- ADD niesie tylko nowe wartości, REMOVE tylko dotychczasowe, CHANGE jedne i drugie.
    CONSTRAINT "time_corrections_original_check" CHECK (
        CASE WHEN "action" = 'ADD'
            THEN "original_kind" IS NULL AND "original_started_at" IS NULL AND "original_ended_at" IS NULL
            ELSE "original_kind" IS NOT NULL AND "original_started_at" IS NOT NULL AND "original_ended_at" IS NOT NULL
        END
    ),
    CONSTRAINT "time_corrections_proposed_check" CHECK (
        CASE WHEN "action" = 'REMOVE'
            THEN "kind" IS NULL AND "started_at" IS NULL AND "ended_at" IS NULL AND "note" IS NULL
            ELSE "kind" IS NOT NULL AND "started_at" IS NOT NULL AND "ended_at" IS NOT NULL AND "ended_at" > "started_at"
        END
    ),
    CONSTRAINT "time_corrections_reason_check" CHECK (char_length("reason") BETWEEN 1 AND 500),
    CONSTRAINT "time_corrections_decision_note_check" CHECK ("decision_note" IS NULL OR char_length("decision_note") BETWEEN 1 AND 500),
    CONSTRAINT "time_corrections_decision_check" CHECK (
        CASE WHEN "status" IN ('ACCEPTED', 'REJECTED')
            THEN "decided_by_account_id" IS NOT NULL AND "decided_at" IS NOT NULL
            ELSE "decided_by_account_id" IS NULL AND "decided_at" IS NULL AND "decision_note" IS NULL
        END
    )
);

-- CreateIndex
CREATE INDEX "time_corrections_org_employee_created_idx" ON "public"."time_corrections"("organization_id", "employee_id", "created_at");
-- Jeden wpis może mieć naraz tylko jedną nierozpatrzoną poprawkę.
CREATE UNIQUE INDEX "time_corrections_one_pending_per_entry_idx" ON "public"."time_corrections"("organization_id", "entry_id")
    WHERE "status" = 'PENDING';
CREATE INDEX "time_corrections_pending_idx" ON "public"."time_corrections"("organization_id", "employee_id")
    WHERE "status" = 'PENDING';

-- CreateTable
CREATE TABLE "public"."timesheets" (
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "account_id" UUID NOT NULL,
    "status" "public"."timesheet_status" NOT NULL,
    "revision" INTEGER NOT NULL,
    "resource_version" INTEGER NOT NULL,
    "time_zone" TEXT NOT NULL,
    "period_start" TIMESTAMPTZ(3) NOT NULL,
    "period_end" TIMESTAMPTZ(3) NOT NULL,
    "days" JSONB NOT NULL,
    "totals" JSONB NOT NULL,
    "approved_by_account_id" UUID NOT NULL,
    "approved_at" TIMESTAMPTZ(3) NOT NULL,
    "reopened_by_account_id" UUID,
    "reopened_at" TIMESTAMPTZ(3),
    "reopen_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "timesheets_pkey" PRIMARY KEY ("organization_id", "employee_id", "month"),
    CONSTRAINT "timesheets_month_check" CHECK ("month" ~ '^\d{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT "timesheets_revision_check" CHECK ("revision" >= 1 AND "resource_version" >= "revision"),
    CONSTRAINT "timesheets_period_check" CHECK ("period_end" > "period_start"),
    CONSTRAINT "timesheets_snapshot_check" CHECK (jsonb_typeof("days") = 'array' AND jsonb_typeof("totals") = 'object'),
    CONSTRAINT "timesheets_reopen_check" CHECK (
        CASE WHEN "status" = 'REOPENED'
            THEN "reopened_by_account_id" IS NOT NULL AND "reopened_at" IS NOT NULL
                 AND "reopen_reason" IS NOT NULL AND char_length("reopen_reason") BETWEEN 1 AND 500
            ELSE "reopened_by_account_id" IS NULL AND "reopened_at" IS NULL AND "reopen_reason" IS NULL
        END
    )
);

-- CreateIndex
CREATE INDEX "timesheets_org_month_idx" ON "public"."timesheets"("organization_id", "month");

-- CreateTable
CREATE TABLE "public"."outbox_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "resource_version" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failed_at" TIMESTAMPTZ(3),
    "last_error" TEXT,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "outbox_events_type_check" CHECK ("type" ~ '^timotime(\.[a-z][a-z0-9_]*)+$' AND char_length("type") <= 128),
    CONSTRAINT "outbox_events_version_check" CHECK ("version" BETWEEN 1 AND 1000),
    CONSTRAINT "outbox_events_resource_type_check" CHECK ("resource_type" ~ '^[a-z][a-z0-9_]{0,63}$'),
    CONSTRAINT "outbox_events_resource_id_check" CHECK (char_length("resource_id") BETWEEN 1 AND 128),
    CONSTRAINT "outbox_events_resource_version_check" CHECK ("resource_version" >= 1),
    CONSTRAINT "outbox_events_payload_check" CHECK (jsonb_typeof("payload") = 'object'),
    CONSTRAINT "outbox_events_attempts_check" CHECK ("attempts" >= 0),
    CONSTRAINT "outbox_events_last_error_check" CHECK ("last_error" IS NULL OR char_length("last_error") <= 500),
    CONSTRAINT "outbox_events_state_check" CHECK (NOT ("published_at" IS NOT NULL AND "failed_at" IS NOT NULL))
);

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_resource_version_key" ON "public"."outbox_events"("organization_id", "resource_type", "resource_id", "resource_version");
CREATE INDEX "outbox_events_pending_idx" ON "public"."outbox_events"("next_attempt_at", "occurred_at", "id");
CREATE INDEX "outbox_events_unpublished_idx" ON "public"."outbox_events"("next_attempt_at", "occurred_at", "resource_version", "id")
    WHERE ("published_at" IS NULL AND "failed_at" IS NULL);

-- ── Uprawnienia roli aplikacji ────────────────────────────────────────────────────────────────────
-- Bez DELETE: poprawki i zatwierdzone miesiące są dowodem dla ewidencji, a wersje zdarzeń nigdy się nie cofają.
REVOKE ALL ON "public"."time_corrections", "public"."timesheets", "public"."outbox_events" FROM timo_time_app;
GRANT SELECT, INSERT, UPDATE ON "public"."time_corrections", "public"."timesheets", "public"."outbox_events" TO timo_time_app;

-- ── Konteksty transakcji ustawiane przez serwer (@timotime/db) ───────────────────────────────────
-- withCorrectionDecision: app.time_correction_id = '<uuid>' i app.team_employee_ids z jedną osobą.
CREATE FUNCTION "public"."current_time_correction_id"() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.time_correction_id', true), '')::uuid $$;

-- withTimesheetApproval: app.timesheet_approval = 'on' i app.team_employee_ids z jedną osobą.
CREATE FUNCTION "public"."is_timesheet_approval"() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT current_setting('app.timesheet_approval', true) = 'on' $$;

-- withOutboxWorker: app.outbox_worker = 'true', bez firmy i osoby.
CREATE FUNCTION "public"."is_outbox_worker"() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT current_setting('app.outbox_worker', true) = 'true'
           AND "public"."current_organization_id"() IS NULL
           AND "public"."current_account_id"() IS NULL $$;

-- Czy bieżąca osoba ma pracownika w zakresie zespołu tej transakcji (jak team_read_isolation na wpisach).
CREATE FUNCTION "public"."is_in_team_scope"("target_employee_id" uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT COALESCE("public"."current_team_scope"() = 'ALL', false)
            OR "target_employee_id" = ANY("public"."current_team_employee_ids"()) $$;

-- ── Poprawki wpisów ───────────────────────────────────────────────────────────────────────────────
ALTER TABLE "public"."time_corrections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."time_corrections" FORCE ROW LEVEL SECURITY;

CREATE POLICY corrections_owner_select ON "public"."time_corrections"
    FOR SELECT
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND "account_id" = "public"."current_account_id"()
    );

CREATE POLICY corrections_team_select ON "public"."time_corrections"
    FOR SELECT
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND "public"."is_in_team_scope"("employee_id")
    );

CREATE POLICY corrections_owner_insert ON "public"."time_corrections"
    FOR INSERT
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "account_id" = "public"."current_account_id"()
        AND "status" = 'PENDING'
    );

-- Osoba zgłaszająca może tylko wycofać swoją nierozpatrzoną poprawkę.
CREATE POLICY corrections_owner_withdraw ON "public"."time_corrections"
    FOR UPDATE
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND "account_id" = "public"."current_account_id"()
        AND "status" = 'PENDING'
    )
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "account_id" = "public"."current_account_id"()
        AND "status" = 'WITHDRAWN'
    );

-- Decyzja: tylko poprawka wskazana w tej transakcji, w zakresie zespołu, podpisana kontem decydującej osoby.
CREATE POLICY corrections_decision ON "public"."time_corrections"
    FOR UPDATE
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND "id" = "public"."current_time_correction_id"()
        AND "public"."is_in_team_scope"("employee_id")
        AND "status" = 'PENDING'
    )
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "id" = "public"."current_time_correction_id"()
        AND "public"."is_in_team_scope"("employee_id")
        AND "status" IN ('ACCEPTED', 'REJECTED')
        AND "decided_by_account_id" = "public"."current_account_id"()
    );

CREATE FUNCTION "public"."guard_time_correction_update"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'Rozpatrzonej poprawki nie da się zmienić';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
    OR NEW."account_id" IS DISTINCT FROM OLD."account_id"
    OR NEW."employee_id" IS DISTINCT FROM OLD."employee_id"
    OR NEW."action" IS DISTINCT FROM OLD."action"
    OR NEW."entry_id" IS DISTINCT FROM OLD."entry_id"
    OR NEW."original_kind" IS DISTINCT FROM OLD."original_kind"
    OR NEW."original_started_at" IS DISTINCT FROM OLD."original_started_at"
    OR NEW."original_ended_at" IS DISTINCT FROM OLD."original_ended_at"
    OR NEW."kind" IS DISTINCT FROM OLD."kind"
    OR NEW."started_at" IS DISTINCT FROM OLD."started_at"
    OR NEW."ended_at" IS DISTINCT FROM OLD."ended_at"
    OR NEW."note" IS DISTINCT FROM OLD."note"
    OR NEW."reason" IS DISTINCT FROM OLD."reason"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
  THEN
    RAISE EXCEPTION 'Treść poprawki jest niezmienna';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "time_corrections_update_guard"
  BEFORE UPDATE ON "public"."time_corrections"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."guard_time_correction_update"();

-- ── Zapis wpisu przy przyjęciu poprawki ───────────────────────────────────────────────────────────
-- Zapis musi zgadzać się co do wartości z nierozpatrzoną poprawką wskazaną w tej transakcji. Podzapytanie podlega
-- RLS tabeli time_corrections, więc poprawka spoza zakresu zespołu nie da żadnego prawa zapisu.
CREATE POLICY correction_decision_insert ON "public"."time_entries"
    FOR INSERT
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND EXISTS (
            SELECT 1 FROM "public"."time_corrections" c
            WHERE c."id" = "public"."current_time_correction_id"()
              AND c."status" = 'PENDING' AND c."action" = 'ADD'
              AND c."organization_id" = "time_entries"."organization_id"
              AND c."account_id" = "time_entries"."account_id"
              AND c."employee_id" = "time_entries"."employee_id"
              AND c."entry_id" = "time_entries"."id"
              AND c."kind" = "time_entries"."kind"
              AND c."started_at" = "time_entries"."started_at"
              AND c."ended_at" = "time_entries"."ended_at"
              AND c."note" IS NOT DISTINCT FROM "time_entries"."note"
        )
    );

CREATE POLICY correction_decision_update ON "public"."time_entries"
    FOR UPDATE
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND EXISTS (
            SELECT 1 FROM "public"."time_corrections" c
            WHERE c."id" = "public"."current_time_correction_id"()
              AND c."status" = 'PENDING' AND c."action" = 'CHANGE'
              AND c."organization_id" = "time_entries"."organization_id"
              AND c."account_id" = "time_entries"."account_id"
              AND c."employee_id" = "time_entries"."employee_id"
              AND c."entry_id" = "time_entries"."id"
        )
    )
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND EXISTS (
            SELECT 1 FROM "public"."time_corrections" c
            WHERE c."id" = "public"."current_time_correction_id"()
              AND c."status" = 'PENDING' AND c."action" = 'CHANGE'
              AND c."organization_id" = "time_entries"."organization_id"
              AND c."account_id" = "time_entries"."account_id"
              AND c."employee_id" = "time_entries"."employee_id"
              AND c."entry_id" = "time_entries"."id"
              AND c."kind" = "time_entries"."kind"
              AND c."started_at" = "time_entries"."started_at"
              AND c."ended_at" = "time_entries"."ended_at"
              AND c."note" IS NOT DISTINCT FROM "time_entries"."note"
        )
    );

CREATE POLICY correction_decision_delete ON "public"."time_entries"
    FOR DELETE
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND EXISTS (
            SELECT 1 FROM "public"."time_corrections" c
            WHERE c."id" = "public"."current_time_correction_id"()
              AND c."status" = 'PENDING' AND c."action" = 'REMOVE'
              AND c."organization_id" = "time_entries"."organization_id"
              AND c."account_id" = "time_entries"."account_id"
              AND c."employee_id" = "time_entries"."employee_id"
              AND c."entry_id" = "time_entries"."id"
        )
    );

-- ── Zatwierdzone miesiące ─────────────────────────────────────────────────────────────────────────
ALTER TABLE "public"."timesheets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."timesheets" FORCE ROW LEVEL SECURITY;

CREATE POLICY timesheets_owner_select ON "public"."timesheets"
    FOR SELECT
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND "account_id" = "public"."current_account_id"()
    );

CREATE POLICY timesheets_team_select ON "public"."timesheets"
    FOR SELECT
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND "public"."is_in_team_scope"("employee_id")
    );

CREATE POLICY timesheets_approval_insert ON "public"."timesheets"
    FOR INSERT
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "public"."is_timesheet_approval"()
        AND "public"."is_in_team_scope"("employee_id")
        AND "status" = 'APPROVED'
        AND "approved_by_account_id" = "public"."current_account_id"()
    );

CREATE POLICY timesheets_approval_update ON "public"."timesheets"
    FOR UPDATE
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND "public"."is_timesheet_approval"()
        AND "public"."is_in_team_scope"("employee_id")
    )
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "public"."is_timesheet_approval"()
        AND "public"."is_in_team_scope"("employee_id")
        AND CASE WHEN "status" = 'APPROVED'
              THEN "approved_by_account_id" = "public"."current_account_id"()
              ELSE "reopened_by_account_id" = "public"."current_account_id"()
            END
    );

-- Zatwierdzony miesiąc można tylko otworzyć ponownie, a otwarty tylko zatwierdzić z wyższym numerem.
CREATE FUNCTION "public"."guard_timesheet_update"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
    OR NEW."employee_id" IS DISTINCT FROM OLD."employee_id"
    OR NEW."month" IS DISTINCT FROM OLD."month"
    OR NEW."account_id" IS DISTINCT FROM OLD."account_id"
  THEN
    RAISE EXCEPTION 'Miesiąc nie może zmienić osoby ani okresu';
  END IF;
  IF NEW."status" = OLD."status" THEN
    RAISE EXCEPTION 'Zatwierdzony miesiąc zmienia się tylko przez ponowne otwarcie i zatwierdzenie';
  END IF;
  IF NEW."resource_version" <> OLD."resource_version" + 1 THEN
    RAISE EXCEPTION 'Wersja miesiąca musi rosnąć o 1';
  END IF;
  IF NEW."status" = 'REOPENED' AND (
    NEW."revision" <> OLD."revision"
    OR NEW."days" IS DISTINCT FROM OLD."days"
    OR NEW."totals" IS DISTINCT FROM OLD."totals"
    OR NEW."approved_by_account_id" IS DISTINCT FROM OLD."approved_by_account_id"
    OR NEW."approved_at" IS DISTINCT FROM OLD."approved_at"
  ) THEN
    RAISE EXCEPTION 'Ponowne otwarcie nie zmienia ostatniego zatwierdzenia';
  END IF;
  IF NEW."status" = 'APPROVED' AND NEW."revision" <> OLD."revision" + 1 THEN
    RAISE EXCEPTION 'Numer zatwierdzenia musi rosnąć o 1';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "timesheets_update_guard"
  BEFORE UPDATE ON "public"."timesheets"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."guard_timesheet_update"();

-- ── Zamknięty miesiąc ─────────────────────────────────────────────────────────────────────────────
-- Zmiana wpisu i zgłoszenie poprawki biorą współdzieloną blokadę osoby, a zatwierdzenie wyłączną
-- (lockEmployeeTime w @timotime/db). Zmiana w trakcie zatwierdzania czeka więc na jego koniec i widzi zamknięty miesiąc.
CREATE FUNCTION "public"."assert_timesheet_open"(
  "target_organization_id" uuid,
  "target_employee_id" uuid,
  "range_start" timestamptz,
  "range_end" timestamptz
) RETURNS void
  LANGUAGE plpgsql VOLATILE
  AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended("target_organization_id"::text || ':' || "target_employee_id"::text, 0)
  );
  IF EXISTS (
    SELECT 1 FROM "public"."timesheets" t
    WHERE t."organization_id" = "target_organization_id"
      AND t."employee_id" = "target_employee_id"
      AND t."status" = 'APPROVED'
      AND "range_start" < t."period_end"
      AND ("range_end" IS NULL OR "range_end" > t."period_start" OR "range_start" >= t."period_start")
  ) THEN
    RAISE EXCEPTION 'TIMESHEET_CLOSED: miesiąc jest zatwierdzony, wpisów nie da się zmienić';
  END IF;
END;
$$;

CREATE FUNCTION "public"."guard_time_entry_closed_month"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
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

CREATE TRIGGER "time_entries_closed_month_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "public"."time_entries"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."guard_time_entry_closed_month"();

CREATE FUNCTION "public"."guard_time_correction_closed_month"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW."original_started_at" IS NOT NULL THEN
    PERFORM "public"."assert_timesheet_open"(
      NEW."organization_id", NEW."employee_id", NEW."original_started_at", NEW."original_ended_at"
    );
  END IF;
  IF NEW."started_at" IS NOT NULL THEN
    PERFORM "public"."assert_timesheet_open"(NEW."organization_id", NEW."employee_id", NEW."started_at", NEW."ended_at");
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "time_corrections_closed_month_guard"
  BEFORE INSERT ON "public"."time_corrections"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."guard_time_correction_closed_month"();

-- ── Skrzynka nadawcza zdarzeń (jak w HiraHR, ADR-0045 i ADR-0105) ─────────────────────────────────
CREATE FUNCTION "public"."guard_outbox_event_immutable"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
    OR NEW."type" IS DISTINCT FROM OLD."type"
    OR NEW."version" IS DISTINCT FROM OLD."version"
    OR NEW."resource_type" IS DISTINCT FROM OLD."resource_type"
    OR NEW."resource_id" IS DISTINCT FROM OLD."resource_id"
    OR NEW."resource_version" IS DISTINCT FROM OLD."resource_version"
    OR NEW."payload" IS DISTINCT FROM OLD."payload"
    OR NEW."occurred_at" IS DISTINCT FROM OLD."occurred_at"
  THEN
    RAISE EXCEPTION 'Koperta zdarzenia w outbox_events jest niezmienna';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "outbox_events_immutable_envelope"
  BEFORE UPDATE ON "public"."outbox_events"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."guard_outbox_event_immutable"();

ALTER TABLE "public"."outbox_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."outbox_events" FORCE ROW LEVEL SECURITY;

-- Zdarzenie miesiąca powstaje tylko w transakcji zatwierdzania albo ponownego otwarcia.
CREATE POLICY outbox_approval_insert ON "public"."outbox_events"
    FOR INSERT
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "public"."is_timesheet_approval"()
    );

CREATE POLICY outbox_organization_select ON "public"."outbox_events"
    FOR SELECT
    USING (
        "organization_id" = "public"."current_organization_id"()
        AND "public"."is_timesheet_approval"()
    );

CREATE POLICY outbox_worker_select ON "public"."outbox_events"
    FOR SELECT
    USING ("public"."is_outbox_worker"());

CREATE POLICY outbox_worker_update ON "public"."outbox_events"
    FOR UPDATE
    USING ("public"."is_outbox_worker"())
    WITH CHECK ("public"."is_outbox_worker"());
