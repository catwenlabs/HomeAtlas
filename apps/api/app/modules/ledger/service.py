"""Ledger read queries: Chart of Accounts, Journal Entries, Trial Balance."""

from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import and_, case, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.enums import JournalEntryStatus, JournalSourceType, LedgerAccountClass, NormalBalance
from app.core.exceptions import NotFoundError
from app.core.money import quantize_money
from app.core.pagination import Pagination, resolve_sort
from app.modules.households.models import Household
from app.modules.ledger.models import JournalEntry, JournalEntryLine, LedgerAccount
from app.modules.ledger.schemas import (
    JournalEntryLineRead,
    JournalEntryRead,
    LedgerAccountRead,
    TrialBalanceItem,
    TrialBalanceRead,
)

_ACTIVE_ENTRY_STATUSES = (JournalEntryStatus.POSTED.value, JournalEntryStatus.REVERSED.value)

_ACCOUNT_SORTABLE = {
    "code": LedgerAccount.code,
    "name": LedgerAccount.name,
    "account_class": LedgerAccount.account_class,
    "created_at": LedgerAccount.created_at,
}

_ENTRY_SORTABLE = {
    "entry_date": JournalEntry.entry_date,
    "entry_no": JournalEntry.entry_no,
    "posted_at": JournalEntry.posted_at,
    "created_at": JournalEntry.created_at,
}


async def list_ledger_accounts(
    session: AsyncSession,
    household: Household,
    pagination: Pagination,
    *,
    account_class: LedgerAccountClass | None = None,
    is_active: bool | None = None,
) -> tuple[list[dict[str, Any]], int]:
    filters: list[Any] = [LedgerAccount.household_id == household.id]
    if account_class is not None:
        filters.append(LedgerAccount.account_class == account_class.value)
    if is_active is not None:
        filters.append(LedgerAccount.is_active == is_active)

    total = await session.scalar(select(func.count()).select_from(LedgerAccount).where(*filters))
    column, descending = resolve_sort(
        pagination.sort_by, pagination.sort_order, _ACCOUNT_SORTABLE, "code"
    )
    stmt = (
        select(LedgerAccount)
        .where(*filters)
        .order_by(column.desc() if descending else column.asc(), LedgerAccount.code.asc())
        .offset(pagination.offset)
        .limit(pagination.page_size)
    )
    accounts = list((await session.scalars(stmt)).all())
    if not accounts:
        return [], int(total or 0)

    account_ids = [item.id for item in accounts]
    balance_rows = (
        await session.execute(
            select(
                JournalEntryLine.ledger_account_id,
                func.coalesce(func.sum(JournalEntryLine.base_debit), 0),
                func.coalesce(func.sum(JournalEntryLine.base_credit), 0),
            )
            .join(JournalEntry, JournalEntry.id == JournalEntryLine.journal_entry_id)
            .where(
                JournalEntryLine.ledger_account_id.in_(account_ids),
                JournalEntry.status.in_(_ACTIVE_ENTRY_STATUSES),
            )
            .group_by(JournalEntryLine.ledger_account_id)
        )
    ).all()
    sums = {
        row_id: (Decimal(debit or 0), Decimal(credit or 0))
        for row_id, debit, credit in balance_rows
    }

    items: list[dict[str, Any]] = []
    for account in accounts:
        debit_sum, credit_sum = sums.get(account.id, (Decimal("0"), Decimal("0")))
        net = (
            debit_sum - credit_sum
            if account.normal_balance == NormalBalance.DEBIT.value
            else credit_sum - debit_sum
        )
        read = LedgerAccountRead.model_validate(account)
        read.base_balance = quantize_money(net)
        items.append(read.model_dump(mode="json"))
    return items, int(total or 0)


async def _hydrate_entries(
    session: AsyncSession, entries: list[JournalEntry]
) -> list[dict[str, Any]]:
    if not entries:
        return []
    entry_ids = [entry.id for entry in entries]
    line_rows = (
        await session.execute(
            select(JournalEntryLine, LedgerAccount)
            .join(LedgerAccount, LedgerAccount.id == JournalEntryLine.ledger_account_id)
            .where(JournalEntryLine.journal_entry_id.in_(entry_ids))
            .order_by(
                JournalEntryLine.journal_entry_id.asc(),
                JournalEntryLine.line_no.asc(),
            )
        )
    ).all()

    by_entry: dict[UUID, list[JournalEntryLineRead]] = {}
    for line, account in line_rows:
        by_entry.setdefault(line.journal_entry_id, []).append(
            JournalEntryLineRead(
                id=line.id,
                line_no=line.line_no,
                ledger_account_id=line.ledger_account_id,
                ledger_account_code=account.code,
                ledger_account_name=account.name,
                account_class=account.account_class,
                currency=str(line.currency).strip(),
                debit_amount=line.debit_amount,
                credit_amount=line.credit_amount,
                exchange_rate=line.exchange_rate,
                base_debit=line.base_debit,
                base_credit=line.base_credit,
                memo=line.memo,
            )
        )

    result: list[dict[str, Any]] = []
    for entry in entries:
        data = JournalEntryRead(
            id=entry.id,
            household_id=entry.household_id,
            entry_no=entry.entry_no,
            entry_date=entry.entry_date,
            status=entry.status,
            source_type=entry.source_type,
            source_id=entry.source_id,
            reverses_entry_id=entry.reverses_entry_id,
            base_currency=str(entry.base_currency).strip(),
            description=entry.description,
            posted_at=entry.posted_at,
            created_at=entry.created_at,
            lines=by_entry.get(entry.id, []),
        )
        result.append(data.model_dump(mode="json"))
    return result


async def list_journal_entries(
    session: AsyncSession,
    household: Household,
    pagination: Pagination,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    source_type: JournalSourceType | None = None,
    source_id: UUID | None = None,
    ledger_account_id: UUID | None = None,
    status: JournalEntryStatus | None = None,
) -> tuple[list[dict[str, Any]], int]:
    tz = ZoneInfo(str(household.timezone).strip())
    filters: list[Any] = [JournalEntry.household_id == household.id]
    if start_date is not None:
        filters.append(JournalEntry.entry_date >= datetime.combine(start_date, time.min, tzinfo=tz))
    if end_date is not None:
        filters.append(
            JournalEntry.entry_date
            < datetime.combine(end_date + timedelta(days=1), time.min, tzinfo=tz)
        )
    if source_type is not None:
        filters.append(JournalEntry.source_type == source_type.value)
    if source_id is not None:
        filters.append(JournalEntry.source_id == source_id)
    if status is not None:
        filters.append(JournalEntry.status == status.value)
    if ledger_account_id is not None:
        filters.append(
            exists().where(
                JournalEntryLine.journal_entry_id == JournalEntry.id,
                JournalEntryLine.ledger_account_id == ledger_account_id,
            )
        )

    total = await session.scalar(select(func.count()).select_from(JournalEntry).where(*filters))
    column, descending = resolve_sort(
        pagination.sort_by, pagination.sort_order, _ENTRY_SORTABLE, "entry_date"
    )
    stmt = (
        select(JournalEntry)
        .where(*filters)
        .order_by(
            column.desc() if descending else column.asc(),
            JournalEntry.created_at.desc() if descending else JournalEntry.created_at.asc(),
        )
        .offset(pagination.offset)
        .limit(pagination.page_size)
    )
    entries = list((await session.scalars(stmt)).all())
    return await _hydrate_entries(session, entries), int(total or 0)


async def get_journal_entry(
    session: AsyncSession,
    household_id: UUID,
    entry_id: UUID,
) -> dict[str, Any]:
    entry = await session.scalar(
        select(JournalEntry).where(
            JournalEntry.id == entry_id,
            JournalEntry.household_id == household_id,
        )
    )
    if entry is None:
        raise NotFoundError("Journal entry not found", error_code="JOURNAL_ENTRY_NOT_FOUND")
    return (await _hydrate_entries(session, [entry]))[0]


async def trial_balance(
    session: AsyncSession,
    household: Household,
    *,
    as_of: date | None = None,
) -> dict[str, Any]:
    entry_conditions: list[Any] = [
        JournalEntry.id == JournalEntryLine.journal_entry_id,
        JournalEntry.status.in_(_ACTIVE_ENTRY_STATUSES),
    ]
    if as_of is not None:
        tz = ZoneInfo(str(household.timezone).strip())
        cutoff = datetime.combine(as_of + timedelta(days=1), time.min, tzinfo=tz)
        entry_conditions.append(JournalEntry.entry_date < cutoff)

    # Left-join lines filtered by active entries as of cutoff; count base sums only
    # when the joined entry matches (using CASE on JournalEntry.id).
    matched_debit = case(
        (JournalEntry.id.is_not(None), JournalEntryLine.base_debit),
        else_=Decimal("0"),
    )
    matched_credit = case(
        (JournalEntry.id.is_not(None), JournalEntryLine.base_credit),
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
                func.coalesce(func.sum(matched_debit), 0),
                func.coalesce(func.sum(matched_credit), 0),
            )
            .select_from(LedgerAccount)
            .outerjoin(
                JournalEntryLine,
                JournalEntryLine.ledger_account_id == LedgerAccount.id,
            )
            .outerjoin(JournalEntry, and_(*entry_conditions))
            .where(LedgerAccount.household_id == household.id)
            .group_by(
                LedgerAccount.id,
                LedgerAccount.code,
                LedgerAccount.name,
                LedgerAccount.account_class,
                LedgerAccount.normal_balance,
            )
            .order_by(LedgerAccount.code.asc())
        )
    ).all()

    items: list[TrialBalanceItem] = []
    total_debit = Decimal("0")
    total_credit = Decimal("0")
    for account_id, code, name, account_class, normal_balance, sum_debit, sum_credit in rows:
        debit = quantize_money(Decimal(sum_debit or 0))
        credit = quantize_money(Decimal(sum_credit or 0))
        normal_side = (
            quantize_money(debit - credit)
            if normal_balance == NormalBalance.DEBIT.value
            else quantize_money(credit - debit)
        )
        total_debit += debit
        total_credit += credit
        items.append(
            TrialBalanceItem(
                ledger_account_id=account_id,
                code=code,
                name=name,
                account_class=account_class,
                normal_balance=normal_balance,
                total_base_debit=debit,
                total_base_credit=credit,
                normal_side_balance=normal_side,
            )
        )

    total_debit = quantize_money(total_debit)
    total_credit = quantize_money(total_credit)
    payload = TrialBalanceRead(
        base_currency=str(household.base_currency).strip(),
        as_of=as_of,
        total_debit=total_debit,
        total_credit=total_credit,
        is_balanced=(total_debit == total_credit),
        items=items,
    )
    return payload.model_dump(mode="json")
