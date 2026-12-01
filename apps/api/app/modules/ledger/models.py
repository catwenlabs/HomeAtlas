"""ORM models for the double-entry ledger schema (ledger.*)."""

from datetime import datetime
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import (
    CHAR,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base


class LedgerAccount(Base):
    """Unified Chart of Accounts across all 5 accounting classes."""

    __tablename__ = "ledger_accounts"
    __table_args__ = (
        UniqueConstraint("household_id", "code", name="uq_ledger_accounts_household_code"),
        UniqueConstraint(
            "household_id", "system_role", name="uq_ledger_accounts_household_system_role"
        ),
        CheckConstraint(
            "account_class IN ('asset', 'liability', 'equity', 'income', 'expense')",
            name="class_valid",
        ),
        CheckConstraint(
            "(account_class IN ('asset', 'expense') AND normal_balance = 'debit') OR "
            "(account_class IN ('liability', 'equity', 'income') AND normal_balance = 'credit')",
            name="normal_balance_valid",
        ),
        CheckConstraint("parent_id IS NULL OR parent_id <> id", name="parent_not_self"),
        Index("ix_ledger_accounts_household_class", "household_id", "account_class"),
        Index("ix_ledger_accounts_parent", "parent_id"),
        {"schema": "ledger"},
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    household_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("core.households.id"), nullable=False
    )
    code: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    account_class: Mapped[str] = mapped_column(String(16), nullable=False)
    normal_balance: Mapped[str] = mapped_column(String(8), nullable=False)
    parent_id: Mapped[UUID | None] = mapped_column(
        Uuid, ForeignKey("ledger.ledger_accounts.id"), nullable=True
    )
    system_role: Mapped[str | None] = mapped_column(String(40), nullable=True)
    is_system: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )


class JournalEntry(Base):
    """Immutable posted accounting voucher header."""

    __tablename__ = "journal_entries"
    __table_args__ = (
        UniqueConstraint("household_id", "entry_no", name="uq_journal_entries_household_entry_no"),
        CheckConstraint("status IN ('posted', 'reversed')", name="status_valid"),
        CheckConstraint(
            "source_type IN ("
            "'transaction', 'transfer', 'opening_balance', "
            "'loan_disburse', 'loan_repay', 'loan_settle', "
            "'investment_redeem', 'trade', 'fx_reval', 'reversal', 'manual'"
            ")",
            name="source_type_valid",
        ),
        CheckConstraint(
            "reverses_entry_id IS NULL OR reverses_entry_id <> id", name="reverses_not_self"
        ),
        Index(
            "uq_journal_entries_reverses_once",
            "reverses_entry_id",
            unique=True,
            postgresql_where=text("reverses_entry_id IS NOT NULL"),
        ),
        Index("ix_journal_entries_household_date", "household_id", "entry_date"),
        Index("ix_journal_entries_source", "household_id", "source_type", "source_id"),
        {"schema": "ledger"},
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    household_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("core.households.id"), nullable=False
    )
    entry_no: Mapped[str] = mapped_column(String(64), nullable=False)
    entry_date: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default="posted", server_default="posted"
    )
    source_type: Mapped[str] = mapped_column(String(32), nullable=False)
    source_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    reverses_entry_id: Mapped[UUID | None] = mapped_column(
        Uuid, ForeignKey("ledger.journal_entries.id"), nullable=True
    )
    base_currency: Mapped[str] = mapped_column(
        CHAR(3), ForeignKey("core.currencies.code"), nullable=False
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    posted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class JournalEntryLine(Base):
    """Append-only debit/credit line of a journal entry."""

    __tablename__ = "journal_entry_lines"
    __table_args__ = (
        UniqueConstraint("journal_entry_id", "line_no", name="uq_journal_entry_lines_entry_line"),
        CheckConstraint("line_no >= 1", name="line_no_positive"),
        CheckConstraint("exchange_rate > 0", name="rate_positive"),
        CheckConstraint(
            "(debit_amount > 0 AND credit_amount = 0) OR (credit_amount > 0 AND debit_amount = 0)",
            name="one_sided_orig",
        ),
        CheckConstraint(
            "(debit_amount > 0 AND base_debit >= 0 AND base_credit = 0) OR "
            "(credit_amount > 0 AND base_credit >= 0 AND base_debit = 0)",
            name="one_sided_base",
        ),
        Index("ix_journal_entry_lines_account_currency", "ledger_account_id", "currency"),
        Index("ix_journal_entry_lines_entry", "journal_entry_id"),
        {"schema": "ledger"},
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    journal_entry_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("ledger.journal_entries.id", ondelete="RESTRICT"), nullable=False
    )
    line_no: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    ledger_account_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("ledger.ledger_accounts.id", ondelete="RESTRICT"), nullable=False
    )
    currency: Mapped[str] = mapped_column(
        CHAR(3), ForeignKey("core.currencies.code"), nullable=False
    )
    debit_amount: Mapped[Decimal] = mapped_column(
        Numeric(24, 8), nullable=False, default=Decimal("0"), server_default="0"
    )
    credit_amount: Mapped[Decimal] = mapped_column(
        Numeric(24, 8), nullable=False, default=Decimal("0"), server_default="0"
    )
    exchange_rate: Mapped[Decimal] = mapped_column(
        Numeric(24, 12), nullable=False, default=Decimal("1"), server_default="1"
    )
    base_debit: Mapped[Decimal] = mapped_column(
        Numeric(24, 8), nullable=False, default=Decimal("0"), server_default="0"
    )
    base_credit: Mapped[Decimal] = mapped_column(
        Numeric(24, 8), nullable=False, default=Decimal("0"), server_default="0"
    )
    memo: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
