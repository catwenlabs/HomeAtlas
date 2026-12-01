"""Accounting Engine: balanced voucher posting and strict mirror reversal."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.enums import JournalEntryStatus, JournalSourceType
from app.core.exceptions import AppError, ConflictError, NotFoundError
from app.core.money import quantize_amount, quantize_money
from app.modules.audit.service import write_audit
from app.modules.currencies.service import get_currency
from app.modules.households.models import Household
from app.modules.ledger.models import JournalEntry, JournalEntryLine, LedgerAccount

EXCHANGE_RATE_PLACES = 12


@dataclass(frozen=True)
class PostingLine:
    """Single debit or credit line passed into the Accounting Engine."""

    ledger_account_id: UUID
    currency: str
    debit_amount: Decimal = Decimal("0")
    credit_amount: Decimal = Decimal("0")
    exchange_rate: Decimal = Decimal("1")
    base_debit: Decimal | None = None
    base_credit: Decimal | None = None
    memo: str | None = None


@dataclass(frozen=True)
class _PreparedLine:
    line_no: int
    ledger_account_id: UUID
    currency: str
    debit_amount: Decimal
    credit_amount: Decimal
    exchange_rate: Decimal
    base_debit: Decimal
    base_credit: Decimal
    memo: str | None


async def next_entry_no(session: AsyncSession, *, prefix: str, entry_date: datetime) -> str:
    result = await session.execute(text("SELECT nextval('ledger.journal_entry_no_seq')"))
    seq = int(result.scalar_one())
    return f"{prefix}-{entry_date.strftime('%Y%m%d')}-{seq}"


async def post_entry(
    session: AsyncSession,
    household: Household,
    *,
    source_type: JournalSourceType,
    source_id: UUID | None,
    entry_date: datetime,
    description: str | None,
    lines: Sequence[PostingLine],
    reverses_entry_id: UUID | None = None,
    prefix: str = "JE",
    audit_entry: bool = False,
) -> JournalEntry:
    """Validate and persist one balanced journal entry (no commit)."""
    if len(lines) < 2:
        raise AppError(
            "A journal entry requires at least 2 lines",
            status_code=422,
            error_code="JOURNAL_ENTRY_INSUFFICIENT_LINES",
        )

    account_ids = {line.ledger_account_id for line in lines}
    accounts = {
        row.id: row
        for row in (
            await session.scalars(
                select(LedgerAccount).where(
                    LedgerAccount.id.in_(account_ids),
                    LedgerAccount.household_id == household.id,
                )
            )
        ).all()
    }
    if len(accounts) != len(account_ids):
        raise NotFoundError(
            "Ledger account not found in household",
            error_code="LEDGER_ACCOUNT_NOT_FOUND",
        )

    currency_cache: dict[str, int] = {}
    base_currency = str(household.base_currency).strip()
    prepared_lines: list[_PreparedLine] = []
    total_base_debit = Decimal("0")
    total_base_credit = Decimal("0")

    for index, line in enumerate(lines, start=1):
        code = str(line.currency).strip().upper()
        if code not in currency_cache:
            curr = await get_currency(session, code)
            currency_cache[code] = curr.decimal_places
        places = currency_cache[code]

        debit = quantize_amount(line.debit_amount, places)
        credit = quantize_amount(line.credit_amount, places)
        if not ((debit > 0 and credit == 0) or (credit > 0 and debit == 0)):
            raise AppError(
                f"Journal line {index} must be strictly one-sided and positive",
                status_code=422,
                error_code="VALIDATION_ERROR",
            )
        if line.exchange_rate <= 0:
            raise AppError(
                f"Journal line {index} exchange_rate must be positive",
                status_code=422,
                error_code="VALIDATION_ERROR",
            )
        rate = (
            Decimal("1")
            if code == base_currency
            else quantize_amount(line.exchange_rate, EXCHANGE_RATE_PLACES)
        )
        base_debit = (
            quantize_money(line.base_debit)
            if line.base_debit is not None
            else (quantize_money(debit * rate) if debit > 0 else Decimal("0"))
        )
        base_credit = (
            quantize_money(line.base_credit)
            if line.base_credit is not None
            else (quantize_money(credit * rate) if credit > 0 else Decimal("0"))
        )
        total_base_debit += base_debit
        total_base_credit += base_credit
        prepared_lines.append(
            _PreparedLine(
                line_no=index,
                ledger_account_id=line.ledger_account_id,
                currency=code,
                debit_amount=debit,
                credit_amount=credit,
                exchange_rate=rate,
                base_debit=base_debit,
                base_credit=base_credit,
                memo=line.memo[:255] if line.memo else None,
            )
        )

    if total_base_debit != total_base_credit:
        raise AppError(
            f"Journal entry is unbalanced: debit {total_base_debit} != credit {total_base_credit}",
            status_code=422,
            error_code="JOURNAL_ENTRY_UNBALANCED",
            details={
                "total_base_debit": str(total_base_debit),
                "total_base_credit": str(total_base_credit),
            },
        )

    entry_no = await next_entry_no(session, prefix=prefix, entry_date=entry_date)
    entry = JournalEntry(
        household_id=household.id,
        entry_no=entry_no,
        entry_date=entry_date,
        status=JournalEntryStatus.POSTED.value,
        source_type=source_type.value,
        source_id=source_id,
        reverses_entry_id=reverses_entry_id,
        base_currency=base_currency,
        description=description,
    )
    session.add(entry)
    await session.flush()

    for item in prepared_lines:
        session.add(
            JournalEntryLine(
                journal_entry_id=entry.id,
                line_no=item.line_no,
                ledger_account_id=item.ledger_account_id,
                currency=item.currency,
                debit_amount=item.debit_amount,
                credit_amount=item.credit_amount,
                exchange_rate=item.exchange_rate,
                base_debit=item.base_debit,
                base_credit=item.base_credit,
                memo=item.memo,
            )
        )
    await session.flush()

    if audit_entry:
        write_audit(
            session,
            household_id=household.id,
            action="journal_entry.post",
            entity_type="journal_entry",
            entity_id=entry.id,
            after={
                "entry_no": entry.entry_no,
                "source_type": entry.source_type,
                "source_id": str(entry.source_id) if entry.source_id else None,
                "total_base_amount": str(total_base_debit),
            },
        )
    return entry


async def reverse_entry(
    session: AsyncSession,
    household: Household,
    entry_id: UUID,
    *,
    occurred_at: datetime,
    description: str | None = None,
    source_id: UUID | None = None,
    audit_entry: bool = False,
) -> JournalEntry:
    """Mark an existing posted entry as reversed and post a mirrored reversal entry."""
    original = await session.scalar(
        select(JournalEntry)
        .where(
            JournalEntry.id == entry_id,
            JournalEntry.household_id == household.id,
        )
        .with_for_update()
    )
    if original is None:
        raise NotFoundError("Journal entry not found", error_code="JOURNAL_ENTRY_NOT_FOUND")
    if original.status != JournalEntryStatus.POSTED.value:
        raise ConflictError(
            "Journal entry is already reversed",
            error_code="JOURNAL_ENTRY_ALREADY_REVERSED",
        )

    original_lines = list(
        (
            await session.scalars(
                select(JournalEntryLine)
                .where(JournalEntryLine.journal_entry_id == original.id)
                .order_by(JournalEntryLine.line_no.asc())
            )
        ).all()
    )

    original.status = JournalEntryStatus.REVERSED.value
    mirrored = [
        PostingLine(
            ledger_account_id=line.ledger_account_id,
            currency=str(line.currency).strip(),
            debit_amount=line.credit_amount,
            credit_amount=line.debit_amount,
            exchange_rate=line.exchange_rate,
            base_debit=line.base_credit,
            base_credit=line.base_debit,
            memo=line.memo,
        )
        for line in original_lines
    ]

    reversal = await post_entry(
        session,
        household,
        source_type=JournalSourceType.REVERSAL,
        source_id=source_id if source_id is not None else original.source_id,
        entry_date=occurred_at,
        description=description or f"Reversal of {original.entry_no}",
        lines=mirrored,
        reverses_entry_id=original.id,
        prefix="REV",
        audit_entry=False,
    )

    if audit_entry:
        write_audit(
            session,
            household_id=household.id,
            action="journal_entry.reverse",
            entity_type="journal_entry",
            entity_id=original.id,
            before={"status": JournalEntryStatus.POSTED.value, "entry_no": original.entry_no},
            after={
                "status": JournalEntryStatus.REVERSED.value,
                "reversal_entry_id": str(reversal.id),
                "reversal_entry_no": reversal.entry_no,
            },
        )
    return reversal
