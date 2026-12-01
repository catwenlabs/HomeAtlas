"""loan repayments: add conversion columns to loans, create loan_repayments, backfill stock loans

Revision ID: 0012_loan_repayments
Revises: 0011_ledger_backfill
Create Date: 2026-12-01
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.modules.ledger.backfill import backfill_loans

revision: str = "0012_loan_repayments"
down_revision: str | None = "0011_ledger_backfill"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "loans",
        sa.Column("base_amount", sa.Numeric(24, 8), nullable=True),
        schema="finance",
    )
    op.add_column(
        "loans",
        sa.Column(
            "base_currency",
            sa.CHAR(3),
            sa.ForeignKey("core.currencies.code"),
            nullable=True,
        ),
        schema="finance",
    )
    op.add_column(
        "loans",
        sa.Column(
            "exchange_rate",
            sa.Numeric(24, 12),
            nullable=True,
            server_default="1",
        ),
        schema="finance",
    )

    op.create_table(
        "loan_repayments",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("household_id", sa.Uuid(), sa.ForeignKey("core.households.id"), nullable=False),
        sa.Column(
            "loan_id",
            sa.Uuid(),
            sa.ForeignKey("finance.loans.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "from_account_id",
            sa.Uuid(),
            sa.ForeignKey("core.accounts.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "currency",
            sa.CHAR(3),
            sa.ForeignKey("core.currencies.code"),
            nullable=False,
        ),
        sa.Column("principal_amount", sa.Numeric(24, 8), nullable=False),
        sa.Column("interest_amount", sa.Numeric(24, 8), nullable=False),
        sa.Column("total_amount", sa.Numeric(24, 8), nullable=False),
        sa.Column(
            "base_currency",
            sa.CHAR(3),
            sa.ForeignKey("core.currencies.code"),
            nullable=False,
        ),
        sa.Column(
            "exchange_rate",
            sa.Numeric(24, 12),
            nullable=False,
            server_default="1",
        ),
        sa.Column("base_principal", sa.Numeric(24, 8), nullable=False),
        sa.Column("base_interest", sa.Numeric(24, 8), nullable=False),
        sa.Column("base_total", sa.Numeric(24, 8), nullable=False),
        sa.Column("payment_date", sa.Date(), nullable=False),
        sa.Column("description", sa.String(255), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="posted"),
        sa.Column(
            "journal_entry_id",
            sa.Uuid(),
            sa.ForeignKey("ledger.journal_entries.id", ondelete="RESTRICT"),
            unique=True,
            nullable=False,
        ),
        sa.Column(
            "reversal_entry_id",
            sa.Uuid(),
            sa.ForeignKey("ledger.journal_entries.id", ondelete="RESTRICT"),
            unique=True,
            nullable=True,
        ),
        sa.Column("reversed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint("principal_amount >= 0", name="repayment_principal_non_negative"),
        sa.CheckConstraint("interest_amount >= 0", name="repayment_interest_non_negative"),
        sa.CheckConstraint("total_amount > 0", name="repayment_total_positive"),
        sa.CheckConstraint(
            "total_amount = principal_amount + interest_amount",
            name="repayment_total_matches_split",
        ),
        sa.CheckConstraint("exchange_rate > 0", name="repayment_rate_positive"),
        sa.CheckConstraint("base_principal >= 0", name="repayment_base_principal_non_negative"),
        sa.CheckConstraint("base_interest >= 0", name="repayment_base_interest_non_negative"),
        sa.CheckConstraint("base_total >= 0", name="repayment_base_total_non_negative"),
        sa.CheckConstraint("status IN ('posted', 'reversed')", name="repayment_status_valid"),
        schema="finance",
    )
    op.create_index(
        "ix_loan_repayments_loan_date",
        "loan_repayments",
        ["loan_id", "payment_date"],
        schema="finance",
    )

    connection = op.get_bind()
    backfill_loans(connection)

    op.alter_column(
        "loans",
        "base_amount",
        existing_type=sa.Numeric(24, 8),
        nullable=False,
        schema="finance",
    )
    op.alter_column(
        "loans",
        "base_currency",
        existing_type=sa.CHAR(3),
        nullable=False,
        schema="finance",
    )
    op.alter_column(
        "loans",
        "exchange_rate",
        existing_type=sa.Numeric(24, 12),
        nullable=False,
        schema="finance",
    )
    op.create_check_constraint(
        "loan_rate_positive",
        "loans",
        "exchange_rate > 0",
        schema="finance",
    )


def downgrade() -> None:
    op.drop_constraint("loan_rate_positive", "loans", schema="finance", type_="check")
    op.drop_index("ix_loan_repayments_loan_date", table_name="loan_repayments", schema="finance")
    op.drop_table("loan_repayments", schema="finance")
    op.drop_column("loans", "exchange_rate", schema="finance")
    op.drop_column("loans", "base_currency", schema="finance")
    op.drop_column("loans", "base_amount", schema="finance")
