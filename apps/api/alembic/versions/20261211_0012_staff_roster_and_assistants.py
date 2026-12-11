"""Roster-only doctors, assistant_profiles table, visits.assistant_id, and initial roster seed.

Revision ID: 20261211_0012
Revises: 20261204_0011
Create Date: 2026-12-11
"""

from alembic import op

revision = "20261211_0012"
down_revision = "20261204_0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE doctor_profiles
          ALTER COLUMN user_id DROP NOT NULL,
          ADD COLUMN IF NOT EXISTS display_name varchar(160)
        """
    )
    op.execute(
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
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_assistant_profiles_org
          ON assistant_profiles (organization_id)
        """
    )
    op.execute(
        """
        ALTER TABLE visits
          ADD COLUMN IF NOT EXISTS assistant_id uuid REFERENCES assistant_profiles(id) ON DELETE RESTRICT
        """
    )
    op.execute(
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
    op.execute(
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


def downgrade() -> None:
    op.execute("ALTER TABLE visits DROP COLUMN IF EXISTS assistant_id")
    op.execute("DROP TABLE IF EXISTS assistant_profiles")
    op.execute("ALTER TABLE doctor_profiles DROP COLUMN IF EXISTS display_name")
