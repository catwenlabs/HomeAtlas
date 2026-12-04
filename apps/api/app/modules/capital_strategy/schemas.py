"""Pydantic v2 persistence schemas for Capital Strategy Lab.

Core calculation runs in the frontend; the backend validates and persists
strategy/scenario/node documents per household.
"""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

CapitalDayCount = Literal["ACT_365", "ACT_360"]
DepositDayCount = Literal["ACT_365", "ACT_360", "MONTHLY_12"]
RateDirection = Literal["SOURCE_TO_TARGET", "TARGET_TO_SOURCE"]
FeeType = Literal["NONE", "FIXED", "PERCENTAGE"]
FeeSide = Literal["SOURCE", "TARGET"]
DateMode = Literal["AUTO_CHAIN", "FIXED"]
DepositDurationPreset = Literal["7D", "14D", "1M", "3M", "6M", "1Y", "CUSTOM_DAYS", "CUSTOM_DATE"]
ValuationDateMode = Literal["AUTO_LATEST", "FIXED"]


class CapitalNodeSchema(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str = Field(min_length=1, max_length=64)
    type: Literal["CAPITAL"] = "CAPITAL"
    name: str = Field(default="", max_length=120)
    amount: str = Field(default="", max_length=40)
    currency: str = Field(min_length=3, max_length=3)
    annual_cost_rate_percent: str = Field(default="0", alias="annualCostRatePercent")
    start_date: str = Field(default="", alias="startDate")
    day_count_convention: CapitalDayCount = Field(default="ACT_365", alias="dayCountConvention")
    note: str | None = Field(default=None, max_length=500)


class ExchangeNodeSchema(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str = Field(min_length=1, max_length=64)
    type: Literal["EXCHANGE"] = "EXCHANGE"
    name: str = Field(default="", max_length=120)
    bank_name: str | None = Field(default=None, max_length=100, alias="bankName")
    enabled: bool = True
    source_currency: str = Field(min_length=3, max_length=3, alias="sourceCurrency")
    target_currency: str = Field(min_length=3, max_length=3, alias="targetCurrency")
    input_amount: str | None = Field(default=None, alias="inputAmount")
    rate: str = Field(default="", max_length=40)
    rate_direction: RateDirection = Field(default="SOURCE_TO_TARGET", alias="rateDirection")
    fee_type: FeeType = Field(default="NONE", alias="feeType")
    fee_value: str = Field(default="0", alias="feeValue")
    fee_side: FeeSide = Field(default="SOURCE", alias="feeSide")
    date_mode: DateMode = Field(default="AUTO_CHAIN", alias="dateMode")
    offset_days: int = Field(default=0, alias="offsetDays")
    fixed_date: str | None = Field(default=None, alias="fixedDate")
    note: str | None = Field(default=None, max_length=500)


class DepositNodeSchema(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str = Field(min_length=1, max_length=64)
    type: Literal["DEPOSIT"] = "DEPOSIT"
    name: str = Field(default="", max_length=120)
    bank_name: str | None = Field(default=None, max_length=100, alias="bankName")
    enabled: bool = True
    currency: str = Field(min_length=3, max_length=3)
    principal_amount: str | None = Field(default=None, alias="principalAmount")
    annual_rate_percent: str = Field(default="0", alias="annualRatePercent")
    duration_preset: DepositDurationPreset = Field(alias="durationPreset")
    custom_days: int | None = Field(default=None, alias="customDays")
    custom_maturity_date: str | None = Field(default=None, alias="customMaturityDate")
    day_count_convention: DepositDayCount = Field(default="ACT_365", alias="dayCountConvention")
    date_mode: DateMode = Field(default="AUTO_CHAIN", alias="dateMode")
    offset_days: int = Field(default=0, alias="offsetDays")
    fixed_date: str | None = Field(default=None, alias="fixedDate")
    note: str | None = Field(default=None, max_length=500)


OperationNodeSchema = Annotated[
    ExchangeNodeSchema | DepositNodeSchema,
    Field(discriminator="type"),
]


class ScenarioSchema(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    note: str | None = Field(default=None, max_length=500)
    enabled: bool = True
    locked: bool = False
    capital: CapitalNodeSchema
    nodes: list[OperationNodeSchema] = Field(default_factory=list)
    valuation_date_mode: ValuationDateMode = Field(default="AUTO_LATEST", alias="valuationDateMode")
    fixed_valuation_date: str | None = Field(default=None, alias="fixedValuationDate")


class CapitalStrategyCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    scenarios: list[ScenarioSchema] = Field(default_factory=list)


class CapitalStrategyUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    scenarios: list[ScenarioSchema] | None = None


class CapitalStrategyRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    household_id: UUID
    name: str
    description: str | None
    scenarios: list[ScenarioSchema]
    created_at: datetime
    updated_at: datetime
