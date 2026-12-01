"""Idempotent historical backfill from legacy business tables to ledger.*."""

from collections import defaultdict
from datetime import date, datetime, time
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import sqlalchemy as sa

from app.core.enums import JournalSourceType, SystemLedgerRole
from app.core.money import quantize_amount, quantize_money
from app.modules.ledger.coa import (
    BUILTIN_CATEGORY_ROLE_MAP,
    SYSTEM_ACCOUNT_SPECS,
    account_classification,
    category_classification,
)

EXCHANGE_RATE_PLACES = 12


def _next_code(connection: sa.Connection, prefix: str) -> str:
    seq = int(
        connection.execute(sa.text("SELECT nextval('ledger.ledger_account_code_seq')")).scalar_one()
    )
    return f"{prefix}-{seq:04d}"


def _next_entry_no(connection: sa.Connection, prefix: str, entry_date: datetime) -> str:
    seq = int(
        connection.execute(sa.text("SELECT nextval('ledger.journal_entry_no_seq')")).scalar_one()
    )
    return f"{prefix}-{entry_date.strftime('%Y%m%d')}-{seq}"


def _insert_entry(
    connection: sa.Connection,
    *,
    household_id: UUID,
    entry_date: datetime,
    source_type: str,
    source_id: UUID | None,
    reverses_entry_id: UUID | None,
    base_currency: str,
    description: str | None,
    prefix: str,
    lines: list[dict[str, Any]],
) -> UUID:
    entry_id = uuid4()
    entry_no = _next_entry_no(connection, prefix, entry_date)
    connection.execute(
        sa.text(
            """
            INSERT INTO ledger.journal_entries (
                id, household_id, entry_no, entry_date, status, source_type,
                source_id, reverses_entry_id, base_currency, description
            )
            VALUES (
                :id, :household_id, :entry_no, :entry_date, 'posted', :source_type,
                :source_id, :reverses_entry_id, :base_currency, :description
            )
            """
        ),
        {
            "id": entry_id,
            "household_id": household_id,
            "entry_no": entry_no,
            "entry_date": entry_date,
            "source_type": source_type,
            "source_id": source_id,
            "reverses_entry_id": reverses_entry_id,
            "base_currency": base_currency,
            "description": description,
        },
    )
    for line_no, line in enumerate(lines, start=1):
        connection.execute(
            sa.text(
                """
                INSERT INTO ledger.journal_entry_lines (
                    id, journal_entry_id, line_no, ledger_account_id, currency,
                    debit_amount, credit_amount, exchange_rate,
                    base_debit, base_credit, memo
                )
                VALUES (
                    :id, :journal_entry_id, :line_no, :ledger_account_id, :currency,
                    :debit_amount, :credit_amount, :exchange_rate,
                    :base_debit, :base_credit, :memo
                )
                """
            ),
            {
                "id": uuid4(),
                "journal_entry_id": entry_id,
                "line_no": line_no,
                "ledger_account_id": line["ledger_account_id"],
                "currency": line["currency"],
                "debit_amount": line["debit_amount"],
                "credit_amount": line["credit_amount"],
                "exchange_rate": line["exchange_rate"],
                "base_debit": line["base_debit"],
                "base_credit": line["base_credit"],
                "memo": line.get("memo"),
            },
        )
    return entry_id


def _reverse_existing_entry(
    connection: sa.Connection,
    *,
    household_id: UUID,
    base_currency: str,
    orig_entry_id: UUID,
    occurred_at: datetime,
    source_id: UUID,
    description: str | None,
) -> UUID:
    connection.execute(
        sa.text("UPDATE ledger.journal_entries SET status = 'reversed' WHERE id = :id"),
        {"id": orig_entry_id},
    )
    orig_lines = connection.execute(
        sa.text(
            """
            SELECT ledger_account_id, currency, debit_amount, credit_amount,
                   exchange_rate, base_debit, base_credit, memo
            FROM ledger.journal_entry_lines
            WHERE journal_entry_id = :id
            ORDER BY line_no ASC
            """
        ),
        {"id": orig_entry_id},
    ).all()
    mirrored = [
        {
            "ledger_account_id": row.ledger_account_id,
            "currency": str(row.currency).strip(),
            "debit_amount": row.credit_amount,
            "credit_amount": row.debit_amount,
            "exchange_rate": row.exchange_rate,
            "base_debit": row.base_credit,
            "base_credit": row.base_debit,
            "memo": row.memo,
        }
        for row in orig_lines
    ]
    return _insert_entry(
        connection,
        household_id=household_id,
        entry_date=occurred_at,
        source_type=JournalSourceType.REVERSAL.value,
        source_id=source_id,
        reverses_entry_id=orig_entry_id,
        base_currency=base_currency,
        description=description,
        prefix="REV",
        lines=mirrored,
    )


def backfill_ledger(connection: sa.Connection) -> None:
    """Backfill COA bindings and historical transactions/transfers into ledger.*."""
    households = connection.execute(sa.text("SELECT id, base_currency FROM core.households")).all()
    household_base = {row.id: str(row.base_currency).strip() for row in households}

    # 1. System accounts per household
    sys_accounts: dict[tuple[UUID, str], UUID] = {}
    for household_id, _base_currency in households:
        existing = connection.execute(
            sa.text(
                "SELECT id, system_role FROM ledger.ledger_accounts "
                "WHERE household_id = :hid AND system_role IS NOT NULL"
            ),
            {"hid": household_id},
        ).all()
        for row in existing:
            sys_accounts[(household_id, row.system_role)] = row.id
        for spec in SYSTEM_ACCOUNT_SPECS:
            if (household_id, spec.role.value) in sys_accounts:
                continue
            la_id = uuid4()
            connection.execute(
                sa.text(
                    """
                    INSERT INTO ledger.ledger_accounts (
                        id, household_id, code, name, account_class, normal_balance,
                        parent_id, system_role, is_system, is_active
                    )
                    VALUES (
                        :id, :household_id, :code, :name, :account_class, :normal_balance,
                        NULL, :system_role, true, true
                    )
                    """
                ),
                {
                    "id": la_id,
                    "household_id": household_id,
                    "code": spec.code,
                    "name": spec.name,
                    "account_class": spec.account_class.value,
                    "normal_balance": spec.normal_balance.value,
                    "system_role": spec.role.value,
                },
            )
            sys_accounts[(household_id, spec.role.value)] = la_id

    # 2a. Accounts -> ledger_accounts
    accounts = connection.execute(
        sa.text(
            "SELECT id, household_id, name, account_type, is_active, ledger_account_id "
            "FROM core.accounts ORDER BY created_at ASC"
        )
    ).all()
    account_ledger: dict[UUID, UUID] = {}
    for acc in accounts:
        if acc.ledger_account_id is not None:
            account_ledger[acc.id] = acc.ledger_account_id
            continue
        acc_class, norm_bal, prefix = account_classification(str(acc.account_type).strip())
        la_id = uuid4()
        connection.execute(
            sa.text(
                """
                INSERT INTO ledger.ledger_accounts (
                    id, household_id, code, name, account_class, normal_balance,
                    parent_id, system_role, is_system, is_active
                )
                VALUES (
                    :id, :household_id, :code, :name, :account_class, :normal_balance,
                    NULL, NULL, false, :is_active
                )
                """
            ),
            {
                "id": la_id,
                "household_id": acc.household_id,
                "code": _next_code(connection, prefix),
                "name": acc.name,
                "account_class": acc_class,
                "normal_balance": norm_bal,
                "is_active": acc.is_active,
            },
        )
        connection.execute(
            sa.text("UPDATE core.accounts SET ledger_account_id = :la_id WHERE id = :id"),
            {"la_id": la_id, "id": acc.id},
        )
        account_ledger[acc.id] = la_id

    # 2b. Categories -> ledger_accounts (roots first, then children)
    categories = connection.execute(
        sa.text(
            "SELECT id, household_id, name, category_type, parent_id, is_active, ledger_account_id "
            "FROM finance.categories "
            "ORDER BY (parent_id IS NOT NULL) ASC, created_at ASC"
        )
    ).all()
    category_ledger: dict[UUID, UUID] = {}
    bound_system_cats: set[tuple[UUID, UUID]] = set()
    for cat in categories:
        if cat.ledger_account_id is not None:
            category_ledger[cat.id] = cat.ledger_account_id
            bound_system_cats.add((cat.household_id, cat.ledger_account_id))
    for cat in categories:
        if cat.ledger_account_id is not None:
            continue
        role = BUILTIN_CATEGORY_ROLE_MAP.get((cat.name, cat.category_type))
        if role is not None and cat.parent_id is None:
            sys_id = sys_accounts[(cat.household_id, role.value)]
            if (cat.household_id, sys_id) not in bound_system_cats:
                connection.execute(
                    sa.text(
                        "UPDATE finance.categories SET ledger_account_id = :la_id WHERE id = :id"
                    ),
                    {"la_id": sys_id, "id": cat.id},
                )
                category_ledger[cat.id] = sys_id
                bound_system_cats.add((cat.household_id, sys_id))
                continue
        acc_class, norm_bal, prefix = category_classification(cat.category_type)
        la_id = uuid4()
        parent_la_id = category_ledger.get(cat.parent_id) if cat.parent_id is not None else None
        connection.execute(
            sa.text(
                """
                INSERT INTO ledger.ledger_accounts (
                    id, household_id, code, name, account_class, normal_balance,
                    parent_id, system_role, is_system, is_active
                )
                VALUES (
                    :id, :household_id, :code, :name, :account_class, :normal_balance,
                    :parent_id, NULL, false, :is_active
                )
                """
            ),
            {
                "id": la_id,
                "household_id": cat.household_id,
                "code": _next_code(connection, prefix),
                "name": cat.name,
                "account_class": acc_class,
                "normal_balance": norm_bal,
                "parent_id": parent_la_id,
                "is_active": cat.is_active,
            },
        )
        connection.execute(
            sa.text("UPDATE finance.categories SET ledger_account_id = :la_id WHERE id = :id"),
            {"la_id": la_id, "id": cat.id},
        )
        category_ledger[cat.id] = la_id

    # 2c. Loans -> ledger_accounts (COA binding only; loan balances backfill in Phase 4)
    loans = connection.execute(
        sa.text(
            "SELECT id, household_id, name, ledger_account_id FROM finance.loans "
            "WHERE ledger_account_id IS NULL ORDER BY created_at ASC"
        )
    ).all()
    for loan in loans:
        la_id = uuid4()
        connection.execute(
            sa.text(
                """
                INSERT INTO ledger.ledger_accounts (
                    id, household_id, code, name, account_class, normal_balance,
                    parent_id, system_role, is_system, is_active
                )
                VALUES (
                    :id, :household_id, :code, :name, 'liability', 'credit',
                    NULL, NULL, false, true
                )
                """
            ),
            {
                "id": la_id,
                "household_id": loan.household_id,
                "code": _next_code(connection, "2101"),
                "name": loan.name,
            },
        )
        connection.execute(
            sa.text("UPDATE finance.loans SET ledger_account_id = :la_id WHERE id = :id"),
            {"la_id": la_id, "id": loan.id},
        )

    # 3. Stage 1: Original confirmed/reversed transactions (excluding transfer-derived & drafts)
    orig_txs = connection.execute(
        sa.text(
            """
            SELECT id, household_id, account_id, category_id, transaction_type,
                   amount, currency, base_amount, exchange_rate, transaction_date,
                   description
            FROM finance.transactions
            WHERE status IN ('confirmed', 'reversed')
              AND reverses_transaction_id IS NULL
              AND transfer_id IS NULL
              AND journal_entry_id IS NULL
            ORDER BY created_at ASC
            """
        )
    ).all()
    tx_entry_map: dict[UUID, UUID] = {}
    for row in connection.execute(
        sa.text(
            "SELECT id, journal_entry_id FROM finance.transactions "
            "WHERE journal_entry_id IS NOT NULL"
        )
    ).all():
        tx_entry_map[row.id] = row.journal_entry_id

    for tx in orig_txs:
        acc_la = account_ledger[tx.account_id]
        currency = str(tx.currency).strip()
        base_cur = household_base[tx.household_id]
        amount = Decimal(tx.amount)
        base_amount = Decimal(tx.base_amount)
        rate = Decimal("1") if currency == base_cur else Decimal(tx.exchange_rate)

        if tx.transaction_type == "opening_balance":
            if amount == 0:
                continue
            eq_la = sys_accounts[(tx.household_id, SystemLedgerRole.OPENING_BALANCE_EQUITY.value)]
            abs_amt = abs(amount)
            abs_base = abs(base_amount)
            if amount > 0:
                lines = [
                    {
                        "ledger_account_id": acc_la,
                        "currency": currency,
                        "debit_amount": abs_amt,
                        "credit_amount": Decimal("0"),
                        "exchange_rate": rate,
                        "base_debit": abs_base,
                        "base_credit": Decimal("0"),
                        "memo": tx.description,
                    },
                    {
                        "ledger_account_id": eq_la,
                        "currency": currency,
                        "debit_amount": Decimal("0"),
                        "credit_amount": abs_amt,
                        "exchange_rate": rate,
                        "base_debit": Decimal("0"),
                        "base_credit": abs_base,
                        "memo": tx.description,
                    },
                ]
            else:
                lines = [
                    {
                        "ledger_account_id": eq_la,
                        "currency": currency,
                        "debit_amount": abs_amt,
                        "credit_amount": Decimal("0"),
                        "exchange_rate": rate,
                        "base_debit": abs_base,
                        "base_credit": Decimal("0"),
                        "memo": tx.description,
                    },
                    {
                        "ledger_account_id": acc_la,
                        "currency": currency,
                        "debit_amount": Decimal("0"),
                        "credit_amount": abs_amt,
                        "exchange_rate": rate,
                        "base_debit": Decimal("0"),
                        "base_credit": abs_base,
                        "memo": tx.description,
                    },
                ]
            je_id = _insert_entry(
                connection,
                household_id=tx.household_id,
                entry_date=tx.transaction_date,
                source_type=JournalSourceType.OPENING_BALANCE.value,
                source_id=tx.id,
                reverses_entry_id=None,
                base_currency=base_cur,
                description=tx.description or "Opening balance",
                prefix="JE",
                lines=lines,
            )
        else:
            if tx.category_id is not None:
                cat_la = category_ledger[tx.category_id]
            else:
                role = (
                    SystemLedgerRole.UNCATEGORIZED_INCOME
                    if tx.transaction_type == "income"
                    else SystemLedgerRole.UNCATEGORIZED_EXPENSE
                )
                cat_la = sys_accounts[(tx.household_id, role.value)]
            if tx.transaction_type == "income":
                lines = [
                    {
                        "ledger_account_id": acc_la,
                        "currency": currency,
                        "debit_amount": amount,
                        "credit_amount": Decimal("0"),
                        "exchange_rate": rate,
                        "base_debit": base_amount,
                        "base_credit": Decimal("0"),
                        "memo": tx.description,
                    },
                    {
                        "ledger_account_id": cat_la,
                        "currency": currency,
                        "debit_amount": Decimal("0"),
                        "credit_amount": amount,
                        "exchange_rate": rate,
                        "base_debit": Decimal("0"),
                        "base_credit": base_amount,
                        "memo": tx.description,
                    },
                ]
            else:
                lines = [
                    {
                        "ledger_account_id": cat_la,
                        "currency": currency,
                        "debit_amount": amount,
                        "credit_amount": Decimal("0"),
                        "exchange_rate": rate,
                        "base_debit": base_amount,
                        "base_credit": Decimal("0"),
                        "memo": tx.description,
                    },
                    {
                        "ledger_account_id": acc_la,
                        "currency": currency,
                        "debit_amount": Decimal("0"),
                        "credit_amount": amount,
                        "exchange_rate": rate,
                        "base_debit": Decimal("0"),
                        "base_credit": base_amount,
                        "memo": tx.description,
                    },
                ]
            je_id = _insert_entry(
                connection,
                household_id=tx.household_id,
                entry_date=tx.transaction_date,
                source_type=JournalSourceType.TRANSACTION.value,
                source_id=tx.id,
                reverses_entry_id=None,
                base_currency=base_cur,
                description=tx.description,
                prefix="JE",
                lines=lines,
            )

        connection.execute(
            sa.text("UPDATE finance.transactions SET journal_entry_id = :je_id WHERE id = :id"),
            {"je_id": je_id, "id": tx.id},
        )
        tx_entry_map[tx.id] = je_id

    # 3b. Original confirmed/reversed transfers (including investment redeem & fee legs)
    redeem_links = {
        row.transfer_id: row.investment_id
        for row in connection.execute(
            sa.text(
                "SELECT transfer_id, investment_id FROM finance.investment_transfers "
                "WHERE direction = 'redeem'"
            )
        ).all()
    }
    orig_transfers = connection.execute(
        sa.text(
            """
            SELECT id, household_id, from_account_id, to_account_id,
                   from_amount, from_currency, to_amount, to_currency,
                   base_amount, fee, fee_currency, transfer_date, description
            FROM finance.transfers
            WHERE status IN ('confirmed', 'reversed')
              AND reverses_transfer_id IS NULL
              AND journal_entry_id IS NULL
            ORDER BY created_at ASC
            """
        )
    ).all()
    tr_entry_map: dict[UUID, UUID] = {}
    for row in connection.execute(
        sa.text(
            "SELECT id, journal_entry_id FROM finance.transfers WHERE journal_entry_id IS NOT NULL"
        )
    ).all():
        tr_entry_map[row.id] = row.journal_entry_id

    for tr in orig_transfers:
        base_cur = household_base[tr.household_id]
        from_la = account_ledger[tr.from_account_id]
        to_la = account_ledger[tr.to_account_id]
        from_cur = str(tr.from_currency).strip()
        to_cur = str(tr.to_currency).strip()
        fee_cur = str(tr.fee_currency).strip()
        from_amt = Decimal(tr.from_amount)
        to_amt = Decimal(tr.to_amount)
        base_amt = quantize_money(Decimal(tr.base_amount or to_amt))
        fee_amt = Decimal(tr.fee)

        to_rate = (
            Decimal("1")
            if to_cur == base_cur
            else quantize_amount(base_amt / to_amt, EXCHANGE_RATE_PLACES)
        )
        from_rate = (
            Decimal("1")
            if from_cur == base_cur
            else quantize_amount(base_amt / from_amt, EXCHANGE_RATE_PLACES)
        )

        derived = connection.execute(
            sa.text(
                """
                SELECT transaction_type, amount, base_amount, exchange_rate
                FROM finance.transactions
                WHERE transfer_id = :tid AND reverses_transaction_id IS NULL
                ORDER BY created_at ASC
                LIMIT 1
                """
            ),
            {"tid": tr.id},
        ).first()

        if tr.id in redeem_links:
            source_type = JournalSourceType.INVESTMENT_REDEEM.value
            if derived is None:
                lines = [
                    {
                        "ledger_account_id": to_la,
                        "currency": to_cur,
                        "debit_amount": to_amt,
                        "credit_amount": Decimal("0"),
                        "exchange_rate": to_rate,
                        "base_debit": base_amt,
                        "base_credit": Decimal("0"),
                        "memo": tr.description,
                    },
                    {
                        "ledger_account_id": from_la,
                        "currency": from_cur,
                        "debit_amount": Decimal("0"),
                        "credit_amount": to_amt,
                        "exchange_rate": from_rate,
                        "base_debit": Decimal("0"),
                        "base_credit": base_amt,
                        "memo": tr.description,
                    },
                ]
            elif derived.transaction_type == "income":
                pnl_amt = Decimal(derived.amount)
                pnl_base = quantize_money(Decimal(derived.base_amount))
                pnl_rate = Decimal("1") if to_cur == base_cur else Decimal(derived.exchange_rate)
                principal_amt = to_amt - pnl_amt
                lines = [
                    {
                        "ledger_account_id": to_la,
                        "currency": to_cur,
                        "debit_amount": to_amt,
                        "credit_amount": Decimal("0"),
                        "exchange_rate": to_rate,
                        "base_debit": base_amt,
                        "base_credit": Decimal("0"),
                        "memo": tr.description,
                    }
                ]
                if principal_amt > 0:
                    lines.append(
                        {
                            "ledger_account_id": from_la,
                            "currency": from_cur,
                            "debit_amount": Decimal("0"),
                            "credit_amount": principal_amt,
                            "exchange_rate": from_rate,
                            "base_debit": Decimal("0"),
                            "base_credit": base_amt - pnl_base,
                            "memo": tr.description,
                        }
                    )
                    gain_base = pnl_base
                else:
                    gain_base = base_amt
                lines.append(
                    {
                        "ledger_account_id": sys_accounts[
                            (tr.household_id, SystemLedgerRole.INVESTMENT_REALIZED_GAIN.value)
                        ],
                        "currency": to_cur,
                        "debit_amount": Decimal("0"),
                        "credit_amount": pnl_amt,
                        "exchange_rate": pnl_rate,
                        "base_debit": Decimal("0"),
                        "base_credit": gain_base,
                        "memo": "Investment redeem gain",
                    }
                )
            else:
                pnl_amt = Decimal(derived.amount)
                pnl_base = quantize_money(Decimal(derived.base_amount))
                pnl_rate = Decimal("1") if to_cur == base_cur else Decimal(derived.exchange_rate)
                principal_amt = to_amt + pnl_amt
                lines = [
                    {
                        "ledger_account_id": to_la,
                        "currency": to_cur,
                        "debit_amount": to_amt,
                        "credit_amount": Decimal("0"),
                        "exchange_rate": to_rate,
                        "base_debit": base_amt,
                        "base_credit": Decimal("0"),
                        "memo": tr.description,
                    },
                    {
                        "ledger_account_id": sys_accounts[
                            (tr.household_id, SystemLedgerRole.INVESTMENT_REALIZED_LOSS.value)
                        ],
                        "currency": to_cur,
                        "debit_amount": pnl_amt,
                        "credit_amount": Decimal("0"),
                        "exchange_rate": pnl_rate,
                        "base_debit": pnl_base,
                        "base_credit": Decimal("0"),
                        "memo": "Investment redeem loss",
                    },
                    {
                        "ledger_account_id": from_la,
                        "currency": from_cur,
                        "debit_amount": Decimal("0"),
                        "credit_amount": principal_amt,
                        "exchange_rate": from_rate,
                        "base_debit": Decimal("0"),
                        "base_credit": base_amt + pnl_base,
                        "memo": tr.description,
                    },
                ]
        else:
            source_type = JournalSourceType.TRANSFER.value
            lines = [
                {
                    "ledger_account_id": to_la,
                    "currency": to_cur,
                    "debit_amount": to_amt,
                    "credit_amount": Decimal("0"),
                    "exchange_rate": to_rate,
                    "base_debit": base_amt,
                    "base_credit": Decimal("0"),
                    "memo": tr.description,
                },
                {
                    "ledger_account_id": from_la,
                    "currency": from_cur,
                    "debit_amount": Decimal("0"),
                    "credit_amount": from_amt,
                    "exchange_rate": from_rate,
                    "base_debit": Decimal("0"),
                    "base_credit": base_amt,
                    "memo": tr.description,
                },
            ]
            if fee_amt > 0:
                if derived is not None:
                    fee_base = quantize_money(Decimal(derived.base_amount))
                    fee_rate = (
                        Decimal("1") if fee_cur == base_cur else Decimal(derived.exchange_rate)
                    )
                elif fee_cur == base_cur:
                    fee_base = quantize_money(fee_amt)
                    fee_rate = Decimal("1")
                elif fee_cur == from_cur:
                    fee_base = quantize_money(fee_amt * base_amt / from_amt)
                    fee_rate = from_rate
                else:
                    fee_base = quantize_money(fee_amt * base_amt / to_amt)
                    fee_rate = to_rate
                fee_memo = f"Transfer fee for transfer {tr.id}"
                fee_la = sys_accounts[
                    (tr.household_id, SystemLedgerRole.TRANSFER_FEE_EXPENSE.value)
                ]
                lines.extend(
                    [
                        {
                            "ledger_account_id": fee_la,
                            "currency": fee_cur,
                            "debit_amount": fee_amt,
                            "credit_amount": Decimal("0"),
                            "exchange_rate": fee_rate,
                            "base_debit": fee_base,
                            "base_credit": Decimal("0"),
                            "memo": fee_memo,
                        },
                        {
                            "ledger_account_id": from_la,
                            "currency": fee_cur,
                            "debit_amount": Decimal("0"),
                            "credit_amount": fee_amt,
                            "exchange_rate": fee_rate,
                            "base_debit": Decimal("0"),
                            "base_credit": fee_base,
                            "memo": fee_memo,
                        },
                    ]
                )

        je_id = _insert_entry(
            connection,
            household_id=tr.household_id,
            entry_date=tr.transfer_date,
            source_type=source_type,
            source_id=tr.id,
            reverses_entry_id=None,
            base_currency=base_cur,
            description=tr.description,
            prefix="JE",
            lines=lines,
        )
        connection.execute(
            sa.text("UPDATE finance.transfers SET journal_entry_id = :je_id WHERE id = :id"),
            {"je_id": je_id, "id": tr.id},
        )
        tr_entry_map[tr.id] = je_id

    # 4. Stage 2: Reversal transactions and transfers
    rev_txs = connection.execute(
        sa.text(
            """
            SELECT id, household_id, reverses_transaction_id, transaction_date, description
            FROM finance.transactions
            WHERE reverses_transaction_id IS NOT NULL
              AND transfer_id IS NULL
              AND journal_entry_id IS NULL
            ORDER BY created_at ASC
            """
        )
    ).all()
    for rev in rev_txs:
        orig_je_id = tx_entry_map.get(rev.reverses_transaction_id)
        if orig_je_id is None:
            continue
        rev_je_id = _reverse_existing_entry(
            connection,
            household_id=rev.household_id,
            base_currency=household_base[rev.household_id],
            orig_entry_id=orig_je_id,
            occurred_at=rev.transaction_date,
            source_id=rev.id,
            description=rev.description,
        )
        connection.execute(
            sa.text("UPDATE finance.transactions SET journal_entry_id = :je_id WHERE id = :id"),
            {"je_id": rev_je_id, "id": rev.id},
        )

    rev_transfers = connection.execute(
        sa.text(
            """
            SELECT id, household_id, reverses_transfer_id, transfer_date, description
            FROM finance.transfers
            WHERE reverses_transfer_id IS NOT NULL
              AND journal_entry_id IS NULL
            ORDER BY created_at ASC
            """
        )
    ).all()
    for rev in rev_transfers:
        orig_je_id = tr_entry_map.get(rev.reverses_transfer_id)
        if orig_je_id is None:
            continue
        rev_je_id = _reverse_existing_entry(
            connection,
            household_id=rev.household_id,
            base_currency=household_base[rev.household_id],
            orig_entry_id=orig_je_id,
            occurred_at=rev.transfer_date,
            source_id=rev.id,
            description=rev.description,
        )
        connection.execute(
            sa.text("UPDATE finance.transfers SET journal_entry_id = :je_id WHERE id = :id"),
            {"je_id": rev_je_id, "id": rev.id},
        )

    # 5. End-of-backfill assertions: trial balance & legacy book balance parity
    unbalanced = connection.execute(
        sa.text(
            """
            SELECT j.household_id,
                   COALESCE(SUM(l.base_debit), 0) AS d,
                   COALESCE(SUM(l.base_credit), 0) AS c
            FROM ledger.journal_entries j
            JOIN ledger.journal_entry_lines l ON l.journal_entry_id = j.id
            GROUP BY j.household_id
            HAVING COALESCE(SUM(l.base_debit), 0) <> COALESCE(SUM(l.base_credit), 0)
            """
        )
    ).all()
    if unbalanced:
        raise RuntimeError(f"Backfill trial balance mismatch: {unbalanced}")

    legacy_book: dict[tuple[UUID, str], Decimal] = defaultdict(Decimal)
    for row in connection.execute(
        sa.text(
            """
            SELECT account_id, currency,
                   SUM(CASE WHEN transaction_type = 'expense' THEN -amount ELSE amount END) AS bal
            FROM finance.transactions
            WHERE status IN ('confirmed', 'reversed')
            GROUP BY account_id, currency
            """
        )
    ).all():
        legacy_book[(row.account_id, str(row.currency).strip())] += Decimal(row.bal or 0)
    for row in connection.execute(
        sa.text(
            """
            SELECT from_account_id, from_currency, to_account_id, to_currency,
                   from_amount, to_amount
            FROM finance.transfers
            WHERE status IN ('confirmed', 'reversed')
            """
        )
    ).all():
        legacy_book[(row.from_account_id, str(row.from_currency).strip())] -= Decimal(
            row.from_amount
        )
        legacy_book[(row.to_account_id, str(row.to_currency).strip())] += Decimal(row.to_amount)

    ledger_book: dict[tuple[UUID, str], Decimal] = defaultdict(Decimal)
    for row in connection.execute(
        sa.text(
            """
            SELECT a.id AS account_id, l.currency,
                   COALESCE(SUM(l.debit_amount - l.credit_amount), 0) AS bal
            FROM core.accounts a
            JOIN ledger.journal_entry_lines l ON l.ledger_account_id = a.ledger_account_id
            JOIN ledger.journal_entries j ON j.id = l.journal_entry_id
            WHERE j.status IN ('posted', 'reversed')
            GROUP BY a.id, l.currency
            """
        )
    ).all():
        ledger_book[(row.account_id, str(row.currency).strip())] += Decimal(row.bal or 0)

    all_keys = set(legacy_book) | set(ledger_book)
    for key in all_keys:
        if legacy_book.get(key, Decimal("0")) != ledger_book.get(key, Decimal("0")):
            raise RuntimeError(
                f"Backfill balance parity failed for {key}: "
                f"legacy={legacy_book.get(key, Decimal('0'))} "
                f"ledger={ledger_book.get(key, Decimal('0'))}"
            )


def _lookup_rate(
    connection: sa.Connection,
    *,
    household_id: UUID,
    from_currency: str,
    to_currency: str,
    as_of: date,
) -> Decimal:
    if from_currency == to_currency:
        return Decimal("1")
    direct = connection.execute(
        sa.text(
            """
            SELECT rate FROM finance.exchange_rates
            WHERE household_id = :hid
              AND base_currency = :src
              AND quote_currency = :dst
              AND rate_date <= :dt
            ORDER BY rate_date DESC, created_at DESC
            LIMIT 1
            """
        ),
        {"hid": household_id, "src": from_currency, "dst": to_currency, "dt": as_of},
    ).scalar_one_or_none()
    if direct is not None:
        return quantize_amount(Decimal(direct), EXCHANGE_RATE_PLACES)
    inverse = connection.execute(
        sa.text(
            """
            SELECT rate FROM finance.exchange_rates
            WHERE household_id = :hid
              AND base_currency = :dst
              AND quote_currency = :src
              AND rate_date <= :dt
            ORDER BY rate_date DESC, created_at DESC
            LIMIT 1
            """
        ),
        {"hid": household_id, "src": from_currency, "dst": to_currency, "dt": as_of},
    ).scalar_one_or_none()
    if inverse is not None and Decimal(inverse) > 0:
        return quantize_amount(Decimal(1) / Decimal(inverse), EXCHANGE_RATE_PLACES)
    return Decimal("1")


def backfill_loans(connection: sa.Connection) -> None:
    """Populate loan currency conversion columns and post opening balances for active loans."""
    households = {
        row.id: (str(row.base_currency).strip(), str(row.timezone).strip())
        for row in connection.execute(
            sa.text("SELECT id, base_currency, timezone FROM core.households")
        ).all()
    }
    equity_accounts = {
        row.household_id: row.id
        for row in connection.execute(
            sa.text(
                """
                SELECT household_id, id
                FROM ledger.ledger_accounts
                WHERE system_role = :role
                """
            ),
            {"role": SystemLedgerRole.OPENING_BALANCE_EQUITY.value},
        ).all()
    }
    loans = connection.execute(
        sa.text(
            """
            SELECT id, household_id, name, principal, remaining_principal,
                   currency, start_date, status, ledger_account_id
            FROM finance.loans
            ORDER BY created_at ASC
            """
        )
    ).all()

    for loan in loans:
        base_currency, tz_name = households[loan.household_id]
        loan_currency = str(loan.currency).strip()
        rate = _lookup_rate(
            connection,
            household_id=loan.household_id,
            from_currency=loan_currency,
            to_currency=base_currency,
            as_of=loan.start_date,
        )
        base_amount = quantize_money(Decimal(loan.principal) * rate)
        connection.execute(
            sa.text(
                """
                UPDATE finance.loans
                SET base_amount = :base_amount,
                    base_currency = :base_currency,
                    exchange_rate = :rate
                WHERE id = :id
                """
            ),
            {
                "id": loan.id,
                "base_amount": base_amount,
                "base_currency": base_currency,
                "rate": rate,
            },
        )
        rem = Decimal(loan.remaining_principal)
        if str(loan.status).strip() == "active" and rem > 0:
            existing_lines = int(
                connection.execute(
                    sa.text(
                        "SELECT COUNT(*) FROM ledger.journal_entry_lines "
                        "WHERE ledger_account_id = :la"
                    ),
                    {"la": loan.ledger_account_id},
                ).scalar_one()
            )
            if existing_lines == 0:
                equity_id = equity_accounts[loan.household_id]
                base_rem = quantize_money(rem * rate)
                entry_date = datetime.combine(
                    loan.start_date, time(12, 0), tzinfo=ZoneInfo(tz_name)
                )
                desc = f"Opening loan balance: {loan.name}"
                _insert_entry(
                    connection,
                    household_id=loan.household_id,
                    entry_date=entry_date,
                    source_type=JournalSourceType.OPENING_BALANCE.value,
                    source_id=loan.id,
                    reverses_entry_id=None,
                    base_currency=base_currency,
                    description=desc,
                    prefix="JE",
                    lines=[
                        {
                            "ledger_account_id": equity_id,
                            "currency": loan_currency,
                            "debit_amount": rem,
                            "credit_amount": Decimal("0"),
                            "exchange_rate": rate,
                            "base_debit": base_rem,
                            "base_credit": Decimal("0"),
                            "memo": desc,
                        },
                        {
                            "ledger_account_id": loan.ledger_account_id,
                            "currency": loan_currency,
                            "debit_amount": Decimal("0"),
                            "credit_amount": rem,
                            "exchange_rate": rate,
                            "base_debit": Decimal("0"),
                            "base_credit": base_rem,
                            "memo": desc,
                        },
                    ],
                )

    unbalanced = connection.execute(
        sa.text(
            """
            SELECT j.household_id,
                   COALESCE(SUM(l.base_debit), 0) AS d,
                   COALESCE(SUM(l.base_credit), 0) AS c
            FROM ledger.journal_entries j
            JOIN ledger.journal_entry_lines l ON l.journal_entry_id = j.id
            GROUP BY j.household_id
            HAVING COALESCE(SUM(l.base_debit), 0) <> COALESCE(SUM(l.base_credit), 0)
            """
        )
    ).all()
    if unbalanced:
        raise RuntimeError(f"Loan backfill trial balance mismatch: {unbalanced}")

    liability_rows = connection.execute(
        sa.text(
            """
            SELECT ln.id, ln.remaining_principal,
                   COALESCE(SUM(l.credit_amount - l.debit_amount), 0) AS ledger_rem
            FROM finance.loans ln
            LEFT JOIN ledger.journal_entry_lines l
                   ON l.ledger_account_id = ln.ledger_account_id
                  AND l.currency = ln.currency
            LEFT JOIN ledger.journal_entries j
                   ON j.id = l.journal_entry_id
                  AND j.status IN ('posted', 'reversed')
            WHERE ln.status = 'active'
            GROUP BY ln.id, ln.remaining_principal
            HAVING ln.remaining_principal <> COALESCE(SUM(l.credit_amount - l.debit_amount), 0)
            """
        )
    ).all()
    if liability_rows:
        raise RuntimeError(f"Loan backfill liability parity mismatch: {liability_rows}")
