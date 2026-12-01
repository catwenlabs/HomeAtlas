"""Transaction use cases: opening balances, income/expense lifecycle, reversal."""

from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.enums import TransactionSource, TransactionStatus, TransactionType
from app.core.exceptions import AppError, NotFoundError
from app.core.money import quantize_amount, quantize_money
from app.core.pagination import Pagination, resolve_sort
from app.modules.accounts.guards import ensure_withdrawable
from app.modules.accounts.models import Account
from app.modules.accounts.service import get_account
from app.modules.audit.service import write_audit
from app.modules.categories.models import Category
from app.modules.currencies.service import get_currency
from app.modules.households.models import Household
from app.modules.ledger.engine import reverse_entry
from app.modules.ledger.postings import post_transaction_entry
from app.modules.transactions.models import Transaction
from app.modules.transactions.schemas import (
    TransactionCreate,
    TransactionRead,
    TransactionReverse,
    TransactionUpdate,
)

OPENING_BALANCE_SOURCE = TransactionSource.MANUAL.value
EXCHANGE_RATE_PLACES = 12

_MANUAL_TYPES = (TransactionType.INCOME.value, TransactionType.EXPENSE.value)
# Confirmed transactions may only have these fields corrected in place
# (spec v1.4 section 4.5); every financial field must go through reversal.
_CONFIRMED_METADATA_FIELDS = frozenset({"category_id", "description"})
_SORTABLE = {
    "transaction_date": Transaction.transaction_date,
    "amount": Transaction.amount,
    "created_at": Transaction.created_at,
    "updated_at": Transaction.updated_at,
}


def _audit_data(transaction: Transaction) -> dict[str, Any]:
    return {
        "account_id": transaction.account_id,
        "category_id": transaction.category_id,
        "transaction_type": transaction.transaction_type,
        "amount": transaction.amount,
        "currency": transaction.currency,
        "base_amount": transaction.base_amount,
        "base_currency": transaction.base_currency,
        "exchange_rate": transaction.exchange_rate,
        "exchange_rate_date": transaction.exchange_rate_date,
        "transaction_date": transaction.transaction_date,
        "description": transaction.description,
        "external_id": transaction.external_id,
        "status": transaction.status,
        "reverses_transaction_id": transaction.reverses_transaction_id,
        "transfer_id": transaction.transfer_id,
        "journal_entry_id": transaction.journal_entry_id,
    }


def _transaction_response(transaction: Transaction) -> dict[str, Any]:
    return TransactionRead.model_validate(transaction).model_dump(mode="json")


async def get_transaction(
    session: AsyncSession,
    household_id: UUID,
    transaction_id: UUID,
    *,
    for_update: bool = False,
) -> Transaction:
    """Load a household-scoped transaction.

    Mutating paths must pass ``for_update=True`` so the load takes a row lock:
    status/staleness checks and the eventual write then happen atomically, and
    a concurrent writer (e.g. a reversal landing between check and commit)
    cannot slip past on a stale in-memory snapshot.
    """
    statement = select(Transaction).where(
        Transaction.id == transaction_id,
        Transaction.household_id == household_id,
    )
    if for_update:
        statement = statement.with_for_update()
    transaction = await session.scalar(statement)
    if transaction is None:
        raise NotFoundError("Transaction not found", error_code="TRANSACTION_NOT_FOUND")
    return transaction


async def _resolve_account(session: AsyncSession, household_id: UUID, account_id: UUID) -> Account:
    account = await get_account(session, household_id, account_id)
    if not account.is_active:
        raise AppError(
            "Account is inactive",
            status_code=409,
            error_code="ACCOUNT_INACTIVE",
        )
    return account


async def _resolve_category(
    session: AsyncSession,
    household_id: UUID,
    category_id: UUID,
    transaction_type: str,
) -> Category:
    category = await session.scalar(
        select(Category).where(
            Category.id == category_id,
            Category.household_id == household_id,
        )
    )
    if category is None:
        raise NotFoundError("Category not found", error_code="CATEGORY_NOT_FOUND")
    if not category.is_active:
        raise AppError(
            "Category is inactive",
            status_code=409,
            error_code="CATEGORY_INACTIVE",
        )
    if category.category_type != transaction_type:
        raise AppError(
            "Category type must match the transaction type",
            status_code=400,
            error_code="CATEGORY_TYPE_MISMATCH",
        )
    return category


def _validate_transaction_type(transaction_type: str) -> None:
    if transaction_type not in _MANUAL_TYPES:
        raise AppError(
            "Only income and expense transactions can be created through this endpoint",
            status_code=400,
            error_code="TRANSACTION_TYPE_INVALID",
        )


async def _resolve_amounts(
    session: AsyncSession,
    household: Household,
    *,
    amount: Decimal,
    currency_code: str | None,
    exchange_rate: Decimal | None,
    account: Account,
) -> tuple[str, Decimal, Decimal, str, Decimal]:
    currency = await get_currency(session, currency_code or str(account.currency).strip())
    base_currency = await get_currency(session, str(household.base_currency).strip())

    if currency.code == base_currency.code:
        if exchange_rate is not None and exchange_rate != Decimal("1"):
            raise AppError(
                f"exchange_rate must be 1 for {currency.code} (household base currency)",
                status_code=400,
                error_code="EXCHANGE_RATE_INVALID",
            )
        rate = Decimal("1")
    else:
        if exchange_rate is None:
            raise AppError(
                "exchange_rate is required when the currency differs "
                "from the household base currency",
                status_code=400,
                error_code="EXCHANGE_RATE_REQUIRED",
            )
        rate = exchange_rate

    rate = quantize_amount(rate, EXCHANGE_RATE_PLACES)
    rounded_amount = quantize_amount(amount, currency.decimal_places)
    base_amount = quantize_money(rounded_amount * rate)
    return currency.code, rate, rounded_amount, base_currency.code, base_amount


async def set_opening_balance(
    session: AsyncSession,
    account: Account,
    household: Household,
    *,
    amount: Decimal,
    currency_code: str | None,
    exchange_rate: Decimal | None,
    exchange_rate_date: date | None,
    transaction_date: datetime | None,
    description: str | None,
    commit: bool = True,
) -> Transaction:
    """Create or replace the opening-balance entry for one account currency.

    Opening balances are confirmed single-sided rows and are explicitly
    modifiable during Phase 1.1 (with an audit record), unlike ordinary
    confirmed transactions.
    """
    currency_code, rate, rounded_amount, base_currency, base_amount = await _resolve_amounts(
        session,
        household,
        amount=amount,
        currency_code=currency_code,
        exchange_rate=exchange_rate,
        account=account,
    )
    occurred_at = transaction_date or datetime.now(UTC)
    rate_date = exchange_rate_date or occurred_at.date()

    existing = await session.scalar(
        select(Transaction)
        .where(
            Transaction.account_id == account.id,
            Transaction.currency == currency_code,
            Transaction.transaction_type == TransactionType.OPENING_BALANCE.value,
        )
        .order_by(Transaction.created_at.asc())
        .limit(1)
    )

    before: dict[str, Any] | None = None
    if existing is None:
        transaction = Transaction(
            household_id=account.household_id,
            account_id=account.id,
            category_id=None,
            transaction_type=TransactionType.OPENING_BALANCE.value,
            amount=rounded_amount,
            currency=currency_code,
            base_amount=base_amount,
            base_currency=base_currency,
            exchange_rate=rate,
            exchange_rate_date=rate_date,
            transaction_date=occurred_at,
            description=description,
            source=OPENING_BALANCE_SOURCE,
            status=TransactionStatus.CONFIRMED.value,
        )
        session.add(transaction)
        action = "opening_balance.set"
    else:
        transaction = existing
        before = _audit_data(transaction)
        if transaction.journal_entry_id is not None:
            await reverse_entry(
                session,
                household,
                transaction.journal_entry_id,
                occurred_at=transaction.transaction_date,
                description=f"Replace opening balance for {account.name}",
                source_id=transaction.id,
                audit_entry=True,
            )
            transaction.journal_entry_id = None
            await session.flush()
        transaction.amount = rounded_amount
        transaction.base_amount = base_amount
        transaction.base_currency = base_currency
        transaction.exchange_rate = rate
        transaction.exchange_rate_date = rate_date
        transaction.transaction_date = occurred_at
        transaction.description = description
        transaction.status = TransactionStatus.CONFIRMED.value
        transaction.source = OPENING_BALANCE_SOURCE
        action = "opening_balance.update"

    await session.flush()
    await post_transaction_entry(session, household, transaction)
    await session.flush()
    write_audit(
        session,
        household_id=account.household_id,
        action=action,
        entity_type="transaction",
        entity_id=transaction.id,
        before=before,
        after=_audit_data(transaction),
    )
    if commit:
        await session.commit()
        await session.refresh(transaction)
    return transaction


async def add_opening_balance(
    session: AsyncSession,
    account: Account,
    household: Household,
    *,
    amount: Decimal,
    currency_code: str | None = None,
    exchange_rate: Decimal | None = None,
    description: str | None = None,
) -> Transaction:
    """Add ``amount`` to the account's opening balance without committing.

    Opening balances are one replaceable row per account/currency, so
    callers that bring an existing position onto the books (investment
    opening positions, data migrations) increment that row instead of
    creating a second one.
    """
    currency = (currency_code or str(account.currency).strip()).upper()
    existing = await session.scalar(
        select(Transaction)
        .where(
            Transaction.account_id == account.id,
            Transaction.currency == currency,
            Transaction.transaction_type == TransactionType.OPENING_BALANCE.value,
        )
        .order_by(Transaction.created_at.asc())
        .limit(1)
    )
    base = existing.amount if existing is not None else Decimal("0")
    return await set_opening_balance(
        session,
        account,
        household,
        amount=base + amount,
        currency_code=currency,
        exchange_rate=exchange_rate,
        exchange_rate_date=None,
        transaction_date=None,
        description=description or (existing.description if existing is not None else None),
        commit=False,
    )


async def create_transaction(
    session: AsyncSession,
    household: Household,
    payload: TransactionCreate,
) -> Transaction:
    _validate_transaction_type(payload.transaction_type.value)
    account = await _resolve_account(session, household.id, payload.account_id)
    category_id = payload.category_id
    if category_id is not None:
        await _resolve_category(session, household.id, category_id, payload.transaction_type.value)

    currency, rate, amount, base_currency, base_amount = await _resolve_amounts(
        session,
        household,
        amount=payload.amount,
        currency_code=payload.currency,
        exchange_rate=payload.exchange_rate,
        account=account,
    )
    status = TransactionStatus(payload.status)
    if (
        status is TransactionStatus.CONFIRMED
        and payload.transaction_type is TransactionType.EXPENSE
    ):
        await ensure_withdrawable(session, account=account, currency=currency, decrease=amount)

    occurred_at = payload.transaction_date or datetime.now(UTC)
    transaction = Transaction(
        household_id=household.id,
        account_id=account.id,
        category_id=category_id,
        transaction_type=payload.transaction_type.value,
        amount=amount,
        currency=currency,
        base_amount=base_amount,
        base_currency=base_currency,
        exchange_rate=rate,
        exchange_rate_date=payload.exchange_rate_date or occurred_at.date(),
        transaction_date=occurred_at,
        description=payload.description,
        source=TransactionSource.MANUAL.value,
        external_id=payload.external_id,
        status=status.value,
    )
    session.add(transaction)
    await session.flush()
    if status is TransactionStatus.CONFIRMED:
        await post_transaction_entry(session, household, transaction)
        await session.flush()
    write_audit(
        session,
        household_id=household.id,
        action="transaction.create",
        entity_type="transaction",
        entity_id=transaction.id,
        after=_audit_data(transaction),
    )
    await session.commit()
    await session.refresh(transaction)
    return transaction


def _as_utc(moment: datetime) -> datetime:
    return moment.astimezone(UTC) if moment.tzinfo else moment.replace(tzinfo=UTC)


def _ensure_not_stale(transaction: Transaction, expected: datetime | None) -> None:
    """Optimistic concurrency guard for shared household records."""
    if expected is None:
        return
    if _as_utc(expected) != _as_utc(transaction.updated_at):
        raise AppError(
            "Transaction was updated by someone else; reload the record and retry",
            status_code=409,
            error_code="TRANSACTION_CONFLICT",
        )


async def _update_confirmed_metadata(
    session: AsyncSession,
    household: Household,
    transaction: Transaction,
    changes: dict[str, Any],
) -> Transaction:
    """Correct classification/description on a confirmed transaction.

    Amounts, accounts, dates and status stay immutable (reversal only) so
    balances, reconciliation snapshots and fixed exchange rates never drift.
    """
    if transaction.transaction_type not in _MANUAL_TYPES:
        raise AppError(
            "Opening-balance transactions can only be changed via the "
            "account opening-balance endpoint",
            status_code=409,
            error_code="TRANSACTION_NOT_EDITABLE",
        )
    if transaction.transfer_id is not None:
        raise AppError(
            "Transfer-derived transactions must be edited with their transfer",
            status_code=409,
            error_code="TRANSACTION_LINKED_TO_TRANSFER",
        )
    disallowed = sorted(set(changes) - _CONFIRMED_METADATA_FIELDS)
    if disallowed:
        raise AppError(
            "Confirmed transactions only allow updating "
            f"{sorted(_CONFIRMED_METADATA_FIELDS)}; immutable fields: "
            f"{', '.join(disallowed)}. Reverse the transaction to correct them.",
            status_code=409,
            error_code="TRANSACTION_FIELD_IMMUTABLE",
        )

    category_id = changes.get("category_id")
    if category_id is not None:
        await _resolve_category(session, household.id, category_id, transaction.transaction_type)

    before = _audit_data(transaction)
    if "category_id" in changes:
        transaction.category_id = category_id
    if "description" in changes:
        transaction.description = changes["description"]
    after = _audit_data(transaction)
    if before != after:
        if transaction.journal_entry_id is not None:
            await reverse_entry(
                session,
                household,
                transaction.journal_entry_id,
                occurred_at=transaction.transaction_date,
                description=f"Reclassify transaction {transaction.id}",
                source_id=transaction.id,
                audit_entry=False,
            )
            transaction.journal_entry_id = None
            await session.flush()
            await post_transaction_entry(session, household, transaction)
            await session.flush()
            after = _audit_data(transaction)
        write_audit(
            session,
            household_id=household.id,
            action="transaction.update_metadata",
            entity_type="transaction",
            entity_id=transaction.id,
            before=before,
            after=after,
        )
    await session.commit()
    await session.refresh(transaction)
    return transaction


async def update_transaction(
    session: AsyncSession,
    household: Household,
    transaction_id: UUID,
    payload: TransactionUpdate,
) -> Transaction:
    # Row lock makes the status/staleness checks and the write atomic:
    # a concurrent reversal or edit commits before we act, so the checks
    # below always see committed truth, never a stale snapshot.
    transaction = await get_transaction(session, household.id, transaction_id, for_update=True)
    if transaction.status == TransactionStatus.REVERSED.value:
        raise AppError(
            "Reversed transactions are final and cannot be modified",
            status_code=409,
            error_code="TRANSACTION_NOT_EDITABLE",
        )
    _ensure_not_stale(transaction, payload.expected_updated_at)
    if transaction.status == TransactionStatus.CONFIRMED.value:
        changes = payload.model_dump(exclude_unset=True)
        changes.pop("expected_updated_at", None)
        return await _update_confirmed_metadata(session, household, transaction, changes)

    changes = payload.model_dump(exclude_unset=True)
    changes.pop("expected_updated_at", None)
    before = _audit_data(transaction)

    transaction_type = str(changes.get("transaction_type", transaction.transaction_type))
    _validate_transaction_type(transaction_type)

    new_status = changes.get("status")
    if new_status is not None:
        new_status = TransactionStatus(new_status).value
    final_status = new_status or transaction.status

    account_id = changes.get("account_id", transaction.account_id)
    account = await _resolve_account(session, household.id, account_id)

    category_id = changes["category_id"] if "category_id" in changes else transaction.category_id
    if category_id is not None:
        await _resolve_category(session, household.id, category_id, transaction_type)

    currency_input = changes.get("currency")
    if currency_input is None and "currency" not in changes:
        currency_input = str(transaction.currency).strip()
    rate_input = changes.get("exchange_rate")
    if "exchange_rate" not in changes:
        rate_input = (
            transaction.exchange_rate
            if currency_input == str(transaction.currency).strip()
            else None
        )
    amount_input = changes["amount"] if "amount" in changes else transaction.amount

    currency, rate, amount, base_currency, base_amount = await _resolve_amounts(
        session,
        household,
        amount=amount_input,
        currency_code=currency_input,
        exchange_rate=rate_input,
        account=account,
    )

    if (
        final_status == TransactionStatus.CONFIRMED.value
        and transaction_type == TransactionType.EXPENSE.value
    ):
        await ensure_withdrawable(session, account=account, currency=currency, decrease=amount)

    transaction.account_id = account.id
    transaction.category_id = category_id
    transaction.transaction_type = transaction_type
    transaction.amount = amount
    transaction.currency = currency
    transaction.base_amount = base_amount
    transaction.base_currency = base_currency
    transaction.exchange_rate = rate
    if changes.get("exchange_rate_date") is not None:
        transaction.exchange_rate_date = changes["exchange_rate_date"]
    if changes.get("transaction_date") is not None:
        transaction.transaction_date = changes["transaction_date"]
    if "description" in changes:
        transaction.description = changes["description"]
    if "external_id" in changes:
        transaction.external_id = changes["external_id"]
    transaction.status = final_status
    await session.flush()

    confirming = (
        final_status == TransactionStatus.CONFIRMED.value
        and before["status"] == TransactionStatus.DRAFT.value
    )
    if confirming:
        await post_transaction_entry(session, household, transaction)
        await session.flush()

    after = _audit_data(transaction)
    if before != after:
        action = "transaction.confirm" if confirming else "transaction.update"
        write_audit(
            session,
            household_id=household.id,
            action=action,
            entity_type="transaction",
            entity_id=transaction.id,
            before=before,
            after=after,
        )
    await session.commit()
    await session.refresh(transaction)
    return transaction


async def delete_transaction(
    session: AsyncSession, household: Household, transaction_id: UUID
) -> None:
    transaction = await get_transaction(session, household.id, transaction_id, for_update=True)
    if transaction.status != TransactionStatus.DRAFT.value:
        raise AppError(
            "Only draft transactions can be deleted",
            status_code=409,
            error_code="TRANSACTION_NOT_DELETABLE",
        )
    write_audit(
        session,
        household_id=household.id,
        action="transaction.delete",
        entity_type="transaction",
        entity_id=transaction.id,
        before=_audit_data(transaction),
    )
    await session.delete(transaction)
    await session.commit()


async def reverse_transaction(
    session: AsyncSession,
    household: Household,
    transaction_id: UUID,
    payload: TransactionReverse,
) -> Transaction:
    original = await get_transaction(session, household.id, transaction_id, for_update=True)
    if original.status != TransactionStatus.CONFIRMED.value:
        raise AppError(
            "Only confirmed transactions can be reversed",
            status_code=409,
            error_code="TRANSACTION_NOT_REVERSIBLE",
        )
    if original.transaction_type not in _MANUAL_TYPES:
        raise AppError(
            "Opening-balance transactions cannot be reversed here",
            status_code=409,
            error_code="TRANSACTION_NOT_REVERSIBLE",
        )
    if original.transfer_id is not None:
        raise AppError(
            "Transfer-derived transactions must be reversed with their transfer",
            status_code=409,
            error_code="TRANSACTION_LINKED_TO_TRANSFER",
        )

    reversed_type = (
        TransactionType.EXPENSE.value
        if original.transaction_type == TransactionType.INCOME.value
        else TransactionType.INCOME.value
    )
    if reversed_type == TransactionType.EXPENSE.value:
        account = await get_account(session, household.id, original.account_id)
        await ensure_withdrawable(
            session,
            account=account,
            currency=str(original.currency).strip(),
            decrease=original.amount,
        )

    before = _audit_data(original)
    original.status = TransactionStatus.REVERSED.value
    occurred_at = payload.transaction_date or datetime.now(UTC)
    reversal = Transaction(
        household_id=household.id,
        account_id=original.account_id,
        category_id=original.category_id,
        transaction_type=reversed_type,
        amount=original.amount,
        currency=str(original.currency).strip(),
        base_amount=original.base_amount,
        base_currency=str(original.base_currency).strip(),
        exchange_rate=original.exchange_rate,
        exchange_rate_date=original.exchange_rate_date,
        transaction_date=occurred_at,
        description=payload.description or f"Reversal of transaction {original.id}",
        source=TransactionSource.SYSTEM.value,
        status=TransactionStatus.CONFIRMED.value,
        reverses_transaction_id=original.id,
    )
    session.add(reversal)
    await session.flush()
    if original.journal_entry_id is not None:
        rev_entry = await reverse_entry(
            session,
            household,
            original.journal_entry_id,
            occurred_at=occurred_at,
            description=reversal.description,
            source_id=reversal.id,
            audit_entry=False,
        )
        reversal.journal_entry_id = rev_entry.id
        await session.flush()
    write_audit(
        session,
        household_id=household.id,
        action="transaction.reverse",
        entity_type="transaction",
        entity_id=original.id,
        before=before,
        after={
            "status": original.status,
            "reversal_id": reversal.id,
            "reversal": _audit_data(reversal),
        },
    )
    await session.commit()
    await session.refresh(reversal)
    return reversal


async def list_transactions(
    session: AsyncSession,
    household: Household,
    pagination: Pagination,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    account_id: UUID | None = None,
    category_id: UUID | None = None,
    transaction_type: TransactionType | None = None,
    currency: str | None = None,
    min_amount: Decimal | None = None,
    max_amount: Decimal | None = None,
    keyword: str | None = None,
    status: TransactionStatus | None = None,
) -> tuple[list[Transaction], int]:
    filters = [Transaction.household_id == household.id]
    tz = ZoneInfo(household.timezone)
    if start_date is not None:
        filters.append(
            Transaction.transaction_date >= datetime.combine(start_date, time.min, tzinfo=tz)
        )
    if end_date is not None:
        filters.append(
            Transaction.transaction_date
            < datetime.combine(end_date + timedelta(days=1), time.min, tzinfo=tz)
        )
    if account_id is not None:
        filters.append(Transaction.account_id == account_id)
    if category_id is not None:
        filters.append(Transaction.category_id == category_id)
    if transaction_type is not None:
        filters.append(Transaction.transaction_type == transaction_type.value)
    if currency is not None:
        filters.append(Transaction.currency == currency.upper())
    if min_amount is not None:
        filters.append(Transaction.amount >= min_amount)
    if max_amount is not None:
        filters.append(Transaction.amount <= max_amount)
    if keyword:
        pattern = f"%{keyword}%"
        filters.append(
            or_(
                Transaction.description.ilike(pattern),
                Transaction.external_id.ilike(pattern),
            )
        )
    if status is not None:
        filters.append(Transaction.status == status.value)

    total = await session.scalar(select(func.count()).select_from(Transaction).where(*filters))
    column, descending = resolve_sort(
        pagination.sort_by, pagination.sort_order, _SORTABLE, "transaction_date"
    )
    stmt = (
        select(Transaction)
        .where(*filters)
        .order_by(column.desc() if descending else column.asc())
        .offset(pagination.offset)
        .limit(pagination.page_size)
    )
    return list((await session.scalars(stmt)).all()), int(total or 0)


def opening_balance_response(transaction: Transaction) -> dict[str, Any]:
    return _transaction_response(transaction)


def transaction_response(transaction: Transaction) -> dict[str, Any]:
    return _transaction_response(transaction)
