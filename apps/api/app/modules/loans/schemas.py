"""Pydantic schemas for loans (asset-design sections 4.3, 6.4)."""

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.enums import RepaymentType

Name = Annotated[str, Field(min_length=1, max_length=100)]
CurrencyCode = Annotated[str, Field(pattern=r"^[A-Za-z]{3}$")]


class LoanCreate(BaseModel):
    name: Name
    institution: Annotated[str | None, Field(max_length=100)] = None
    principal: Annotated[Decimal, Field(gt=0)]
    currency: CurrencyCode = "CNY"
    annual_rate: Annotated[Decimal, Field(ge=0)]
    start_date: date
    end_date: date | None = None
    due_day: Annotated[int | None, Field(ge=1, le=31)] = None
    repayment_type: RepaymentType
    linked_account_id: UUID | None = None
    disburse_to_account_id: UUID | None = None
    exchange_rate: Annotated[Decimal, Field(gt=0)] | None = None
    remaining_principal: Annotated[Decimal, Field(ge=0)] | None = None
    remark: Annotated[str | None, Field(max_length=500)] = None

    @field_validator("currency")
    @classmethod
    def _upper_currency(cls, value: str) -> str:
        return value.upper()

    @model_validator(mode="after")
    def _remaining_within_principal(self) -> Self:
        if self.remaining_principal is not None and self.remaining_principal > self.principal:
            raise ValueError("remaining_principal cannot exceed principal")
        if (
            self.disburse_to_account_id is not None
            and self.remaining_principal is not None
            and self.remaining_principal != self.principal
        ):
            raise ValueError(
                "remaining_principal must equal principal when disbursing to an account"
            )
        return self


class LoanUpdate(BaseModel):
    name: Name | None = None
    institution: Annotated[str | None, Field(max_length=100)] = None
    annual_rate: Annotated[Decimal | None, Field(ge=0)] = None
    end_date: date | None = None
    due_day: Annotated[int | None, Field(ge=1, le=31)] = None
    repayment_type: RepaymentType | None = None
    linked_account_id: UUID | None = None
    remaining_principal: Annotated[Decimal | None, Field(ge=0)] = None
    remark: Annotated[str | None, Field(max_length=500)] = None


class LoanSettle(BaseModel):
    settled_date: date


class LoanRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    household_id: UUID
    name: str
    institution: str | None
    principal: Decimal
    currency: str
    base_amount: Decimal | None = None
    base_currency: str | None = None
    exchange_rate: Decimal | None = None
    annual_rate: Decimal
    start_date: date
    end_date: date | None
    due_day: int | None
    repayment_type: str
    linked_account_id: UUID | None
    ledger_account_id: UUID | None = None
    remaining_principal: Decimal
    status: str
    settled_date: date | None
    remark: str | None
    created_at: datetime
    updated_at: datetime

    # Derived display field: daily interest at the current rate.
    daily_interest: Decimal | None = None


class LoanRepaymentCreate(BaseModel):
    from_account_id: UUID
    principal_amount: Annotated[Decimal, Field(ge=0)] = Decimal("0")
    interest_amount: Annotated[Decimal, Field(ge=0)] = Decimal("0")
    payment_date: date | None = None
    exchange_rate: Annotated[Decimal, Field(gt=0)] | None = None
    description: Annotated[str | None, Field(max_length=255)] = None

    @model_validator(mode="after")
    def _total_positive(self) -> Self:
        if self.principal_amount + self.interest_amount <= 0:
            raise ValueError("principal_amount + interest_amount must be positive")
        return self


class LoanRepaymentReverse(BaseModel):
    occurred_at: datetime | None = None
    reason: Annotated[str | None, Field(max_length=255)] = None


class LoanRepaymentRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    household_id: UUID
    loan_id: UUID
    from_account_id: UUID
    currency: str
    principal_amount: Decimal
    interest_amount: Decimal
    total_amount: Decimal
    base_currency: str
    exchange_rate: Decimal
    base_principal: Decimal
    base_interest: Decimal
    base_total: Decimal
    payment_date: date
    description: str | None
    status: str
    journal_entry_id: UUID
    reversal_entry_id: UUID | None
    reversed_at: datetime | None
    created_at: datetime
