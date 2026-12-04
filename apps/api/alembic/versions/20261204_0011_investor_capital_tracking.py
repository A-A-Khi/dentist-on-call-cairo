"""Investor capital tracking tables (outside operating P&L).

Revision ID: 20261204_0011
Revises: 20261125_0010
Create Date: 2026-12-04
"""

from alembic import op

revision = "20261204_0011"
down_revision = "20261125_0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        DO $$ BEGIN
          CREATE TYPE investor_event_kind AS ENUM (
            'CONTRIBUTION', 'WITHDRAWAL', 'PAYOUT'
          );
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$
        """
    )
    op.execute(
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
    op.execute(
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
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_investor_events_org_investor_date
          ON investor_events (organization_id, investor_id, effective_on)
        """
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_investor_events_org_investor_date")
    op.execute("DROP TABLE IF EXISTS investor_events")
    op.execute("DROP TABLE IF EXISTS investors")
    op.execute("DROP TYPE IF EXISTS investor_event_kind")
