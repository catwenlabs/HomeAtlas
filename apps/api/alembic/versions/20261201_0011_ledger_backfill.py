"""ledger backfill: populate COA bindings and historical entries, lock NOT NULL

Revision ID: 0011_ledger_backfill
Revises: 0010_ledger_core
Create Date: 2026-12-01
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.modules.ledger.backfill import backfill_ledger

revision: str = "0011_ledger_backfill"
down_revision: str | None = "0010_ledger_core"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    connection = op.get_bind()
    backfill_ledger(connection)

    op.alter_column(
        "accounts",
        "ledger_account_id",
        existing_type=sa.Uuid(),
        nullable=False,
        schema="core",
    )
    op.alter_column(
        "categories",
        "ledger_account_id",
        existing_type=sa.Uuid(),
        nullable=False,
        schema="finance",
    )
    op.alter_column(
        "loans",
        "ledger_account_id",
        existing_type=sa.Uuid(),
        nullable=False,
        schema="finance",
    )


def downgrade() -> None:
    op.alter_column(
        "loans",
        "ledger_account_id",
        existing_type=sa.Uuid(),
        nullable=True,
        schema="finance",
    )
    op.alter_column(
        "categories",
        "ledger_account_id",
        existing_type=sa.Uuid(),
        nullable=True,
        schema="finance",
    )
    op.alter_column(
        "accounts",
        "ledger_account_id",
        existing_type=sa.Uuid(),
        nullable=True,
        schema="core",
    )
