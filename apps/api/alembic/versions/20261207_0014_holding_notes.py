"""holding notes: create finance.holding_notes table for per-position remarks

Revision ID: 0014_holding_notes
Revises: 0013_capital_strategies
Create Date: 2026-12-07
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0014_holding_notes"
down_revision: str | None = "0013_capital_strategies"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "holding_notes",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "household_id",
            sa.Uuid(),
            sa.ForeignKey("core.households.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "investment_id",
            sa.Uuid(),
            sa.ForeignKey("finance.investments.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("market", sa.String(10), nullable=False),
        sa.Column("symbol", sa.String(20), nullable=False),
        sa.Column("remark", sa.Text(), nullable=False),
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
        sa.CheckConstraint("market IN ('SH', 'SZ', 'HK', 'US')", name="market_valid"),
        sa.UniqueConstraint("investment_id", "market", "symbol", name="uq_holding_notes_position"),
        sa.Index("ix_holding_notes_household", "household_id"),
        schema="finance",
    )

    # Preserve any legacy holding remarks if present.
    op.execute(
        """
        INSERT INTO finance.holding_notes (
            id, household_id, investment_id, market, symbol, remark, created_at, updated_at
        )
        SELECT
            gen_random_uuid(),
            h.household_id,
            h.investment_id,
            h.market,
            h.symbol,
            btrim(h.remark),
            h.created_at,
            h.updated_at
        FROM finance.holdings h
        WHERE h.remark IS NOT NULL AND btrim(h.remark) <> ''
        ON CONFLICT (investment_id, market, symbol) DO NOTHING
        """
    )


def downgrade() -> None:
    op.drop_table("holding_notes", schema="finance")
