"""Business-to-ledger posting translators for the Accounting Engine."""

from datetime import datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.enums import (
    JournalSourceType,
    SystemLedgerRole,
    TransactionStatus,
    TransactionType,
)
from app.core.money import quantize_amount, quantize_money
from app.modules.accounts.models import Account
from app.modules.categories.models import Category
from app.modules.households.models import Household
from app.modules.investments.models import Investment
from app.modules.ledger.coa import (
    create_ledger_account_for_account,
    create_or_bind_ledger_account_for_category,
    get_system_ledger_account,
)
from app.modules.ledger.engine import EXCHANGE_RATE_PLACES, PostingLine, post_entry
from app.modules.ledger.models import JournalEntry
from app.modules.loans.models import Loan, LoanRepayment
from app.modules.transactions.models import Transaction
from app.modules.transfers.models import Transfer


async def ensure_account_ledger_id(session: AsyncSession, account: Account) -> UUID:
    if account.ledger_account_id is not None:
        return account.ledger_account_id
    ledger_account = await create_ledger_account_for_account(session, account)
    return ledger_account.id


async def ensure_category_ledger_id(session: AsyncSession, category: Category) -> UUID:
    if category.ledger_account_id is not None:
        return category.ledger_account_id
    ledger_account = await create_or_bind_ledger_account_for_category(session, category)
    return ledger_account.id


async def post_transaction_entry(
    session: AsyncSession,
    household: Household,
    transaction: Transaction,
) -> JournalEntry | None:
    """Create and link the posted journal entry for one confirmed transaction."""
    if transaction.status == TransactionStatus.DRAFT.value:
        return None

    account = await session.get(Account, transaction.account_id)
    if account is None:
        raise ValueError(f"Account {transaction.account_id} not found for transaction")
    account_ledger_id = await ensure_account_ledger_id(session, account)
    currency = str(transaction.currency).strip()

    if transaction.transaction_type == TransactionType.OPENING_BALANCE.value:
        if transaction.amount == 0:
            transaction.journal_entry_id = None
            return None
        equity = await get_system_ledger_account(
            session, household.id, SystemLedgerRole.OPENING_BALANCE_EQUITY
        )
        abs_amount = abs(transaction.amount)
        abs_base = abs(transaction.base_amount)
        if transaction.amount > 0:
            lines = [
                PostingLine(
                    ledger_account_id=account_ledger_id,
                    currency=currency,
                    debit_amount=abs_amount,
                    exchange_rate=transaction.exchange_rate,
                    base_debit=abs_base,
                    memo=transaction.description,
                ),
                PostingLine(
                    ledger_account_id=equity.id,
                    currency=currency,
                    credit_amount=abs_amount,
                    exchange_rate=transaction.exchange_rate,
                    base_credit=abs_base,
                    memo=transaction.description,
                ),
            ]
        else:
            lines = [
                PostingLine(
                    ledger_account_id=equity.id,
                    currency=currency,
                    debit_amount=abs_amount,
                    exchange_rate=transaction.exchange_rate,
                    base_debit=abs_base,
                    memo=transaction.description,
                ),
                PostingLine(
                    ledger_account_id=account_ledger_id,
                    currency=currency,
                    credit_amount=abs_amount,
                    exchange_rate=transaction.exchange_rate,
                    base_credit=abs_base,
                    memo=transaction.description,
                ),
            ]
        entry = await post_entry(
            session,
            household,
            source_type=JournalSourceType.OPENING_BALANCE,
            source_id=transaction.id,
            entry_date=transaction.transaction_date,
            description=transaction.description or f"Opening balance for {account.name}",
            lines=lines,
        )
        transaction.journal_entry_id = entry.id
        return entry

    if transaction.category_id is not None:
        category = await session.get(Category, transaction.category_id)
        if category is None:
            raise ValueError(f"Category {transaction.category_id} not found for transaction")
        category_ledger_id = await ensure_category_ledger_id(session, category)
    else:
        role = (
            SystemLedgerRole.UNCATEGORIZED_INCOME
            if transaction.transaction_type == TransactionType.INCOME.value
            else SystemLedgerRole.UNCATEGORIZED_EXPENSE
        )
        category_ledger_id = (await get_system_ledger_account(session, household.id, role)).id

    if transaction.transaction_type == TransactionType.INCOME.value:
        lines = [
            PostingLine(
                ledger_account_id=account_ledger_id,
                currency=currency,
                debit_amount=transaction.amount,
                exchange_rate=transaction.exchange_rate,
                base_debit=transaction.base_amount,
                memo=transaction.description,
            ),
            PostingLine(
                ledger_account_id=category_ledger_id,
                currency=currency,
                credit_amount=transaction.amount,
                exchange_rate=transaction.exchange_rate,
                base_credit=transaction.base_amount,
                memo=transaction.description,
            ),
        ]
    else:
        lines = [
            PostingLine(
                ledger_account_id=category_ledger_id,
                currency=currency,
                debit_amount=transaction.amount,
                exchange_rate=transaction.exchange_rate,
                base_debit=transaction.base_amount,
                memo=transaction.description,
            ),
            PostingLine(
                ledger_account_id=account_ledger_id,
                currency=currency,
                credit_amount=transaction.amount,
                exchange_rate=transaction.exchange_rate,
                base_credit=transaction.base_amount,
                memo=transaction.description,
            ),
        ]

    entry = await post_entry(
        session,
        household,
        source_type=JournalSourceType.TRANSACTION,
        source_id=transaction.id,
        entry_date=transaction.transaction_date,
        description=transaction.description,
        lines=lines,
    )
    transaction.journal_entry_id = entry.id
    return entry


async def post_transfer_entry(
    session: AsyncSession,
    household: Household,
    transfer: Transfer,
    *,
    fee_base_amount: Decimal | None = None,
    fee_exchange_rate: Decimal | None = None,
) -> JournalEntry | None:
    """Create and link the posted journal entry for one confirmed transfer (2 or 4 lines)."""
    if transfer.status == TransactionStatus.DRAFT.value:
        return None
    if transfer.base_amount is None:
        raise ValueError(f"Transfer {transfer.id} has no base_amount")

    from_account = await session.get(Account, transfer.from_account_id)
    to_account = await session.get(Account, transfer.to_account_id)
    if from_account is None or to_account is None:
        raise ValueError(f"Accounts missing for transfer {transfer.id}")

    from_ledger_id = await ensure_account_ledger_id(session, from_account)
    to_ledger_id = await ensure_account_ledger_id(session, to_account)

    base_currency = str(household.base_currency).strip()
    from_currency = str(transfer.from_currency).strip()
    to_currency = str(transfer.to_currency).strip()
    fee_currency = str(transfer.fee_currency).strip()
    base_amount = quantize_money(transfer.base_amount)

    to_rate = (
        Decimal("1")
        if to_currency == base_currency
        else quantize_amount(base_amount / transfer.to_amount, EXCHANGE_RATE_PLACES)
    )
    from_rate = (
        Decimal("1")
        if from_currency == base_currency
        else quantize_amount(base_amount / transfer.from_amount, EXCHANGE_RATE_PLACES)
    )

    lines: list[PostingLine] = [
        PostingLine(
            ledger_account_id=to_ledger_id,
            currency=to_currency,
            debit_amount=transfer.to_amount,
            exchange_rate=to_rate,
            base_debit=base_amount,
            memo=transfer.description,
        ),
        PostingLine(
            ledger_account_id=from_ledger_id,
            currency=from_currency,
            credit_amount=transfer.from_amount,
            exchange_rate=from_rate,
            base_credit=base_amount,
            memo=transfer.description,
        ),
    ]

    if transfer.fee > 0:
        fee_expense = await get_system_ledger_account(
            session, household.id, SystemLedgerRole.TRANSFER_FEE_EXPENSE
        )
        if fee_currency == base_currency:
            resolved_fee_rate = Decimal("1")
            resolved_fee_base = quantize_money(transfer.fee)
        elif fee_base_amount is not None and fee_exchange_rate is not None:
            resolved_fee_rate = quantize_amount(fee_exchange_rate, EXCHANGE_RATE_PLACES)
            resolved_fee_base = quantize_money(fee_base_amount)
        elif fee_currency == from_currency:
            resolved_fee_rate = from_rate
            resolved_fee_base = quantize_money(transfer.fee * base_amount / transfer.from_amount)
        elif fee_currency == to_currency:
            resolved_fee_rate = to_rate
            resolved_fee_base = quantize_money(transfer.fee * base_amount / transfer.to_amount)
        else:
            raise ValueError(f"Missing fee exchange rate for transfer {transfer.id}")

        fee_memo = f"Transfer fee for transfer {transfer.id}"
        lines.extend(
            [
                PostingLine(
                    ledger_account_id=fee_expense.id,
                    currency=fee_currency,
                    debit_amount=transfer.fee,
                    exchange_rate=resolved_fee_rate,
                    base_debit=resolved_fee_base,
                    memo=fee_memo,
                ),
                PostingLine(
                    ledger_account_id=from_ledger_id,
                    currency=fee_currency,
                    credit_amount=transfer.fee,
                    exchange_rate=resolved_fee_rate,
                    base_credit=resolved_fee_base,
                    memo=fee_memo,
                ),
            ]
        )

    entry = await post_entry(
        session,
        household,
        source_type=JournalSourceType.TRANSFER,
        source_id=transfer.id,
        entry_date=transfer.transfer_date,
        description=transfer.description,
        lines=lines,
    )
    transfer.journal_entry_id = entry.id
    return entry


async def post_investment_redeem_entry(
    session: AsyncSession,
    household: Household,
    investment: Investment,
    transfer: Transfer,
    *,
    principal: Decimal,
    to_amount: Decimal,
    pnl: Decimal,
    base_rate: Decimal,
) -> JournalEntry:
    """Create the single 2-or-3-line journal entry for an investment redemption."""
    inv_account = await session.get(Account, investment.account_id)
    cash_account = await session.get(Account, transfer.to_account_id)
    if inv_account is None or cash_account is None:
        raise ValueError(f"Accounts missing for investment redeem {investment.id}")

    inv_ledger_id = await ensure_account_ledger_id(session, inv_account)
    cash_ledger_id = await ensure_account_ledger_id(session, cash_account)

    currency = str(investment.currency).strip()
    base_currency = str(household.base_currency).strip()
    effective_rate = (
        Decimal("1")
        if currency == base_currency
        else quantize_amount(base_rate, EXCHANGE_RATE_PLACES)
    )
    base_proceeds = quantize_money(to_amount * effective_rate)

    if pnl == Decimal("0"):
        lines = [
            PostingLine(
                ledger_account_id=cash_ledger_id,
                currency=currency,
                debit_amount=to_amount,
                exchange_rate=effective_rate,
                base_debit=base_proceeds,
                memo=transfer.description,
            ),
            PostingLine(
                ledger_account_id=inv_ledger_id,
                currency=currency,
                credit_amount=principal,
                exchange_rate=effective_rate,
                base_credit=base_proceeds,
                memo=transfer.description,
            ),
        ]
    elif pnl > Decimal("0"):
        gain_account = await get_system_ledger_account(
            session, household.id, SystemLedgerRole.INVESTMENT_REALIZED_GAIN
        )
        base_pnl = quantize_money(pnl * effective_rate)
        base_principal = base_proceeds - base_pnl
        lines = [
            PostingLine(
                ledger_account_id=cash_ledger_id,
                currency=currency,
                debit_amount=to_amount,
                exchange_rate=effective_rate,
                base_debit=base_proceeds,
                memo=transfer.description,
            ),
        ]
        if principal > Decimal("0"):
            lines.append(
                PostingLine(
                    ledger_account_id=inv_ledger_id,
                    currency=currency,
                    credit_amount=principal,
                    exchange_rate=effective_rate,
                    base_credit=base_principal,
                    memo=transfer.description,
                )
            )
            gain_base = base_pnl
        else:
            gain_base = base_proceeds
        lines.append(
            PostingLine(
                ledger_account_id=gain_account.id,
                currency=currency,
                credit_amount=pnl,
                exchange_rate=effective_rate,
                base_credit=gain_base,
                memo=f"Investment redeem gain for {investment.name}",
            )
        )
    else:
        loss_account = await get_system_ledger_account(
            session, household.id, SystemLedgerRole.INVESTMENT_REALIZED_LOSS
        )
        abs_pnl = abs(pnl)
        base_pnl = quantize_money(abs_pnl * effective_rate)
        base_principal = base_proceeds + base_pnl
        lines = [
            PostingLine(
                ledger_account_id=cash_ledger_id,
                currency=currency,
                debit_amount=to_amount,
                exchange_rate=effective_rate,
                base_debit=base_proceeds,
                memo=transfer.description,
            ),
            PostingLine(
                ledger_account_id=loss_account.id,
                currency=currency,
                debit_amount=abs_pnl,
                exchange_rate=effective_rate,
                base_debit=base_pnl,
                memo=f"Investment redeem loss for {investment.name}",
            ),
            PostingLine(
                ledger_account_id=inv_ledger_id,
                currency=currency,
                credit_amount=principal,
                exchange_rate=effective_rate,
                base_credit=base_principal,
                memo=transfer.description,
            ),
        ]

    entry = await post_entry(
        session,
        household,
        source_type=JournalSourceType.INVESTMENT_REDEEM,
        source_id=transfer.id,
        entry_date=transfer.transfer_date,
        description=transfer.description,
        lines=lines,
    )
    transfer.journal_entry_id = entry.id
    return entry


async def post_loan_create_entry(
    session: AsyncSession,
    household: Household,
    loan: Loan,
    *,
    remaining_principal: Decimal,
    entry_date: datetime,
    disburse_to_account: Account | None = None,
) -> JournalEntry | None:
    """Post disbursement or stock opening-balance entry for a newly created loan."""
    loan_currency = str(loan.currency).strip()
    rate = loan.exchange_rate

    if disburse_to_account is not None:
        to_ledger_id = await ensure_account_ledger_id(session, disburse_to_account)
        desc = f"Loan disbursement: {loan.name}"
        lines = [
            PostingLine(
                ledger_account_id=to_ledger_id,
                currency=loan_currency,
                debit_amount=loan.principal,
                exchange_rate=rate,
                base_debit=loan.base_amount,
                memo=desc,
            ),
            PostingLine(
                ledger_account_id=loan.ledger_account_id,
                currency=loan_currency,
                credit_amount=loan.principal,
                exchange_rate=rate,
                base_credit=loan.base_amount,
                memo=desc,
            ),
        ]
        return await post_entry(
            session,
            household,
            source_type=JournalSourceType.LOAN_DISBURSE,
            source_id=loan.id,
            entry_date=entry_date,
            description=desc,
            lines=lines,
        )

    if remaining_principal <= 0:
        return None

    equity = await get_system_ledger_account(
        session, household.id, SystemLedgerRole.OPENING_BALANCE_EQUITY
    )
    base_rem = quantize_money(remaining_principal * rate)
    desc = f"Opening loan balance: {loan.name}"
    lines = [
        PostingLine(
            ledger_account_id=equity.id,
            currency=loan_currency,
            debit_amount=remaining_principal,
            exchange_rate=rate,
            base_debit=base_rem,
            memo=desc,
        ),
        PostingLine(
            ledger_account_id=loan.ledger_account_id,
            currency=loan_currency,
            credit_amount=remaining_principal,
            exchange_rate=rate,
            base_credit=base_rem,
            memo=desc,
        ),
    ]
    return await post_entry(
        session,
        household,
        source_type=JournalSourceType.OPENING_BALANCE,
        source_id=loan.id,
        entry_date=entry_date,
        description=desc,
        lines=lines,
    )


async def post_loan_repayment_entry(
    session: AsyncSession,
    household: Household,
    loan: Loan,
    repayment: LoanRepayment,
    *,
    from_account: Account,
    entry_date: datetime,
    current_orig_remaining: Decimal,
    current_base_remaining: Decimal,
) -> JournalEntry:
    """Post split principal/interest repayment entry (plus FX gain/loss if foreign currency)."""
    from_ledger_id = await ensure_account_ledger_id(session, from_account)
    loan_currency = str(loan.currency).strip()
    base_currency = str(household.base_currency).strip()
    hist_rate = loan.exchange_rate
    pay_rate = repayment.exchange_rate

    if repayment.principal_amount == 0:
        base_principal_hist = Decimal("0")
    elif repayment.principal_amount == current_orig_remaining:
        base_principal_hist = max(Decimal("0"), current_base_remaining)
    else:
        base_principal_hist = quantize_money(repayment.principal_amount * hist_rate)

    base_principal_pay = repayment.base_principal
    desc = repayment.description or f"Loan repayment: {loan.name}"
    lines: list[PostingLine] = []

    if repayment.principal_amount > 0:
        lines.append(
            PostingLine(
                ledger_account_id=loan.ledger_account_id,
                currency=loan_currency,
                debit_amount=repayment.principal_amount,
                exchange_rate=hist_rate,
                base_debit=base_principal_hist,
                memo=f"{desc} (principal)",
            )
        )
    if repayment.interest_amount > 0:
        interest_acc = await get_system_ledger_account(
            session, household.id, SystemLedgerRole.LOAN_INTEREST_EXPENSE
        )
        lines.append(
            PostingLine(
                ledger_account_id=interest_acc.id,
                currency=loan_currency,
                debit_amount=repayment.interest_amount,
                exchange_rate=pay_rate,
                base_debit=repayment.base_interest,
                memo=f"{desc} (interest)",
            )
        )

    lines.append(
        PostingLine(
            ledger_account_id=from_ledger_id,
            currency=loan_currency,
            credit_amount=repayment.total_amount,
            exchange_rate=pay_rate,
            base_credit=repayment.base_total,
            memo=desc,
        )
    )

    fx_diff = base_principal_pay - base_principal_hist
    if fx_diff > 0:
        fx_loss = await get_system_ledger_account(session, household.id, SystemLedgerRole.FX_LOSS)
        lines.append(
            PostingLine(
                ledger_account_id=fx_loss.id,
                currency=base_currency,
                debit_amount=fx_diff,
                exchange_rate=Decimal("1"),
                base_debit=fx_diff,
                memo=f"FX loss on loan repayment: {loan.name}",
            )
        )
    elif fx_diff < 0:
        fx_gain = await get_system_ledger_account(session, household.id, SystemLedgerRole.FX_GAIN)
        gain = abs(fx_diff)
        lines.append(
            PostingLine(
                ledger_account_id=fx_gain.id,
                currency=base_currency,
                credit_amount=gain,
                exchange_rate=Decimal("1"),
                base_credit=gain,
                memo=f"FX gain on loan repayment: {loan.name}",
            )
        )

    return await post_entry(
        session,
        household,
        source_type=JournalSourceType.LOAN_REPAY,
        source_id=repayment.id,
        entry_date=entry_date,
        description=desc,
        lines=lines,
    )


async def post_loan_settle_entry(
    session: AsyncSession,
    household: Household,
    loan: Loan,
    *,
    entry_date: datetime,
    orig_remaining: Decimal,
    base_remaining: Decimal,
) -> JournalEntry | None:
    """Write off any remaining loan principal to loan_writeoff_equity on settle."""
    if orig_remaining <= 0:
        return None
    writeoff = await get_system_ledger_account(
        session, household.id, SystemLedgerRole.LOAN_WRITEOFF_EQUITY
    )
    loan_currency = str(loan.currency).strip()
    base_wo = max(Decimal("0"), base_remaining)
    eff_rate = (
        loan.exchange_rate
        if base_wo == 0
        else quantize_amount(base_wo / orig_remaining, EXCHANGE_RATE_PLACES)
    )
    desc = f"Loan writeoff on settle: {loan.name}"
    lines = [
        PostingLine(
            ledger_account_id=loan.ledger_account_id,
            currency=loan_currency,
            debit_amount=orig_remaining,
            exchange_rate=eff_rate,
            base_debit=base_wo,
            memo=desc,
        ),
        PostingLine(
            ledger_account_id=writeoff.id,
            currency=loan_currency,
            credit_amount=orig_remaining,
            exchange_rate=eff_rate,
            base_credit=base_wo,
            memo=desc,
        ),
    ]
    return await post_entry(
        session,
        household,
        source_type=JournalSourceType.LOAN_SETTLE,
        source_id=loan.id,
        entry_date=entry_date,
        description=desc,
        lines=lines,
        audit_entry=True,
    )
