"""Pydantic schemas for the ledger API (COA, Journal Entries, Trial Balance)."""

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class LedgerAccountRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    household_id: UUID
    code: str
    name: str
    account_class: str
    normal_balance: str
    parent_id: UUID | None
    system_role: str | None
    is_system: bool
    is_active: bool
    base_balance: Decimal = Decimal("0")
    created_at: datetime
    updated_at: datetime


class JournalEntryLineRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    line_no: int
    ledger_account_id: UUID
    ledger_account_code: str
    ledger_account_name: str
    account_class: str
    currency: str
    debit_amount: Decimal
    credit_amount: Decimal
    exchange_rate: Decimal
    base_debit: Decimal
    base_credit: Decimal
    memo: str | None


class JournalEntryRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    household_id: UUID
    entry_no: str
    entry_date: datetime
    status: str
    source_type: str
    source_id: UUID | None
    reverses_entry_id: UUID | None
    base_currency: str
    description: str | None
    posted_at: datetime
    created_at: datetime
    lines: list[JournalEntryLineRead]


class TrialBalanceItem(BaseModel):
    ledger_account_id: UUID
    code: str
    name: str
    account_class: str
    normal_balance: str
    total_base_debit: Decimal
    total_base_credit: Decimal
    normal_side_balance: Decimal


class TrialBalanceRead(BaseModel):
    base_currency: str
    as_of: date | None
    total_debit: Decimal
    total_credit: Decimal
    is_balanced: bool
    items: list[TrialBalanceItem]
