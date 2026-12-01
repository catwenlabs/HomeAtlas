"""Phase 2b dual-write tests: transfers, repay, investments, and backfill."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import sqlalchemy as sa
from httpx import AsyncClient

from app.modules.accounts.models import Account
from app.modules.accounts.service import get_household_book_balances
from app.modules.ledger.backfill import backfill_ledger
from app.modules.ledger.models import JournalEntry, JournalEntryLine


async def _assert_full_parity(db_app: Any, household_id: UUID) -> dict[UUID, dict[str, Decimal]]:
    async with db_app.state.db_session_factory() as session:
        book = await get_household_book_balances(session, household_id)
        rows = (
            await session.execute(
                select_stmt := sa.select(
                    Account.id,
                    JournalEntryLine.currency,
                    sa.func.coalesce(
                        sa.func.sum(JournalEntryLine.debit_amount - JournalEntryLine.credit_amount),
                        0,
                    ),
                )
                .join(
                    JournalEntryLine,
                    JournalEntryLine.ledger_account_id == Account.ledger_account_id,
                )
                .join(JournalEntry, JournalEntry.id == JournalEntryLine.journal_entry_id)
                .where(
                    Account.household_id == household_id,
                    JournalEntry.status.in_(("posted", "reversed")),
                )
                .group_by(Account.id, JournalEntryLine.currency)
            )
        ).all()
        del select_stmt
        ledger_book: dict[UUID, dict[str, Decimal]] = {}
        for account_id, currency, bal in rows:
            if Decimal(bal) != 0:
                ledger_book.setdefault(account_id, {})[str(currency).strip()] = Decimal(bal)
        normalized_book = {
            aid: {cur: amt for cur, amt in cur_map.items() if amt != 0}
            for aid, cur_map in book.items()
        }
        normalized_book = {aid: cur_map for aid, cur_map in normalized_book.items() if cur_map}
        assert ledger_book == normalized_book
        return ledger_book


async def test_phase2b_transfers_third_currency_fee_and_repay(
    db_client: AsyncClient,
    db_app: Any,
    household: dict,
    household_headers: dict[str, str],
):
    hid = UUID(household["id"])
    usd_acc = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "港美户", "account_type": "bank", "currency": "USD"},
        )
    ).json()["data"]
    hkd_acc = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "港币户", "account_type": "bank", "currency": "HKD"},
        )
    ).json()["data"]
    cny_card = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "人民币信用卡", "account_type": "credit", "currency": "CNY"},
        )
    ).json()["data"]
    cny_bank = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "人民币储蓄", "account_type": "bank", "currency": "CNY"},
        )
    ).json()["data"]

    await db_client.put(
        f"/api/v1/accounts/{usd_acc['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "1000", "exchange_rate": "7.2"},
    )
    await db_client.put(
        f"/api/v1/accounts/{usd_acc['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "100", "currency": "EUR", "exchange_rate": "7.8"},
    )
    await db_client.put(
        f"/api/v1/accounts/{cny_card['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "-2000"},
    )
    await db_client.put(
        f"/api/v1/accounts/{cny_bank['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "5000"},
    )

    # Third-currency fee transfer: USD -> HKD with EUR fee (must generate 4 lines)
    tr = await db_client.post(
        "/api/v1/transfers",
        headers=household_headers,
        json={
            "from_account_id": usd_acc["id"],
            "to_account_id": hkd_acc["id"],
            "from_amount": "100",
            "from_currency": "USD",
            "to_amount": "775",
            "to_currency": "HKD",
            "base_exchange_rate": "7.2",
            "fee": "10",
            "fee_currency": "EUR",
            "fee_exchange_rate": "7.8",
            "status": "confirmed",
        },
    )
    assert tr.status_code == 201, tr.text
    je_id = tr.json()["data"]["journal_entry_id"]
    assert je_id is not None

    detail = await db_client.get(f"/api/v1/ledger/entries/{je_id}", headers=household_headers)
    assert detail.status_code == 200
    assert len(detail.json()["data"]["lines"]) == 4

    # Reversal of transfer
    rev = await db_client.post(
        f"/api/v1/transfers/{tr.json()['data']['id']}/reverse",
        headers=household_headers,
        json={},
    )
    assert rev.status_code == 201
    assert rev.json()["data"]["journal_entry_id"] is not None

    # Credit card repay
    repay = await db_client.post(
        f"/api/v1/accounts/{cny_card['id']}/repay",
        headers=household_headers,
        json={"from_account_id": cny_bank["id"], "amount": "1500"},
    )
    assert repay.status_code == 201
    assert repay.json()["data"]["journal_entry_id"] is not None

    balances = await _assert_full_parity(db_app, hid)
    assert balances[UUID(usd_acc["id"])]["USD"] == Decimal("1000")
    assert balances[UUID(usd_acc["id"])]["EUR"] == Decimal("100")
    assert balances[UUID(cny_card["id"])]["CNY"] == Decimal("-500")
    assert balances[UUID(cny_bank["id"])]["CNY"] == Decimal("3500")

    tb = await db_client.get("/api/v1/ledger/trial-balance", headers=household_headers)
    assert tb.status_code == 200
    assert tb.json()["data"]["is_balanced"] is True


async def test_phase2b_investments_fund_redeem_and_reversal(
    db_client: AsyncClient,
    db_app: Any,
    household: dict,
    household_headers: dict[str, str],
):
    hid = UUID(household["id"])
    cash = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "银行", "account_type": "bank", "currency": "CNY"},
        )
    ).json()["data"]
    brokerage = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "券商", "account_type": "investment", "currency": "CNY"},
        )
    ).json()["data"]
    await db_client.put(
        f"/api/v1/accounts/{cash['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "10000"},
    )

    # Profit redemption
    inv_gain = (
        await db_client.post(
            "/api/v1/investments",
            headers=household_headers,
            json={
                "name": "理财A",
                "investment_type": "fixed",
                "account_id": brokerage["id"],
                "currency": "CNY",
                "start_date": "2026-06-01",
                "fund_transfer": {"from_account_id": cash["id"], "from_amount": "5000"},
            },
        )
    ).json()["data"]

    redeem_gain = await db_client.post(
        f"/api/v1/investments/{inv_gain['id']}/redeem",
        headers=household_headers,
        json={"to_account_id": cash["id"], "to_amount": "5300"},
    )
    assert redeem_gain.status_code == 200, redeem_gain.text
    redeem_tid = redeem_gain.json()["data"]["redeem_transfer_id"]

    # Reverse the redeem transfer
    rev_redeem = await db_client.post(
        f"/api/v1/transfers/{redeem_tid}/reverse",
        headers=household_headers,
        json={},
    )
    assert rev_redeem.status_code == 201

    # Loss redemption on zero-cost? No, on remaining 5000 principal -> 4800
    redeem_loss = await db_client.post(
        f"/api/v1/investments/{inv_gain['id']}/redeem",
        headers=household_headers,
        json={"to_account_id": cash["id"], "to_amount": "4800"},
    )
    assert redeem_loss.status_code == 200

    # Zero-principal profit redemption
    inv_zero = (
        await db_client.post(
            "/api/v1/investments",
            headers=household_headers,
            json={
                "name": "零成本空投",
                "investment_type": "other",
                "account_id": brokerage["id"],
                "currency": "CNY",
                "start_date": "2026-06-01",
            },
        )
    ).json()["data"]
    redeem_zero = await db_client.post(
        f"/api/v1/investments/{inv_zero['id']}/redeem",
        headers=household_headers,
        json={"to_account_id": cash["id"], "to_amount": "100"},
    )
    assert redeem_zero.status_code == 200

    balances = await _assert_full_parity(db_app, hid)
    assert balances[UUID(cash["id"])]["CNY"] == Decimal("9900")
    assert balances.get(UUID(brokerage["id"]), {}).get("CNY", Decimal("0")) == Decimal("0")

    tb = await db_client.get("/api/v1/ledger/trial-balance", headers=household_headers)
    assert tb.status_code == 200
    assert tb.json()["data"]["is_balanced"] is True


async def test_phase2b_backfill_migrates_legacy_data_cleanly(
    db_client: AsyncClient, db_app: Any, clean_db: None
):
    """Simulate legacy rows with NULL ledger links and verify backfill_ledger parity."""
    hh_id = uuid4()
    acc_bank = uuid4()
    acc_inv = uuid4()
    cat_salary = uuid4()
    cat_dining = uuid4()
    cat_dining_child = uuid4()
    cat_fee = uuid4()
    cat_gain = uuid4()
    loan_id = uuid4()
    tx_open = uuid4()
    tx_open_zero = uuid4()
    tx_inc = uuid4()
    tx_exp = uuid4()
    tx_exp_rev = uuid4()
    tx_draft = uuid4()
    tr_id = uuid4()
    tr_rev_id = uuid4()
    tr_redeem_id = uuid4()
    inv_id = uuid4()

    now = datetime(2026, 6, 1, 12, 0, tzinfo=UTC)
    later = datetime(2026, 6, 2, 12, 0, tzinfo=UTC)

    async with db_app.state.db_session_factory() as session:
        conn = await session.connection()

        def _seed_legacy(sync_conn: sa.Connection) -> None:
            sync_conn.execute(
                sa.text(
                    "INSERT INTO core.households (id, name, base_currency, timezone) "
                    "VALUES (:id, '老家庭', 'CNY', 'Asia/Shanghai')"
                ),
                {"id": hh_id},
            )
            # Temporarily drop NOT NULL so we can simulate pre-0011 rows
            sync_conn.execute(
                sa.text("ALTER TABLE core.accounts ALTER COLUMN ledger_account_id DROP NOT NULL")
            )
            sync_conn.execute(
                sa.text(
                    "ALTER TABLE finance.categories ALTER COLUMN ledger_account_id DROP NOT NULL"
                )
            )
            sync_conn.execute(
                sa.text("ALTER TABLE finance.loans ALTER COLUMN ledger_account_id DROP NOT NULL")
            )
            sync_conn.execute(
                sa.text(
                    "INSERT INTO core.accounts (id, household_id, name, account_type, currency) "
                    "VALUES (:a1, :h, '老银行', 'bank', 'CNY'), "
                    "(:a2, :h, '老投资', 'investment', 'CNY')"
                ),
                {"a1": acc_bank, "a2": acc_inv, "h": hh_id},
            )
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.categories "
                    "(id, household_id, name, category_type, parent_id) VALUES "
                    "(:c1, :h, '工资', 'income', NULL), "
                    "(:c2, :h, '餐饮', 'expense', NULL), "
                    "(:c3, :h, '外卖', 'expense', :c2), "
                    "(:c4, :h, '金融手续费', 'expense', NULL), "
                    "(:c5, :h, '投资收益', 'income', NULL)"
                ),
                {
                    "c1": cat_salary,
                    "c2": cat_dining,
                    "c3": cat_dining_child,
                    "c4": cat_fee,
                    "c5": cat_gain,
                    "h": hh_id,
                },
            )
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.loans "
                    "(id, household_id, name, principal, currency, base_amount, base_currency, "
                    "exchange_rate, annual_rate, start_date, repayment_type, remaining_principal) "
                    "VALUES (:lid, :h, '老房贷', 100000, 'CNY', 100000, 'CNY', 1, 0.04, "
                    "'2025-01-01', 'monthly_interest', 90000)"
                ),
                {"lid": loan_id, "h": hh_id},
            )
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.transactions "
                    "(id, household_id, account_id, category_id, transaction_type, amount, "
                    "currency, base_amount, base_currency, exchange_rate, exchange_rate_date, "
                    "transaction_date, source, status) VALUES "
                    "(:t1, :h, :a1, NULL, 'opening_balance', 10000, 'CNY', 10000, 'CNY', 1, "
                    "'2026-06-01', :now, 'manual', 'confirmed'), "
                    "(:t2, :h, :a2, NULL, 'opening_balance', 0, 'CNY', 0, 'CNY', 1, "
                    "'2026-06-01', :now, 'manual', 'confirmed'), "
                    "(:t3, :h, :a1, :c1, 'income', 2000, 'CNY', 2000, 'CNY', 1, "
                    "'2026-06-01', :now, 'manual', 'confirmed'), "
                    "(:t4, :h, :a1, :c3, 'expense', 300, 'CNY', 300, 'CNY', 1, "
                    "'2026-06-01', :now, 'manual', 'reversed'), "
                    "(:t6, :h, :a1, :c3, 'expense', 999, 'CNY', 999, 'CNY', 1, "
                    "'2026-06-01', :now, 'manual', 'draft')"
                ),
                {
                    "t1": tx_open,
                    "t2": tx_open_zero,
                    "t3": tx_inc,
                    "t4": tx_exp,
                    "t6": tx_draft,
                    "h": hh_id,
                    "a1": acc_bank,
                    "a2": acc_inv,
                    "c1": cat_salary,
                    "c3": cat_dining_child,
                    "now": now,
                },
            )
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.transactions "
                    "(id, household_id, account_id, category_id, transaction_type, amount, "
                    "currency, base_amount, base_currency, exchange_rate, exchange_rate_date, "
                    "transaction_date, source, status, reverses_transaction_id) VALUES "
                    "(:t5, :h, :a1, :c3, 'income', 300, 'CNY', 300, 'CNY', 1, "
                    "'2026-06-02', :later, 'system', 'confirmed', :t4)"
                ),
                {
                    "t5": tx_exp_rev,
                    "t4": tx_exp,
                    "h": hh_id,
                    "a1": acc_bank,
                    "c3": cat_dining_child,
                    "later": later,
                },
            )
            # Transfer with fee + reversal
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.transfers "
                    "(id, household_id, from_account_id, to_account_id, from_amount, "
                    "from_currency, to_amount, to_currency, exchange_rate, base_amount, "
                    "base_currency, fee, fee_currency, transfer_date, status) VALUES "
                    "(:tr1, :h, :a1, :a2, 1000, 'CNY', 1000, 'CNY', 1, 1000, 'CNY', "
                    "10, 'CNY', :now, 'reversed')"
                ),
                {"tr1": tr_id, "h": hh_id, "a1": acc_bank, "a2": acc_inv, "now": now},
            )
            fee_tx_id = uuid4()
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.transactions "
                    "(id, household_id, account_id, category_id, transaction_type, amount, "
                    "currency, base_amount, base_currency, exchange_rate, exchange_rate_date, "
                    "transaction_date, source, status, transfer_id) VALUES "
                    "(:ft, :h, :a1, :c4, 'expense', 10, 'CNY', 10, 'CNY', 1, "
                    "'2026-06-01', :now, 'system', 'reversed', :tr1)"
                ),
                {
                    "ft": fee_tx_id,
                    "h": hh_id,
                    "a1": acc_bank,
                    "c4": cat_fee,
                    "now": now,
                    "tr1": tr_id,
                },
            )
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.transfers "
                    "(id, household_id, from_account_id, to_account_id, from_amount, "
                    "from_currency, to_amount, to_currency, exchange_rate, base_amount, "
                    "base_currency, fee, fee_currency, transfer_date, status, "
                    "reverses_transfer_id) VALUES "
                    "(:tr2, :h, :a2, :a1, 1000, 'CNY', 1000, 'CNY', 1, 1000, 'CNY', "
                    "0, 'CNY', :later, 'confirmed', :tr1)"
                ),
                {
                    "tr2": tr_rev_id,
                    "tr1": tr_id,
                    "h": hh_id,
                    "a1": acc_bank,
                    "a2": acc_inv,
                    "later": later,
                },
            )
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.transactions "
                    "(id, household_id, account_id, category_id, transaction_type, amount, "
                    "currency, base_amount, base_currency, exchange_rate, exchange_rate_date, "
                    "transaction_date, source, status, reverses_transaction_id, transfer_id) "
                    "VALUES (:ftr, :h, :a1, :c4, 'income', 10, 'CNY', 10, 'CNY', 1, "
                    "'2026-06-02', :later, 'system', 'confirmed', :ft, :tr2)"
                ),
                {
                    "ftr": uuid4(),
                    "ft": fee_tx_id,
                    "tr2": tr_rev_id,
                    "h": hh_id,
                    "a1": acc_bank,
                    "c4": cat_fee,
                    "later": later,
                },
            )
            # Investment redeem with profit
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.investments "
                    "(id, household_id, name, investment_type, account_id, principal, "
                    "current_value, currency, start_date, status, realized_pnl) VALUES "
                    "(:inv, :h, '老理财', 'fixed', :a2, 500, 0, 'CNY', '2026-06-01', "
                    "'redeemed', 50)"
                ),
                {"inv": inv_id, "h": hh_id, "a2": acc_inv},
            )
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.transfers "
                    "(id, household_id, from_account_id, to_account_id, from_amount, "
                    "from_currency, to_amount, to_currency, exchange_rate, base_amount, "
                    "base_currency, fee, fee_currency, transfer_date, status) VALUES "
                    "(:trr, :h, :a2, :a1, 550, 'CNY', 550, 'CNY', 1, 550, 'CNY', "
                    "0, 'CNY', :later, 'confirmed')"
                ),
                {"trr": tr_redeem_id, "h": hh_id, "a1": acc_bank, "a2": acc_inv, "later": later},
            )
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.investment_transfers "
                    "(investment_id, transfer_id, direction) VALUES (:inv, :trr, 'redeem')"
                ),
                {"inv": inv_id, "trr": tr_redeem_id},
            )
            sync_conn.execute(
                sa.text(
                    "INSERT INTO finance.transactions "
                    "(id, household_id, account_id, category_id, transaction_type, amount, "
                    "currency, base_amount, base_currency, exchange_rate, exchange_rate_date, "
                    "transaction_date, source, status, transfer_id) VALUES "
                    "(:pt, :h, :a2, :c5, 'income', 50, 'CNY', 50, 'CNY', 1, "
                    "'2026-06-02', :later, 'system', 'confirmed', :trr)"
                ),
                {
                    "pt": uuid4(),
                    "h": hh_id,
                    "a2": acc_inv,
                    "c5": cat_gain,
                    "later": later,
                    "trr": tr_redeem_id,
                },
            )

            backfill_ledger(sync_conn)

            sync_conn.execute(
                sa.text("ALTER TABLE core.accounts ALTER COLUMN ledger_account_id SET NOT NULL")
            )
            sync_conn.execute(
                sa.text(
                    "ALTER TABLE finance.categories ALTER COLUMN ledger_account_id SET NOT NULL"
                )
            )
            sync_conn.execute(
                sa.text("ALTER TABLE finance.loans ALTER COLUMN ledger_account_id SET NOT NULL")
            )

        await conn.run_sync(_seed_legacy)
        await session.commit()

    # Draft transaction must have no journal entry; opening_balance=0 must have none
    async with db_app.state.db_session_factory() as session:
        draft_je = await session.scalar(
            sa.text("SELECT journal_entry_id FROM finance.transactions WHERE id = :id"),
            {"id": tx_draft},
        )
        zero_je = await session.scalar(
            sa.text("SELECT journal_entry_id FROM finance.transactions WHERE id = :id"),
            {"id": tx_open_zero},
        )
        assert draft_je is None
        assert zero_je is None
    await _assert_full_parity(db_app, hh_id)
