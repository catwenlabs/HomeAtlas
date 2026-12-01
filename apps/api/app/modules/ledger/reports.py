"""Financial reports derived directly from the double-entry ledger."""

from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Annotated, Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import and_, case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import get_db
from app.core.enums import JournalEntryStatus, LedgerAccountClass, NormalBalance
from app.core.money import quantize_money
from app.core.responses import success_response
from app.modules.households.dependencies import CurrentHousehold
from app.modules.households.models import Household
from app.modules.households.service import household_today
from app.modules.ledger.models import JournalEntry, JournalEntryLine, LedgerAccount

_ACTIVE_STATUSES = (JournalEntryStatus.POSTED.value, JournalEntryStatus.REVERSED.value)


class CurrencyAmount(BaseModel):
    currency: str
    amount: Decimal


class BalanceSheetItem(BaseModel):
    ledger_account_id: str
    code: str
    name: str
    account_class: str
    balance: Decimal
    currency_balances: list[CurrencyAmount]


class BalanceSheetRead(BaseModel):
    base_currency: str
    as_of: date
    total_assets: Decimal
    total_liabilities: Decimal
    total_equity: Decimal
    net_income: Decimal
    total_liabilities_and_equity: Decimal
    is_balanced: bool
    assets: list[BalanceSheetItem]
    liabilities: list[BalanceSheetItem]
    equity: list[BalanceSheetItem]
    classification_note: str


async def build_balance_sheet(
    session: AsyncSession,
    household: Household,
    *,
    as_of: date | None = None,
) -> dict[str, Any]:
    """Generate a book-value Balance Sheet from posted/reversed ledger lines."""
    effective_date = as_of or household_today(household)
    tz = ZoneInfo(str(household.timezone).strip())
    cutoff = datetime.combine(effective_date + timedelta(days=1), time.min, tzinfo=tz)

    matched_base_debit = case(
        (JournalEntry.id.is_not(None), JournalEntryLine.base_debit),
        else_=Decimal("0"),
    )
    matched_base_credit = case(
        (JournalEntry.id.is_not(None), JournalEntryLine.base_credit),
        else_=Decimal("0"),
    )
    matched_orig_debit = case(
        (JournalEntry.id.is_not(None), JournalEntryLine.debit_amount),
        else_=Decimal("0"),
    )
    matched_orig_credit = case(
        (JournalEntry.id.is_not(None), JournalEntryLine.credit_amount),
        else_=Decimal("0"),
    )

    rows = (
        await session.execute(
            select(
                LedgerAccount.id,
                LedgerAccount.code,
                LedgerAccount.name,
                LedgerAccount.account_class,
                LedgerAccount.normal_balance,
                JournalEntryLine.currency,
                func.coalesce(func.sum(matched_base_debit - matched_base_credit), 0),
                func.coalesce(func.sum(matched_orig_debit - matched_orig_credit), 0),
            )
            .select_from(LedgerAccount)
            .outerjoin(
                JournalEntryLine,
                JournalEntryLine.ledger_account_id == LedgerAccount.id,
            )
            .outerjoin(
                JournalEntry,
                and_(
                    JournalEntry.id == JournalEntryLine.journal_entry_id,
                    JournalEntry.status.in_(_ACTIVE_STATUSES),
                    JournalEntry.entry_date < cutoff,
                ),
            )
            .where(LedgerAccount.household_id == household.id)
            .group_by(
                LedgerAccount.id,
                LedgerAccount.code,
                LedgerAccount.name,
                LedgerAccount.account_class,
                LedgerAccount.normal_balance,
                JournalEntryLine.currency,
            )
            .order_by(LedgerAccount.code.asc(), JournalEntryLine.currency.asc())
        )
    ).all()

    by_account: dict[str, dict[str, Any]] = {}
    income_total = Decimal("0")
    expense_total = Decimal("0")

    for acc_id, code, name, acc_class, norm_bal, currency, base_net, orig_net in rows:
        base_diff = Decimal(base_net or 0)
        orig_diff = Decimal(orig_net or 0)
        if acc_class == LedgerAccountClass.INCOME.value:
            income_total += -base_diff
            continue
        if acc_class == LedgerAccountClass.EXPENSE.value:
            expense_total += base_diff
            continue

        signed_base = base_diff if norm_bal == NormalBalance.DEBIT.value else -base_diff
        signed_orig = orig_diff if norm_bal == NormalBalance.DEBIT.value else -orig_diff
        key = str(acc_id)
        bucket = by_account.setdefault(
            key,
            {
                "ledger_account_id": key,
                "code": code,
                "name": name,
                "account_class": acc_class,
                "balance": Decimal("0"),
                "currencies": {},
            },
        )
        bucket["balance"] += signed_base
        if currency is not None and signed_orig != 0:
            cur_code = str(currency).strip()
            bucket["currencies"][cur_code] = (
                bucket["currencies"].get(cur_code, Decimal("0")) + signed_orig
            )

    assets: list[BalanceSheetItem] = []
    liabilities: list[BalanceSheetItem] = []
    equity: list[BalanceSheetItem] = []
    total_assets = Decimal("0")
    total_liabilities = Decimal("0")
    total_equity_accounts = Decimal("0")

    for bucket in by_account.values():
        bal = quantize_money(bucket["balance"])
        if bal == 0 and not bucket["currencies"]:
            continue
        item = BalanceSheetItem(
            ledger_account_id=bucket["ledger_account_id"],
            code=bucket["code"],
            name=bucket["name"],
            account_class=bucket["account_class"],
            balance=bal,
            currency_balances=[
                CurrencyAmount(currency=cur, amount=quantize_money(amt))
                for cur, amt in sorted(bucket["currencies"].items())
                if amt != 0
            ],
        )
        if bucket["account_class"] == LedgerAccountClass.ASSET.value:
            assets.append(item)
            total_assets += bal
        elif bucket["account_class"] == LedgerAccountClass.LIABILITY.value:
            liabilities.append(item)
            total_liabilities += bal
        else:
            equity.append(item)
            total_equity_accounts += bal

    net_income = quantize_money(income_total - expense_total)
    total_assets = quantize_money(total_assets)
    total_liabilities = quantize_money(total_liabilities)
    total_equity = quantize_money(total_equity_accounts + net_income)
    total_l_and_e = quantize_money(total_liabilities + total_equity)

    report = BalanceSheetRead(
        base_currency=str(household.base_currency).strip(),
        as_of=effective_date,
        total_assets=total_assets,
        total_liabilities=total_liabilities,
        total_equity=total_equity,
        net_income=net_income,
        total_liabilities_and_equity=total_l_and_e,
        is_balanced=(total_assets == total_l_and_e),
        assets=assets,
        liabilities=liabilities,
        equity=equity,
        classification_note=(
            "Accounts are grouped strictly by ledger account_class; credit-card "
            "overpayments appear as negative liabilities while net-worth summaries "
            "classify them under cash."
        ),
    )
    return report.model_dump(mode="json")


reports_router = APIRouter(prefix="/reports", tags=["reports"])

SessionDep = Annotated[AsyncSession, Depends(get_db)]


@reports_router.get("/balance-sheet")
async def get_balance_sheet(
    session: SessionDep,
    household: CurrentHousehold,
    as_of: Annotated[date | None, Query()] = None,
) -> dict[str, Any]:
    report = await build_balance_sheet(session, household, as_of=as_of)
    return success_response(report)
