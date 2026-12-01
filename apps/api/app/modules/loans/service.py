"""Loan use cases (asset-design sections 4.3, 5.5, 6.4; double-entry Phase 4)."""

from datetime import UTC, date, datetime, time
from decimal import Decimal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import money
from app.core.enums import JournalEntryStatus, LoanStatus
from app.core.exceptions import AppError, NotFoundError
from app.core.money import quantize_amount, quantize_money
from app.core.pagination import Pagination, resolve_sort
from app.modules.accounts.guards import ensure_withdrawable
from app.modules.accounts.models import Account
from app.modules.accounts.service import get_account
from app.modules.audit.service import write_audit
from app.modules.currencies.service import get_currency
from app.modules.exchange_rates.service import resolve_rate
from app.modules.households.models import Household
from app.modules.households.service import household_today
from app.modules.ledger.coa import create_ledger_account_for_loan_fields, has_journal_lines
from app.modules.ledger.engine import EXCHANGE_RATE_PLACES, reverse_entry
from app.modules.ledger.models import JournalEntry, JournalEntryLine, LedgerAccount
from app.modules.ledger.postings import (
    post_loan_create_entry,
    post_loan_repayment_entry,
    post_loan_settle_entry,
)
from app.modules.loans.models import Loan, LoanRepayment, loan_audit_data
from app.modules.loans.schemas import (
    LoanCreate,
    LoanRepaymentCreate,
    LoanRepaymentReverse,
    LoanSettle,
    LoanUpdate,
)

_ACTIVE_ENTRY_STATUSES = (JournalEntryStatus.POSTED.value, JournalEntryStatus.REVERSED.value)

_SORTABLE = {
    "created_at": Loan.created_at,
    "start_date": Loan.start_date,
    "name": Loan.name,
    "principal": Loan.principal,
    "remaining_principal": Loan.remaining_principal,
}


def _noon_in_household(household: Household, day: date) -> datetime:
    tz = ZoneInfo(str(household.timezone).strip())
    return datetime.combine(day, time(12, 0), tzinfo=tz)


def daily_interest(loan: Loan, *, remaining_principal: Decimal | None = None) -> Decimal:
    """remaining_principal x annual_rate / 365 (estimate, no flows)."""
    rem = remaining_principal if remaining_principal is not None else loan.remaining_principal
    return quantize_money(money.daily_interest(rem, loan.annual_rate))


async def get_loan_ledger_balance(session: AsyncSession, loan: Loan) -> tuple[Decimal, Decimal]:
    """Return (orig_remaining, base_remaining) from ledger credit - debit on the loan liability."""
    row = (
        await session.execute(
            select(
                func.coalesce(
                    func.sum(JournalEntryLine.credit_amount - JournalEntryLine.debit_amount),
                    0,
                ),
                func.coalesce(
                    func.sum(JournalEntryLine.base_credit - JournalEntryLine.base_debit),
                    0,
                ),
            )
            .join(JournalEntry, JournalEntry.id == JournalEntryLine.journal_entry_id)
            .where(
                JournalEntryLine.ledger_account_id == loan.ledger_account_id,
                JournalEntryLine.currency == str(loan.currency).strip(),
                JournalEntry.status.in_(_ACTIVE_ENTRY_STATUSES),
            )
        )
    ).one()
    return Decimal(row[0] or 0), Decimal(row[1] or 0)


async def derived_remaining_map(session: AsyncSession, loans: list[Loan]) -> dict[UUID, Decimal]:
    """Map loan.id -> derived remaining principal from ledger liability lines."""
    if not loans:
        return {}
    ledger_ids = [loan.ledger_account_id for loan in loans]
    rows = (
        await session.execute(
            select(
                JournalEntryLine.ledger_account_id,
                JournalEntryLine.currency,
                func.coalesce(
                    func.sum(JournalEntryLine.credit_amount - JournalEntryLine.debit_amount),
                    0,
                ),
            )
            .join(JournalEntry, JournalEntry.id == JournalEntryLine.journal_entry_id)
            .where(
                JournalEntryLine.ledger_account_id.in_(ledger_ids),
                JournalEntry.status.in_(_ACTIVE_ENTRY_STATUSES),
            )
            .group_by(JournalEntryLine.ledger_account_id, JournalEntryLine.currency)
        )
    ).all()
    by_la_currency = {
        (la_id, str(currency).strip()): Decimal(total or 0) for la_id, currency, total in rows
    }
    return {
        loan.id: quantize_amount(
            by_la_currency.get(
                (loan.ledger_account_id, str(loan.currency).strip()),
                Decimal("0"),
            ),
            8,
        )
        for loan in loans
    }


async def get_loan(session: AsyncSession, household_id: UUID, loan_id: UUID) -> Loan:
    loan = await session.scalar(
        select(Loan).where(
            Loan.id == loan_id,
            Loan.household_id == household_id,
        )
    )
    if loan is None:
        raise NotFoundError("Loan not found", error_code="LOAN_NOT_FOUND")
    return loan


def _ensure_active(loan: Loan, *, error_code: str = "LOAN_ALREADY_SETTLED") -> None:
    if loan.status != LoanStatus.ACTIVE.value:
        raise AppError(
            "Loan is already settled",
            status_code=409,
            error_code=error_code,
        )


async def _resolve_loan_rate(
    session: AsyncSession,
    household: Household,
    *,
    loan_currency: str,
    as_of: date,
    explicit_rate: Decimal | None,
    require_rate: bool,
) -> Decimal:
    base_currency = str(household.base_currency).strip()
    if loan_currency == base_currency:
        return Decimal("1")
    if explicit_rate is not None:
        return quantize_amount(explicit_rate, EXCHANGE_RATE_PLACES)
    resolved = await resolve_rate(session, household.id, loan_currency, base_currency, as_of)
    if resolved is None:
        if require_rate:
            raise AppError(
                f"Missing exchange rate for {loan_currency}/{base_currency}",
                status_code=400,
                error_code="EXCHANGE_RATE_NOT_FOUND",
                details={"missing": [f"{loan_currency}/{base_currency}"]},
            )
        return Decimal("1")
    return resolved


async def create_loan(session: AsyncSession, household: Household, payload: LoanCreate) -> Loan:
    currency = await get_currency(session, payload.currency)
    if payload.linked_account_id is not None:
        await get_account(session, household.id, payload.linked_account_id)
    disburse_account: Account | None = None
    if payload.disburse_to_account_id is not None:
        disburse_account = await get_account(session, household.id, payload.disburse_to_account_id)

    loan_currency = payload.currency
    rate = await _resolve_loan_rate(
        session,
        household,
        loan_currency=loan_currency,
        as_of=payload.start_date,
        explicit_rate=payload.exchange_rate,
        require_rate=disburse_account is not None,
    )
    principal = quantize_amount(payload.principal, currency.decimal_places)
    base_amount = quantize_money(principal * rate)
    remaining = (
        principal
        if disburse_account is not None
        else quantize_amount(
            payload.remaining_principal
            if payload.remaining_principal is not None
            else payload.principal,
            currency.decimal_places,
        )
    )

    ledger_account = await create_ledger_account_for_loan_fields(
        session, household_id=household.id, name=payload.name
    )
    loan = Loan(
        household_id=household.id,
        name=payload.name,
        institution=payload.institution,
        principal=principal,
        currency=loan_currency,
        base_amount=base_amount,
        base_currency=str(household.base_currency).strip(),
        exchange_rate=rate,
        annual_rate=payload.annual_rate,
        start_date=payload.start_date,
        end_date=payload.end_date,
        due_day=payload.due_day,
        repayment_type=payload.repayment_type.value,
        linked_account_id=payload.linked_account_id,
        remaining_principal=remaining,
        remark=payload.remark,
        ledger_account_id=ledger_account.id,
    )
    session.add(loan)
    await session.flush()

    entry = await post_loan_create_entry(
        session,
        household,
        loan,
        remaining_principal=remaining,
        entry_date=_noon_in_household(household, payload.start_date),
        disburse_to_account=disburse_account,
    )
    after = loan_audit_data(loan)
    if entry is not None:
        after["journal_entry_id"] = str(entry.id)
    write_audit(
        session,
        household_id=household.id,
        action="loan.create",
        entity_type="loan",
        entity_id=loan.id,
        after=after,
    )
    await session.commit()
    await session.refresh(loan)
    return loan


async def update_loan(
    session: AsyncSession,
    household: Household,
    loan_id: UUID,
    payload: LoanUpdate,
) -> Loan:
    loan = await get_loan(session, household.id, loan_id)
    _ensure_active(loan, error_code="LOAN_NOT_EDITABLE")
    before = loan_audit_data(loan)
    changes = payload.model_dump(exclude_unset=True)

    if changes.get("remaining_principal") is not None:
        raise AppError(
            "remaining_principal cannot be modified directly; record a loan repayment instead",
            status_code=409,
            error_code="LOAN_NOT_EDITABLE",
        )
    if changes.get("linked_account_id") is not None:
        await get_account(session, household.id, changes["linked_account_id"])
        loan.linked_account_id = changes["linked_account_id"]
    if changes.get("name") is not None:
        loan.name = changes["name"]
    if "institution" in changes:
        loan.institution = changes["institution"]
    if changes.get("annual_rate") is not None:
        loan.annual_rate = changes["annual_rate"]
    if "end_date" in changes:
        loan.end_date = changes["end_date"]
    if "due_day" in changes:
        loan.due_day = changes["due_day"]
    if changes.get("repayment_type") is not None:
        loan.repayment_type = changes["repayment_type"].value
    if "remark" in changes:
        loan.remark = changes["remark"]

    await session.flush()
    if "name" in changes and loan.ledger_account_id is not None:
        ledger_account = await session.get(LedgerAccount, loan.ledger_account_id)
        if ledger_account is not None:
            ledger_account.name = loan.name
    write_audit(
        session,
        household_id=household.id,
        action="loan.update",
        entity_type="loan",
        entity_id=loan.id,
        before=before,
        after=loan_audit_data(loan),
    )
    await session.commit()
    await session.refresh(loan)
    return loan


async def repay_loan(
    session: AsyncSession,
    household: Household,
    loan_id: UUID,
    payload: LoanRepaymentCreate,
) -> LoanRepayment:
    """Record a split principal + interest loan repayment and post its journal entry."""
    loan = await get_loan(session, household.id, loan_id)
    _ensure_active(loan, error_code="LOAN_ALREADY_SETTLED")
    from_account = await get_account(session, household.id, payload.from_account_id)
    loan_currency = str(loan.currency).strip()
    currency = await get_currency(session, loan_currency)

    principal_amount = quantize_amount(payload.principal_amount, currency.decimal_places)
    interest_amount = quantize_amount(payload.interest_amount, currency.decimal_places)
    total_amount = principal_amount + interest_amount
    if total_amount <= 0:
        raise AppError(
            "principal_amount + interest_amount must be positive",
            status_code=422,
            error_code="VALIDATION_ERROR",
        )

    orig_remaining, base_remaining = await get_loan_ledger_balance(session, loan)
    if principal_amount > orig_remaining:
        raise AppError(
            f"Repayment principal ({principal_amount}) exceeds "
            f"remaining balance ({orig_remaining})",
            status_code=422,
            error_code="LOAN_REPAYMENT_EXCEEDS_REMAINING",
        )

    await ensure_withdrawable(
        session, account=from_account, currency=loan_currency, decrease=total_amount
    )

    payment_date = payload.payment_date or household_today(household)
    pay_rate = await _resolve_loan_rate(
        session,
        household,
        loan_currency=loan_currency,
        as_of=payment_date,
        explicit_rate=payload.exchange_rate,
        require_rate=True,
    )
    base_total = quantize_money(total_amount * pay_rate)
    base_interest = (
        quantize_money(interest_amount * pay_rate) if interest_amount > 0 else Decimal("0")
    )
    base_principal = base_total - base_interest

    repayment_id = uuid4()
    repayment = LoanRepayment(
        id=repayment_id,
        household_id=household.id,
        loan_id=loan.id,
        from_account_id=from_account.id,
        currency=loan_currency,
        principal_amount=principal_amount,
        interest_amount=interest_amount,
        total_amount=total_amount,
        base_currency=str(household.base_currency).strip(),
        exchange_rate=pay_rate,
        base_principal=base_principal,
        base_interest=base_interest,
        base_total=base_total,
        payment_date=payment_date,
        description=payload.description,
        status="posted",
    )

    entry = await post_loan_repayment_entry(
        session,
        household,
        loan,
        repayment,
        from_account=from_account,
        entry_date=_noon_in_household(household, payment_date),
        current_orig_remaining=orig_remaining,
        current_base_remaining=base_remaining,
    )
    repayment.journal_entry_id = entry.id
    session.add(repayment)

    loan.remaining_principal = quantize_amount(
        orig_remaining - principal_amount, currency.decimal_places
    )
    await session.flush()

    write_audit(
        session,
        household_id=household.id,
        action="loan_repayment.create",
        entity_type="loan_repayment",
        entity_id=repayment.id,
        after={
            "loan_id": str(loan.id),
            "from_account_id": str(from_account.id),
            "principal_amount": str(principal_amount),
            "interest_amount": str(interest_amount),
            "total_amount": str(total_amount),
            "payment_date": payment_date.isoformat(),
            "journal_entry_id": str(entry.id),
        },
    )
    await session.commit()
    await session.refresh(repayment)
    return repayment


async def reverse_loan_repayment(
    session: AsyncSession,
    household: Household,
    loan_id: UUID,
    repayment_id: UUID,
    payload: LoanRepaymentReverse,
) -> LoanRepayment:
    """Reverse one loan repayment, restoring loan principal and cash account balance."""
    loan = await get_loan(session, household.id, loan_id)
    _ensure_active(loan, error_code="LOAN_ALREADY_SETTLED")
    repayment = await session.scalar(
        select(LoanRepayment).where(
            LoanRepayment.id == repayment_id,
            LoanRepayment.loan_id == loan.id,
            LoanRepayment.household_id == household.id,
        )
    )
    if repayment is None:
        raise NotFoundError("Loan repayment not found", error_code="LOAN_REPAYMENT_NOT_FOUND")
    if repayment.status == "reversed":
        raise AppError(
            "Loan repayment is already reversed",
            status_code=409,
            error_code="JOURNAL_ENTRY_ALREADY_REVERSED",
        )

    occurred_at = payload.occurred_at or datetime.now(UTC)
    reversal = await reverse_entry(
        session,
        household,
        repayment.journal_entry_id,
        occurred_at=occurred_at,
        description=payload.reason or f"Reversal of loan repayment: {loan.name}",
        source_id=repayment.id,
    )
    repayment.status = "reversed"
    repayment.reversal_entry_id = reversal.id
    repayment.reversed_at = occurred_at
    await session.flush()

    orig_remaining, _ = await get_loan_ledger_balance(session, loan)
    currency = await get_currency(session, str(loan.currency).strip())
    loan.remaining_principal = quantize_amount(orig_remaining, currency.decimal_places)
    await session.flush()

    write_audit(
        session,
        household_id=household.id,
        action="loan_repayment.reverse",
        entity_type="loan_repayment",
        entity_id=repayment.id,
        after={
            "loan_id": str(loan.id),
            "status": "reversed",
            "reversal_entry_id": str(reversal.id),
        },
    )
    await session.commit()
    await session.refresh(repayment)
    return repayment


async def list_loan_repayments(
    session: AsyncSession,
    household: Household,
    loan_id: UUID,
    pagination: Pagination,
) -> tuple[list[LoanRepayment], int]:
    await get_loan(session, household.id, loan_id)
    filters = [
        LoanRepayment.household_id == household.id,
        LoanRepayment.loan_id == loan_id,
    ]
    total = (
        await session.scalar(select(func.count()).select_from(LoanRepayment).where(*filters))
    ) or 0
    rows = (
        await session.scalars(
            select(LoanRepayment)
            .where(*filters)
            .order_by(LoanRepayment.payment_date.desc(), LoanRepayment.created_at.desc())
            .offset(pagination.offset)
            .limit(pagination.page_size)
        )
    ).all()
    return list(rows), int(total)


async def settle_loan(
    session: AsyncSession,
    household: Household,
    loan_id: UUID,
    payload: LoanSettle,
) -> Loan:
    """active -> settled; writes off any remaining principal onto loan_writeoff_equity."""
    loan = await get_loan(session, household.id, loan_id)
    _ensure_active(loan)
    before = loan_audit_data(loan)

    orig_remaining, base_remaining = await get_loan_ledger_balance(session, loan)
    entry = await post_loan_settle_entry(
        session,
        household,
        loan,
        entry_date=_noon_in_household(household, payload.settled_date),
        orig_remaining=orig_remaining,
        base_remaining=base_remaining,
    )

    loan.status = LoanStatus.SETTLED.value
    loan.remaining_principal = Decimal("0")
    loan.settled_date = payload.settled_date
    await session.flush()

    after = loan_audit_data(loan)
    if entry is not None:
        after["journal_entry_id"] = str(entry.id)
    write_audit(
        session,
        household_id=household.id,
        action="loan.settle",
        entity_type="loan",
        entity_id=loan.id,
        before=before,
        after=after,
    )
    await session.commit()
    await session.refresh(loan)
    return loan


async def delete_loan(session: AsyncSession, household: Household, loan_id: UUID) -> None:
    loan = await get_loan(session, household.id, loan_id)
    _ensure_active(loan, error_code="LOAN_NOT_DELETABLE")
    if loan.ledger_account_id is not None and await has_journal_lines(
        session, loan.ledger_account_id
    ):
        raise AppError(
            "Loan has ledger entries and cannot be deleted",
            status_code=409,
            error_code="LOAN_HAS_LEDGER_ENTRIES",
        )
    before = loan_audit_data(loan)
    ledger_account_id = loan.ledger_account_id
    await session.delete(loan)
    await session.flush()
    if ledger_account_id is not None:
        ledger_account = await session.get(LedgerAccount, ledger_account_id)
        if ledger_account is not None and not ledger_account.is_system:
            await session.delete(ledger_account)
    write_audit(
        session,
        household_id=household.id,
        action="loan.delete",
        entity_type="loan",
        entity_id=loan.id,
        before=before,
    )
    await session.commit()


async def list_loans(
    session: AsyncSession,
    household: Household,
    pagination: Pagination,
    *,
    status: str | None = None,
) -> tuple[list[Loan], int]:
    filters = [Loan.household_id == household.id]
    if status is not None:
        if status not in {LoanStatus.ACTIVE.value, LoanStatus.SETTLED.value}:
            raise AppError(
                "status must be one of active, settled",
                status_code=422,
                error_code="VALIDATION_ERROR",
            )
        filters.append(Loan.status == status)
    total = await session.scalar(select(func.count()).select_from(Loan).where(*filters)) or 0
    column, descending = resolve_sort(
        pagination.sort_by, pagination.sort_order, _SORTABLE, "created_at"
    )
    stmt = (
        select(Loan)
        .where(*filters)
        .order_by(column.desc() if descending else column.asc())
        .offset(pagination.offset)
        .limit(pagination.page_size)
    )
    return list((await session.scalars(stmt)).all()), int(total)


async def active_loan_liabilities(session: AsyncSession, household_id: UUID) -> dict[str, Decimal]:
    """currency -> total remaining principal of active loans, derived from ledger lines."""
    rows = (
        await session.execute(
            select(
                Loan.currency,
                func.coalesce(
                    func.sum(JournalEntryLine.credit_amount - JournalEntryLine.debit_amount),
                    0,
                ),
            )
            .select_from(Loan)
            .outerjoin(
                JournalEntryLine,
                and_(
                    JournalEntryLine.ledger_account_id == Loan.ledger_account_id,
                    JournalEntryLine.currency == Loan.currency,
                ),
            )
            .outerjoin(
                JournalEntry,
                and_(
                    JournalEntry.id == JournalEntryLine.journal_entry_id,
                    JournalEntry.status.in_(_ACTIVE_ENTRY_STATUSES),
                ),
            )
            .where(
                Loan.household_id == household_id,
                Loan.status == LoanStatus.ACTIVE.value,
            )
            .group_by(Loan.currency)
        )
    ).all()
    return {str(currency).strip(): Decimal(total or 0) for currency, total in rows}


async def active_loan_interest(session: AsyncSession, household_id: UUID) -> dict[str, Decimal]:
    """currency -> total daily interest of active loans derived from ledger liability balances."""
    loans = list(
        (
            await session.scalars(
                select(Loan).where(
                    Loan.household_id == household_id,
                    Loan.status == LoanStatus.ACTIVE.value,
                )
            )
        ).all()
    )
    remaining_by_id = await derived_remaining_map(session, loans)
    totals: dict[str, Decimal] = {}
    for loan in loans:
        currency = str(loan.currency).strip()
        rem = remaining_by_id.get(loan.id, Decimal("0"))
        totals[currency] = totals.get(currency, Decimal("0")) + money.daily_interest(
            rem, loan.annual_rate
        )
    return totals
