"""Appointment times were stored as Cairo wall-clock labelled as UTC; convert them to real instants.

Staff enter booking times in Africa/Cairo. The API previously saved those wall-clock values with a
UTC label, so every stored booking is two hours late (in winter). This re-interprets the stored
wall-clock as Cairo time. Run once.

Revision ID: 20261211_0013
Revises: 20261211_0012
Create Date: 2026-12-11
"""

from alembic import op

revision = "20261211_0013"
down_revision = "20261211_0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        UPDATE appointments
           SET starts_at = (starts_at AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo',
               ends_at = (ends_at AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo'
        """
    )


def downgrade() -> None:
    op.execute(
        """
        UPDATE appointments
           SET starts_at = (starts_at AT TIME ZONE 'Africa/Cairo') AT TIME ZONE 'UTC',
               ends_at = (ends_at AT TIME ZONE 'Africa/Cairo') AT TIME ZONE 'UTC'
        """
    )
