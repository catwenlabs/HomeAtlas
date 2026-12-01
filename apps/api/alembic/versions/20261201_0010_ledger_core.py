"""ledger core: double-entry schema, COA, journal entries, triggers, and links

Revision ID: 0010_ledger_core
Revises: 0009_trades_ledger
Create Date: 2026-12-01
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0010_ledger_core"
down_revision: str | None = "0009_trades_ledger"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(sa.text('CREATE SCHEMA IF NOT EXISTS "ledger"'))
    op.execute(sa.text("CREATE SEQUENCE ledger.journal_entry_no_seq"))
    op.execute(sa.text("CREATE SEQUENCE ledger.ledger_account_code_seq"))

    op.create_table(
        "ledger_accounts",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "household_id",
            sa.Uuid(),
            sa.ForeignKey("core.households.id"),
            nullable=False,
        ),
        sa.Column("code", sa.String(32), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("account_class", sa.String(16), nullable=False),
        sa.Column("normal_balance", sa.String(8), nullable=False),
        sa.Column(
            "parent_id",
            sa.Uuid(),
            sa.ForeignKey("ledger.ledger_accounts.id"),
            nullable=True,
        ),
        sa.Column("system_role", sa.String(40), nullable=True),
        sa.Column("is_system", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.UniqueConstraint("household_id", "code", name="uq_ledger_accounts_household_code"),
        sa.UniqueConstraint(
            "household_id", "system_role", name="uq_ledger_accounts_household_system_role"
        ),
        sa.CheckConstraint(
            "account_class IN ('asset', 'liability', 'equity', 'income', 'expense')",
            name="class_valid",
        ),
        sa.CheckConstraint(
            "(account_class IN ('asset', 'expense') AND normal_balance = 'debit') OR "
            "(account_class IN ('liability', 'equity', 'income') AND normal_balance = 'credit')",
            name="normal_balance_valid",
        ),
        sa.CheckConstraint("parent_id IS NULL OR parent_id <> id", name="parent_not_self"),
        schema="ledger",
    )
    op.create_index(
        "ix_ledger_accounts_household_class",
        "ledger_accounts",
        ["household_id", "account_class"],
        schema="ledger",
    )
    op.create_index(
        "ix_ledger_accounts_parent",
        "ledger_accounts",
        ["parent_id"],
        schema="ledger",
    )

    op.create_table(
        "journal_entries",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "household_id",
            sa.Uuid(),
            sa.ForeignKey("core.households.id"),
            nullable=False,
        ),
        sa.Column("entry_no", sa.String(64), nullable=False),
        sa.Column("entry_date", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default=sa.text("'posted'")),
        sa.Column("source_type", sa.String(32), nullable=False),
        sa.Column("source_id", sa.Uuid(), nullable=True),
        sa.Column(
            "reverses_entry_id",
            sa.Uuid(),
            sa.ForeignKey("ledger.journal_entries.id"),
            nullable=True,
        ),
        sa.Column(
            "base_currency",
            sa.CHAR(3),
            sa.ForeignKey("core.currencies.code"),
            nullable=False,
        ),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column(
            "posted_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.UniqueConstraint(
            "household_id", "entry_no", name="uq_journal_entries_household_entry_no"
        ),
        sa.CheckConstraint("status IN ('posted', 'reversed')", name="status_valid"),
        sa.CheckConstraint(
            "source_type IN ("
            "'transaction', 'transfer', 'opening_balance', "
            "'loan_disburse', 'loan_repay', 'loan_settle', "
            "'investment_redeem', 'trade', 'fx_reval', 'reversal', 'manual'"
            ")",
            name="source_type_valid",
        ),
        sa.CheckConstraint(
            "reverses_entry_id IS NULL OR reverses_entry_id <> id",
            name="reverses_not_self",
        ),
        schema="ledger",
    )
    op.create_index(
        "uq_journal_entries_reverses_once",
        "journal_entries",
        ["reverses_entry_id"],
        unique=True,
        postgresql_where=sa.text("reverses_entry_id IS NOT NULL"),
        schema="ledger",
    )
    op.create_index(
        "ix_journal_entries_household_date",
        "journal_entries",
        ["household_id", "entry_date"],
        schema="ledger",
    )
    op.create_index(
        "ix_journal_entries_source",
        "journal_entries",
        ["household_id", "source_type", "source_id"],
        schema="ledger",
    )

    op.create_table(
        "journal_entry_lines",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "journal_entry_id",
            sa.Uuid(),
            sa.ForeignKey("ledger.journal_entries.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("line_no", sa.SmallInteger(), nullable=False),
        sa.Column(
            "ledger_account_id",
            sa.Uuid(),
            sa.ForeignKey("ledger.ledger_accounts.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "currency",
            sa.CHAR(3),
            sa.ForeignKey("core.currencies.code"),
            nullable=False,
        ),
        sa.Column(
            "debit_amount",
            sa.Numeric(24, 8),
            nullable=False,
            server_default=sa.text("0"),
        ),
        sa.Column(
            "credit_amount",
            sa.Numeric(24, 8),
            nullable=False,
            server_default=sa.text("0"),
        ),
        sa.Column(
            "exchange_rate",
            sa.Numeric(24, 12),
            nullable=False,
            server_default=sa.text("1"),
        ),
        sa.Column(
            "base_debit",
            sa.Numeric(24, 8),
            nullable=False,
            server_default=sa.text("0"),
        ),
        sa.Column(
            "base_credit",
            sa.Numeric(24, 8),
            nullable=False,
            server_default=sa.text("0"),
        ),
        sa.Column("memo", sa.String(255), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.UniqueConstraint(
            "journal_entry_id", "line_no", name="uq_journal_entry_lines_entry_line"
        ),
        sa.CheckConstraint("line_no >= 1", name="line_no_positive"),
        sa.CheckConstraint("exchange_rate > 0", name="rate_positive"),
        sa.CheckConstraint(
            "(debit_amount > 0 AND credit_amount = 0) OR (credit_amount > 0 AND debit_amount = 0)",
            name="one_sided_orig",
        ),
        sa.CheckConstraint(
            "(debit_amount > 0 AND base_debit >= 0 AND base_credit = 0) OR "
            "(credit_amount > 0 AND base_credit >= 0 AND base_debit = 0)",
            name="one_sided_base",
        ),
        schema="ledger",
    )
    op.create_index(
        "ix_journal_entry_lines_account_currency",
        "journal_entry_lines",
        ["ledger_account_id", "currency"],
        schema="ledger",
    )
    op.create_index(
        "ix_journal_entry_lines_entry",
        "journal_entry_lines",
        ["journal_entry_id"],
        schema="ledger",
    )

    # Trigger 1: voucher-level base balance + minimum 2 lines
    op.execute(
        sa.text(
            """
            CREATE OR REPLACE FUNCTION ledger.check_journal_entry_balanced()
            RETURNS TRIGGER AS $$
            DECLARE
                v_entry_id UUID;
                v_line_count INT;
                v_sum_debit NUMERIC(24, 8);
                v_sum_credit NUMERIC(24, 8);
            BEGIN
                v_entry_id := COALESCE(NEW.journal_entry_id, OLD.journal_entry_id);
                SELECT COUNT(*), COALESCE(SUM(base_debit), 0), COALESCE(SUM(base_credit), 0)
                  INTO v_line_count, v_sum_debit, v_sum_credit
                  FROM ledger.journal_entry_lines
                 WHERE journal_entry_id = v_entry_id;

                IF v_line_count < 2 THEN
                    RAISE EXCEPTION 'Journal entry % must have at least 2 lines (got %)',
                        v_entry_id, v_line_count;
                END IF;
                IF v_sum_debit <> v_sum_credit THEN
                    RAISE EXCEPTION 'Journal entry % is unbalanced: base_debit=% <> base_credit=%',
                        v_entry_id, v_sum_debit, v_sum_credit;
                END IF;
                RETURN NULL;
            END;
            $$ LANGUAGE plpgsql
            """
        )
    )
    op.execute(
        sa.text(
            """
            CREATE CONSTRAINT TRIGGER trg_journal_entry_lines_balanced
                AFTER INSERT OR UPDATE OR DELETE ON ledger.journal_entry_lines
                DEFERRABLE INITIALLY DEFERRED
                FOR EACH ROW EXECUTE FUNCTION ledger.check_journal_entry_balanced()
            """
        )
    )

    # Trigger 2: forbid empty journal entries without lines
    op.execute(
        sa.text(
            """
            CREATE OR REPLACE FUNCTION ledger.check_journal_entry_has_lines()
            RETURNS TRIGGER AS $$
            DECLARE
                v_line_count INT;
            BEGIN
                SELECT COUNT(*) INTO v_line_count
                  FROM ledger.journal_entry_lines
                 WHERE journal_entry_id = NEW.id;
                IF v_line_count < 2 THEN
                    RAISE EXCEPTION 'Journal entry % must have at least 2 lines (got %)',
                        NEW.id, v_line_count;
                END IF;
                RETURN NULL;
            END;
            $$ LANGUAGE plpgsql
            """
        )
    )
    op.execute(
        sa.text(
            """
            CREATE CONSTRAINT TRIGGER trg_journal_entries_has_lines
                AFTER INSERT ON ledger.journal_entries
                DEFERRABLE INITIALLY DEFERRED
                FOR EACH ROW EXECUTE FUNCTION ledger.check_journal_entry_has_lines()
            """
        )
    )

    # Trigger 3: journal_entry_lines are immutable once inserted
    op.execute(
        sa.text(
            """
            CREATE OR REPLACE FUNCTION ledger.forbid_line_mutation()
            RETURNS TRIGGER AS $$
            BEGIN
                RAISE EXCEPTION 'journal_entry_lines are immutable (entry %); use a reversal entry',
                    COALESCE(NEW.journal_entry_id, OLD.journal_entry_id);
            END;
            $$ LANGUAGE plpgsql
            """
        )
    )
    op.execute(
        sa.text(
            """
            CREATE TRIGGER trg_journal_entry_lines_immutable
                BEFORE UPDATE OR DELETE ON ledger.journal_entry_lines
                FOR EACH ROW EXECUTE FUNCTION ledger.forbid_line_mutation()
            """
        )
    )

    # Trigger 4: enforce same household between journal entry and ledger account
    op.execute(
        sa.text(
            """
            CREATE OR REPLACE FUNCTION ledger.check_line_same_household()
            RETURNS TRIGGER AS $$
            DECLARE
                v_entry_household UUID;
                v_account_household UUID;
            BEGIN
                SELECT household_id INTO v_entry_household
                  FROM ledger.journal_entries WHERE id = NEW.journal_entry_id;
                SELECT household_id INTO v_account_household
                  FROM ledger.ledger_accounts WHERE id = NEW.ledger_account_id;
                IF v_entry_household IS DISTINCT FROM v_account_household THEN
                    RAISE EXCEPTION
                        'Ledger account % (household %) cannot post to entry % (household %)',
                        NEW.ledger_account_id, v_account_household,
                        NEW.journal_entry_id, v_entry_household;
                END IF;
                RETURN NULL;
            END;
            $$ LANGUAGE plpgsql
            """
        )
    )
    op.execute(
        sa.text(
            """
            CREATE CONSTRAINT TRIGGER trg_journal_entry_lines_household
                AFTER INSERT ON ledger.journal_entry_lines
                DEFERRABLE INITIALLY DEFERRED
                FOR EACH ROW EXECUTE FUNCTION ledger.check_line_same_household()
            """
        )
    )

    # Nullable link columns on existing business tables (tightened after backfill).
    op.add_column(
        "accounts",
        sa.Column(
            "ledger_account_id",
            sa.Uuid(),
            sa.ForeignKey("ledger.ledger_accounts.id"),
            nullable=True,
        ),
        schema="core",
    )
    op.create_unique_constraint(
        "uq_accounts_ledger_account_id", "accounts", ["ledger_account_id"], schema="core"
    )

    op.add_column(
        "categories",
        sa.Column(
            "ledger_account_id",
            sa.Uuid(),
            sa.ForeignKey("ledger.ledger_accounts.id"),
            nullable=True,
        ),
        schema="finance",
    )
    op.create_unique_constraint(
        "uq_categories_ledger_account_id", "categories", ["ledger_account_id"], schema="finance"
    )

    op.add_column(
        "loans",
        sa.Column(
            "ledger_account_id",
            sa.Uuid(),
            sa.ForeignKey("ledger.ledger_accounts.id"),
            nullable=True,
        ),
        schema="finance",
    )
    op.create_unique_constraint(
        "uq_loans_ledger_account_id", "loans", ["ledger_account_id"], schema="finance"
    )

    op.add_column(
        "transactions",
        sa.Column(
            "journal_entry_id",
            sa.Uuid(),
            sa.ForeignKey("ledger.journal_entries.id"),
            nullable=True,
        ),
        schema="finance",
    )
    op.create_unique_constraint(
        "uq_transactions_journal_entry_id",
        "transactions",
        ["journal_entry_id"],
        schema="finance",
    )

    op.add_column(
        "transfers",
        sa.Column(
            "journal_entry_id",
            sa.Uuid(),
            sa.ForeignKey("ledger.journal_entries.id"),
            nullable=True,
        ),
        schema="finance",
    )
    op.create_unique_constraint(
        "uq_transfers_journal_entry_id",
        "transfers",
        ["journal_entry_id"],
        schema="finance",
    )


def downgrade() -> None:
    op.drop_constraint(
        "uq_transfers_journal_entry_id", "transfers", schema="finance", type_="unique"
    )
    op.drop_column("transfers", "journal_entry_id", schema="finance")

    op.drop_constraint(
        "uq_transactions_journal_entry_id", "transactions", schema="finance", type_="unique"
    )
    op.drop_column("transactions", "journal_entry_id", schema="finance")

    op.drop_constraint("uq_loans_ledger_account_id", "loans", schema="finance", type_="unique")
    op.drop_column("loans", "ledger_account_id", schema="finance")

    op.drop_constraint(
        "uq_categories_ledger_account_id", "categories", schema="finance", type_="unique"
    )
    op.drop_column("categories", "ledger_account_id", schema="finance")

    op.drop_constraint("uq_accounts_ledger_account_id", "accounts", schema="core", type_="unique")
    op.drop_column("accounts", "ledger_account_id", schema="core")

    op.execute(sa.text("DROP SCHEMA IF EXISTS ledger CASCADE"))
