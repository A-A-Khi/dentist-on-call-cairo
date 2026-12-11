from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint

from app.core.config import get_settings
from app.routers.admin import router as admin_router
from app.routers.appointments import router as appointments_router
from app.routers.assistants import router as assistants_router
from app.routers.audit import router as audit_router
from app.routers.auth import router as auth_router
from app.routers.case_streams import router as case_streams_router
from app.routers.dashboard import router as dashboard_router
from app.routers.doctors import router as doctors_router
from app.routers.financials import router as financials_router
from app.routers.health import router as health_router
from app.routers.integrations import router as integrations_router
from app.routers.patients import router as patients_router
from app.routers.reports import router as reports_router
from app.routers.visits import router as visits_router


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Reserve startup/shutdown hooks for managed resources."""
    import logging

    log = logging.getLogger("app.startup")
    try:
        from sqlalchemy import text

        from app.database.session import engine

        # Safe additive schema patches for hosted DBs (create_all / Alembic may lag).
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    ALTER TABLE case_streams
                      ADD COLUMN IF NOT EXISTS referral_percent integer NOT NULL DEFAULT 0
                    """
                )
            )
            conn.execute(
                text(
                    """
                    ALTER TABLE visits
                      ADD COLUMN IF NOT EXISTS source_stream_id uuid
                      REFERENCES case_streams(id) ON DELETE SET NULL
                    """
                )
            )
            conn.execute(
                text(
                    """
                    ALTER TABLE visits
                      ADD COLUMN IF NOT EXISTS case_cost_minor bigint NOT NULL DEFAULT 0
                    """
                )
            )
            conn.execute(
                text(
                    """
                    ALTER TABLE visits
                      ADD COLUMN IF NOT EXISTS case_cost_note varchar(160)
                    """
                )
            )
            conn.execute(
                text(
                    """
                    ALTER TABLE visits
                      ADD COLUMN IF NOT EXISTS doctor_share_percent integer NOT NULL DEFAULT 35,
                      ADD COLUMN IF NOT EXISTS assistant_share_percent integer NOT NULL DEFAULT 15,
                      ADD COLUMN IF NOT EXISTS referral_share_percent integer NOT NULL DEFAULT 0,
                      ADD COLUMN IF NOT EXISTS org_share_percent integer NOT NULL DEFAULT 50
                    """
                )
            )
            conn.execute(
                text(
                    """
                    ALTER TABLE visits
                      ADD COLUMN IF NOT EXISTS external_source varchar(64),
                      ADD COLUMN IF NOT EXISTS external_ref varchar(128)
                    """
                )
            )
            conn.execute(
                text(
                    """
                    ALTER TABLE doctor_profiles
                      ALTER COLUMN user_id DROP NOT NULL,
                      ADD COLUMN IF NOT EXISTS display_name varchar(160)
                    """
                )
            )
            conn.execute(
                text(
                    """
                    CREATE TABLE IF NOT EXISTS assistant_profiles (
                      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
                      organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
                      display_name varchar(160) NOT NULL,
                      phone varchar(32),
                      is_active boolean NOT NULL DEFAULT true,
                      created_at timestamptz NOT NULL DEFAULT now(),
                      updated_at timestamptz NOT NULL DEFAULT now()
                    )
                    """
                )
            )
            conn.execute(
                text(
                    """
                    ALTER TABLE visits
                      ADD COLUMN IF NOT EXISTS assistant_id uuid REFERENCES assistant_profiles(id) ON DELETE RESTRICT
                    """
                )
            )
            conn.execute(
                text(
                    """
                    INSERT INTO doctor_profiles (id, organization_id, user_id, display_name, doctor_code, specialization, status, created_at, updated_at)
                    SELECT gen_random_uuid(), o.id, NULL, 'Dr. Mohamed Omar', 'DOC-M-OMAR', 'General Dentistry', 'ACTIVE', now(), now()
                    FROM organizations o
                    WHERE NOT EXISTS (
                      SELECT 1 FROM doctor_profiles d
                      WHERE d.organization_id = o.id
                        AND lower(coalesce(d.display_name, '')) = 'dr. mohamed omar'
                    )
                    """
                )
            )
            conn.execute(
                text(
                    """
                    INSERT INTO assistant_profiles (id, organization_id, display_name, is_active, created_at, updated_at)
                    SELECT gen_random_uuid(), o.id, 'Dr. Baraa', true, now(), now()
                    FROM organizations o
                    WHERE NOT EXISTS (
                      SELECT 1 FROM assistant_profiles a
                      WHERE a.organization_id = o.id
                        AND lower(a.display_name) = 'dr. baraa'
                    )
                    """
                )
            )
            conn.execute(
                text(
                    """
                    CREATE TABLE IF NOT EXISTS _startup_migrations (
                      name varchar(128) PRIMARY KEY,
                      applied_at timestamptz NOT NULL DEFAULT now()
                    )
                    """
                )
            )
            if conn.execute(
                text(
                    """
                    INSERT INTO _startup_migrations (name)
                    VALUES ('20261211_0013_appointment_times_cairo')
                    ON CONFLICT (name) DO NOTHING
                    RETURNING name
                    """
                )
            ).first():
                conn.execute(
                    text(
                        """
                        UPDATE appointments
                           SET starts_at = (starts_at AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo',
                               ends_at = (ends_at AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo'
                        """
                    )
                )
            if conn.execute(
                text(
                    """
                    INSERT INTO _startup_migrations (name)
                    VALUES ('20261211_0014_visit_date_from_booking')
                    ON CONFLICT (name) DO NOTHING
                    RETURNING name
                    """
                )
            ).first():
                conn.execute(
                    text(
                        """
                        UPDATE visits v
                           SET occurred_at = a.starts_at
                          FROM appointments a
                         WHERE v.appointment_id = a.id
                           AND v.occurred_at <> a.starts_at
                        """
                    )
                )
            conn.execute(
                text(
                    "ALTER TABLE visits ADD COLUMN IF NOT EXISTS doctor_share_override_percent integer"
                )
            )
            if conn.execute(
                text(
                    """
                    INSERT INTO _startup_migrations (name)
                    VALUES ('20261211_0015_dec10_custom_split')
                    ON CONFLICT (name) DO NOTHING
                    RETURNING name
                    """
                )
            ).first():
                conn.execute(
                    text(
                        """
                        UPDATE visits
                           SET doctor_share_override_percent = 20,
                               doctor_share_percent = 20,
                               assistant_share_percent = 15,
                               org_share_percent = GREATEST(0, 100 - 20 - 15 - COALESCE(referral_share_percent, 0))
                         WHERE (occurred_at AT TIME ZONE 'Africa/Cairo')::date = DATE '2026-12-10'
                        """
                    )
                )
            conn.execute(
                text(
                    """
                    CREATE UNIQUE INDEX IF NOT EXISTS uq_visits_organization_external
                      ON visits (organization_id, external_source, external_ref)
                      WHERE external_ref IS NOT NULL
                    """
                )
            )
            conn.execute(
                text(
                    """
                    UPDATE visits v
                       SET source_stream_id = p.source_stream_id
                      FROM patients p
                     WHERE v.patient_id = p.id
                       AND v.source_stream_id IS NULL
                       AND p.source_stream_id IS NOT NULL
                    """
                )
            )
            conn.execute(
                text(
                    """
                    DO $$ BEGIN
                      CREATE TYPE investor_event_kind AS ENUM (
                        'CONTRIBUTION', 'WITHDRAWAL', 'PAYOUT'
                      );
                    EXCEPTION WHEN duplicate_object THEN NULL;
                    END $$
                    """
                )
            )
            conn.execute(
                text(
                    """
                    CREATE TABLE IF NOT EXISTS investors (
                      id uuid PRIMARY KEY,
                      organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
                      key varchar(64) NOT NULL,
                      name_en varchar(160) NOT NULL,
                      name_ar varchar(160),
                      is_active boolean NOT NULL DEFAULT true,
                      created_at timestamptz NOT NULL DEFAULT now(),
                      updated_at timestamptz NOT NULL DEFAULT now(),
                      CONSTRAINT uq_investors_organization_key UNIQUE (organization_id, key)
                    )
                    """
                )
            )
            conn.execute(
                text(
                    """
                    CREATE TABLE IF NOT EXISTS investor_events (
                      id uuid PRIMARY KEY,
                      organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
                      investor_id uuid NOT NULL REFERENCES investors(id) ON DELETE RESTRICT,
                      kind investor_event_kind NOT NULL,
                      amount_minor bigint NOT NULL,
                      currency_code varchar(3) NOT NULL DEFAULT 'EGP',
                      effective_on date NOT NULL,
                      note text,
                      created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
                      created_at timestamptz NOT NULL DEFAULT now(),
                      updated_at timestamptz NOT NULL DEFAULT now()
                    )
                    """
                )
            )
            conn.execute(
                text(
                    """
                    CREATE INDEX IF NOT EXISTS ix_investor_events_org_investor_date
                      ON investor_events (organization_id, investor_id, effective_on)
                    """
                )
            )
    except Exception as exc:
        log.warning("Schema forward-compat patch skipped: %s", exc)

    try:
        from app.database.session import SessionLocal
        from app.services.revenue_split import backfill_progressive_doctor_shares

        with SessionLocal() as session:
            months = backfill_progressive_doctor_shares(session)
            session.commit()
            if months:
                log.info("Progressive doctor-share backfill touched %s doctor-month(s)", months)
    except Exception as exc:
        log.warning("Progressive doctor-share backfill skipped: %s", exc)

    try:
        from app.database.session import SessionLocal
        from app.services.investor_profit import ensure_default_investors_for_all_orgs

        with SessionLocal() as session:
            created = ensure_default_investors_for_all_orgs(session)
            session.commit()
            if created:
                log.info("Investor capital seed created %s row(s)", created)
    except Exception as exc:
        log.warning("Investor capital seed skipped: %s", exc)

    if settings.app_env == "development":
        try:
            from sqlalchemy import text

            import app.models  # noqa: F401
            from app.database.base import Base
            from app.database.seed import seed_database
            from app.database.session import engine

            Base.metadata.create_all(bind=engine)
            # Lightweight forward-compat for existing local DBs (create_all does not ALTER).
            with engine.begin() as conn:
                conn.execute(
                    text(
                        """
                        CREATE TABLE IF NOT EXISTS case_streams (
                          id uuid PRIMARY KEY,
                          organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
                          name_en varchar(160) NOT NULL,
                          name_ar varchar(160),
                          referral_percent integer NOT NULL DEFAULT 0,
                          is_active boolean NOT NULL DEFAULT true,
                          created_at timestamptz NOT NULL DEFAULT now(),
                          updated_at timestamptz NOT NULL DEFAULT now(),
                          CONSTRAINT uq_case_streams_organization_name_en UNIQUE (organization_id, name_en)
                        )
                        """
                    )
                )
                conn.execute(
                    text(
                        """
                        ALTER TABLE patients
                          ADD COLUMN IF NOT EXISTS source_stream_id uuid
                          REFERENCES case_streams(id) ON DELETE SET NULL
                        """
                    )
                )
                conn.execute(
                    text(
                        """
                        ALTER TABLE visits
                          ADD COLUMN IF NOT EXISTS source_stream_id uuid
                          REFERENCES case_streams(id) ON DELETE SET NULL
                        """
                    )
                )
                conn.execute(
                    text(
                        """
                        ALTER TABLE case_streams
                          ADD COLUMN IF NOT EXISTS referral_percent integer NOT NULL DEFAULT 0
                        """
                    )
                )
                conn.execute(
                    text(
                        """
                        ALTER TABLE visits
                          ADD COLUMN IF NOT EXISTS case_cost_minor bigint NOT NULL DEFAULT 0,
                          ADD COLUMN IF NOT EXISTS case_cost_note varchar(160),
                          ADD COLUMN IF NOT EXISTS doctor_share_percent integer NOT NULL DEFAULT 35,
                          ADD COLUMN IF NOT EXISTS assistant_share_percent integer NOT NULL DEFAULT 15,
                          ADD COLUMN IF NOT EXISTS referral_share_percent integer NOT NULL DEFAULT 0,
                          ADD COLUMN IF NOT EXISTS org_share_percent integer NOT NULL DEFAULT 50
                        """
                    )
                )
                conn.execute(
                    text(
                        """
                        ALTER TABLE visits
                          ADD COLUMN IF NOT EXISTS external_source varchar(64),
                          ADD COLUMN IF NOT EXISTS external_ref varchar(128)
                        """
                    )
                )
                conn.execute(
                    text(
                        """
                        CREATE UNIQUE INDEX IF NOT EXISTS uq_visits_organization_external
                          ON visits (organization_id, external_source, external_ref)
                          WHERE external_ref IS NOT NULL
                        """
                    )
                )
            if settings.seed_demo_data:
                seed_database()
            else:
                log.info("Skipping demo seed (set SEED_DEMO_DATA=true to enable).")
        except Exception as exc:
            log.warning("Auto initialization skipped: %s", exc)
    yield


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
        response.headers["X-Permitted-Cross-Domain-Policies"] = "none"
        if settings.is_production:
            response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
            response.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
        return response


settings = get_settings()
_docs_enabled = not settings.is_production
app = FastAPI(
    title=settings.app_name,
    version="0.1.0",
    openapi_url="/api/v1/openapi.json" if _docs_enabled else None,
    docs_url="/api/v1/docs" if _docs_enabled else None,
    redoc_url=None,
    lifespan=lifespan,
)

_allowed_origins = [str(settings.web_origin)]
if not settings.is_production:
    _allowed_origins.extend(
        [
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://localhost:3001",
        ]
    )
if settings.extra_web_origins:
    _allowed_origins.extend(o.strip() for o in settings.extra_web_origins.split(",") if o.strip())
# Call-center / doctor PWA (GitHub Pages)
_allowed_origins.extend(
    [
        "https://a-a-khi.github.io",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]
)
# De-dupe while preserving order
_seen: set[str] = set()
_deduped_origins: list[str] = []
for origin in _allowed_origins:
    if origin in _seen:
        continue
    _seen.add(origin)
    _deduped_origins.append(origin)
_allowed_origins = _deduped_origins

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=[
        "Content-Type",
        "Authorization",
        "X-CSRF-Token",
        "X-Integration-Key",
        "X-Request-ID",
        "Accept",
        "Origin",
        "Cache-Control",
    ],
)
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(health_router, prefix="/api/v1")
app.include_router(auth_router, prefix="/api/v1")
app.include_router(admin_router, prefix="/api/v1")
app.include_router(patients_router, prefix="/api/v1")
app.include_router(visits_router, prefix="/api/v1")
app.include_router(appointments_router, prefix="/api/v1")
app.include_router(assistants_router, prefix="/api/v1")
app.include_router(financials_router, prefix="/api/v1")
app.include_router(case_streams_router, prefix="/api/v1")
app.include_router(reports_router, prefix="/api/v1")
app.include_router(doctors_router, prefix="/api/v1")
app.include_router(dashboard_router, prefix="/api/v1")
app.include_router(audit_router, prefix="/api/v1")
app.include_router(integrations_router, prefix="/api/v1")
