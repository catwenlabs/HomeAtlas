"""capital strategies: create finance.capital_strategies table

Revision ID: 0013_capital_strategies
Revises: 0012_loan_repayments
Create Date: 2026-12-03
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0013_capital_strategies"
down_revision: str | None = "0012_loan_repayments"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "capital_strategies",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "household_id",
            sa.Uuid(),
            sa.ForeignKey("core.households.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column(
            "scenarios",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        schema="finance",
    )
    op.create_index(
        "ix_capital_strategies_household_updated",
        "capital_strategies",
        ["household_id", "updated_at"],
        schema="finance",
    )


def downgrade() -> None:
    op.drop_index(
        "ix_capital_strategies_household_updated",
        table_name="capital_strategies",
        schema="finance",
    )
    op.drop_table("capital_strategies", schema="finance")
