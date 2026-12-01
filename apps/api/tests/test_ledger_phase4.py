"""Phase 4 integration tests: double-entry loans, repayments, FX, settle, and backfill."""

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import sqlalchemy as sa
from httpx import AsyncClient
from sqlalchemy import select

from app.modules.ledger.backfill import backfill_loans
from app.modules.ledger.models import JournalEntry, LedgerAccount


async def test_loan_disbursement_repayment_reversal_and_statistics(
    db_client: AsyncClient,
    household_headers: dict[str, str],
) -> None:
    bank = await db_client.post(
        "/api/v1/accounts",
        headers=household_headers,
        json={"name": "贷款收付款卡", "account_type": "bank", "currency": "CNY"},
    )
    assert bank.status_code == 201
    bank_id = bank.json()["data"]["id"]
    opening = await db_client.put(
        f"/api/v1/accounts/{bank_id}/opening-balance",
        headers=household_headers,
        json={"amount": "10000"},
    )
    assert opening.status_code == 200

    # Disbursement adds principal to bank cash without creating income.
    bad_disburse = await db_client.post(
        "/api/v1/loans",
        headers=household_headers,
        json={
            "name": "错误放款",
            "principal": "50000",
            "remaining_principal": "40000",
            "currency": "CNY",
            "annual_rate": "0.0365",
            "start_date": "2026-06-01",
            "repayment_type": "monthly_interest",
            "disburse_to_account_id": bank_id,
        },
    )
    assert bad_disburse.status_code == 422

    loan_res = await db_client.post(
        "/api/v1/loans",
        headers=household_headers,
        json={
            "name": "装修消费贷",
            "principal": "50000",
            "currency": "CNY",
            "annual_rate": "0.0365",
            "start_date": "2026-06-01",
            "repayment_type": "monthly_interest",
            "disburse_to_account_id": bank_id,
        },
    )
    assert loan_res.status_code == 201, loan_res.text
    loan = loan_res.json()["data"]
    assert loan["remaining_principal"] == "50000.00000000"

    bal_after_disburse = await db_client.get(
        f"/api/v1/accounts/{bank_id}/balances", headers=household_headers
    )
    assert Decimal(bal_after_disburse.json()["data"]["balances"][0]["book_balance"]) == Decimal(
        "60000"
    )

    ie_before = await db_client.get(
        "/api/v1/statistics/income-expense?start_date=2026-06-01&end_date=2026-06-30",
        headers=household_headers,
    )
    assert Decimal(ie_before.json()["data"]["income"]) == Decimal("0")
    assert Decimal(ie_before.json()["data"]["expense"]) == Decimal("0")

    # Exceeding remaining principal fails with 422.
    over_repay = await db_client.post(
        f"/api/v1/loans/{loan['id']}/repayments",
        headers=household_headers,
        json={
            "from_account_id": bank_id,
            "principal_amount": "50001",
            "interest_amount": "100",
            "payment_date": "2026-06-15",
        },
    )
    assert over_repay.status_code == 422
    assert over_repay.json()["error_code"] == "LOAN_REPAYMENT_EXCEEDS_REMAINING"

    # Insufficient funds fails with 409.
    poor_cash = await db_client.post(
        "/api/v1/accounts",
        headers=household_headers,
        json={"name": "零钱", "account_type": "cash", "currency": "CNY"},
    )
    no_funds = await db_client.post(
        f"/api/v1/loans/{loan['id']}/repayments",
        headers=household_headers,
        json={
            "from_account_id": poor_cash.json()["data"]["id"],
            "principal_amount": "1000",
            "interest_amount": "100",
            "payment_date": "2026-06-15",
        },
    )
    assert no_funds.status_code == 409
    assert no_funds.json()["error_code"] == "INSUFFICIENT_BALANCE"

    # Record split repayment: 10000 principal + 500 interest.
    repay_res = await db_client.post(
        f"/api/v1/loans/{loan['id']}/repayments",
        headers=household_headers,
        json={
            "from_account_id": bank_id,
            "principal_amount": "10000",
            "interest_amount": "500",
            "payment_date": "2026-06-15",
            "description": "六月还本付息",
        },
    )
    assert repay_res.status_code == 201, repay_res.text
    repay = repay_res.json()["data"]
    assert Decimal(repay["total_amount"]) == Decimal("10500")
    assert repay["status"] == "posted"

    # Remaining principal drops to 40000; bank balance drops by 10500 to 49500.
    loan_after = (
        await db_client.get(f"/api/v1/loans/{loan['id']}", headers=household_headers)
    ).json()["data"]
    assert Decimal(loan_after["remaining_principal"]) == Decimal("40000")
    bal_after_repay = await db_client.get(
        f"/api/v1/accounts/{bank_id}/balances", headers=household_headers
    )
    assert Decimal(bal_after_repay.json()["data"]["balances"][0]["book_balance"]) == Decimal(
        "49500"
    )

    # Expense statistics include only the 500 interest, never the 10000 principal.
    ie_after = await db_client.get(
        "/api/v1/statistics/income-expense?start_date=2026-06-01&end_date=2026-06-30",
        headers=household_headers,
    )
    assert Decimal(ie_after.json()["data"]["expense"]) == Decimal("500")
    assert Decimal(ie_after.json()["data"]["income"]) == Decimal("0")

    repay_list = await db_client.get(
        f"/api/v1/loans/{loan['id']}/repayments", headers=household_headers
    )
    assert repay_list.status_code == 200
    assert repay_list.json()["data"]["total"] == 1

    # Reverse repayment -> restores 50000 principal & 60000 bank balance & 0 expense.
    rev_res = await db_client.post(
        f"/api/v1/loans/{loan['id']}/repayments/{repay['id']}/reverse",
        headers=household_headers,
        json={"occurred_at": "2026-06-16T10:00:00Z", "reason": "录错了"},
    )
    assert rev_res.status_code == 201, rev_res.text
    assert rev_res.json()["data"]["status"] == "reversed"

    dup_rev = await db_client.post(
        f"/api/v1/loans/{loan['id']}/repayments/{repay['id']}/reverse",
        headers=household_headers,
    )
    assert dup_rev.status_code == 409
    assert dup_rev.json()["error_code"] == "JOURNAL_ENTRY_ALREADY_REVERSED"

    loan_restored = (
        await db_client.get(f"/api/v1/loans/{loan['id']}", headers=household_headers)
    ).json()["data"]
    assert Decimal(loan_restored["remaining_principal"]) == Decimal("50000")

    bal_restored = await db_client.get(
        f"/api/v1/accounts/{bank_id}/balances", headers=household_headers
    )
    assert Decimal(bal_restored.json()["data"]["balances"][0]["book_balance"]) == Decimal("60000")

    ie_restored = await db_client.get(
        "/api/v1/statistics/income-expense?start_date=2026-06-01&end_date=2026-06-30",
        headers=household_headers,
    )
    assert Decimal(ie_restored.json()["data"]["expense"]) == Decimal("0")

    tb = await db_client.get("/api/v1/ledger/trial-balance", headers=household_headers)
    assert tb.status_code == 200
    assert tb.json()["data"]["is_balanced"] is True


async def test_fx_loan_repayment_gain_loss_and_settle_writeoff(
    db_client: AsyncClient,
    db_app: Any,
    household: dict[str, Any],
    household_headers: dict[str, str],
) -> None:
    usd_bank = await db_client.post(
        "/api/v1/accounts",
        headers=household_headers,
        json={"name": "美元账户", "account_type": "bank", "currency": "USD"},
    )
    assert usd_bank.status_code == 201
    usd_bank_id = usd_bank.json()["data"]["id"]

    await db_client.post(
        "/api/v1/exchange-rates",
        headers=household_headers,
        json={
            "base_currency": "USD",
            "quote_currency": "CNY",
            "rate": "7.0",
            "rate_date": "2026-05-01",
        },
    )
    await db_client.put(
        f"/api/v1/accounts/{usd_bank_id}/opening-balance",
        headers=household_headers,
        json={"amount": "1000", "exchange_rate": "7.0"},
    )

    # Borrow 1000 USD at 1 USD = 7.0 CNY -> 7000 CNY liability.
    usd_loan = (
        await db_client.post(
            "/api/v1/loans",
            headers=household_headers,
            json={
                "name": "美元借款",
                "principal": "1000",
                "currency": "USD",
                "annual_rate": "0.06",
                "start_date": "2026-05-01",
                "repayment_type": "one_time",
                "disburse_to_account_id": usd_bank_id,
            },
        )
    ).json()["data"]

    # Repay 400 principal + 10 interest at 1 USD = 7.2 CNY -> fx_loss = 400 * (7.2 - 7.0) = 80 CNY.
    repay1 = await db_client.post(
        f"/api/v1/loans/{usd_loan['id']}/repayments",
        headers=household_headers,
        json={
            "from_account_id": usd_bank_id,
            "principal_amount": "400",
            "interest_amount": "10",
            "payment_date": "2026-05-15",
            "exchange_rate": "7.2",
        },
    )
    assert repay1.status_code == 201, repay1.text

    # Repay remaining 600 principal at 1 USD = 6.9 CNY -> fx_gain = 600 * (7.0 - 6.9) = 60 CNY.
    repay2 = await db_client.post(
        f"/api/v1/loans/{usd_loan['id']}/repayments",
        headers=household_headers,
        json={
            "from_account_id": usd_bank_id,
            "principal_amount": "600",
            "interest_amount": "0",
            "payment_date": "2026-05-20",
            "exchange_rate": "6.9",
        },
    )
    assert repay2.status_code == 201, repay2.text

    # Both orig and base liability balances should now be 0, and FX accounts carry net 20 loss.
    tb = (await db_client.get("/api/v1/ledger/trial-balance", headers=household_headers)).json()[
        "data"
    ]
    assert tb["is_balanced"] is True
    by_code = {row["code"]: Decimal(row["normal_side_balance"]) for row in tb["items"]}
    assert by_code["5104"] == Decimal("80")
    assert by_code["4102"] == Decimal("60")
    assert by_code["5102"] == Decimal("72")
    loan_row = next(
        r for r in tb["items"] if r["ledger_account_id"] == usd_loan["ledger_account_id"]
    )
    assert Decimal(loan_row["normal_side_balance"]) == Decimal("0")

    # Settling a zero-remaining loan does not create any loan_settle entry.
    settled_zero = await db_client.post(
        f"/api/v1/loans/{usd_loan['id']}/settle",
        headers=household_headers,
        json={"settled_date": "2026-05-21"},
    )
    assert settled_zero.status_code == 200
    async with db_app.state.db_session_factory() as session:
        settle_entries = (
            await session.scalars(
                select(JournalEntry).where(
                    JournalEntry.household_id == UUID(household["id"]),
                    JournalEntry.source_type == "loan_settle",
                    JournalEntry.source_id == UUID(usd_loan["id"]),
                )
            )
        ).all()
        assert len(settle_entries) == 0

    # Creating a second loan with 5000 remaining and settling it posts loan_writeoff_equity.
    cny_loan = (
        await db_client.post(
            "/api/v1/loans",
            headers=household_headers,
            json={
                "name": "免息豁免贷",
                "principal": "5000",
                "currency": "CNY",
                "annual_rate": "0",
                "start_date": "2026-05-21",
                "repayment_type": "one_time",
            },
        )
    ).json()["data"]
    settled_wo = await db_client.post(
        f"/api/v1/loans/{cny_loan['id']}/settle",
        headers=household_headers,
        json={"settled_date": "2026-05-22"},
    )
    assert settled_wo.status_code == 200

    bs = (await db_client.get("/api/v1/reports/balance-sheet", headers=household_headers)).json()[
        "data"
    ]
    assert bs["is_balanced"] is True
    eq_by_name = {item["name"]: Decimal(item["balance"]) for item in bs["equity"]}
    assert eq_by_name["贷款核销权益"] == Decimal("5000")


async def test_backfill_loans_populates_active_stock_liabilities(
    db_app: Any,
    household: dict[str, Any],
) -> None:
    hh_id = UUID(household["id"])
    loan_id = uuid4()
    la_id = uuid4()
    async with db_app.state.db_session_factory() as session:
        async with session.begin():
            conn = await session.connection()
            await conn.run_sync(
                lambda sync_conn: sync_conn.execute(
                    sa.text(
                        """
                        INSERT INTO ledger.ledger_accounts (
                            id, household_id, code, name, account_class, normal_balance,
                            parent_id, system_role, is_system, is_active
                        )
                        VALUES (
                            :id, :hid, '2101-TESTBF', '历史房贷', 'liability', 'credit',
                            NULL, NULL, false, true
                        )
                        """
                    ),
                    {"id": la_id, "hid": hh_id},
                )
            )
            await conn.run_sync(
                lambda sync_conn: sync_conn.execute(
                    sa.text(
                        """
                        INSERT INTO finance.loans (
                            id, household_id, name, principal, currency, base_amount,
                            base_currency, exchange_rate, annual_rate, start_date,
                            repayment_type, remaining_principal, status, ledger_account_id
                        )
                        VALUES (
                            :id, :hid, '历史房贷', 200000, 'CNY', 200000,
                            'CNY', 1, 0.04, :start_date,
                            'monthly_interest', 120000, 'active', :la_id
                        )
                        """
                    ),
                    {"id": loan_id, "hid": hh_id, "start_date": date(2025, 1, 1), "la_id": la_id},
                )
            )
            await conn.run_sync(backfill_loans)

            la = await session.get(LedgerAccount, la_id)
            assert la is not None
            entry = await session.scalar(
                select(JournalEntry).where(
                    JournalEntry.household_id == hh_id,
                    JournalEntry.source_type == "opening_balance",
                    JournalEntry.source_id == loan_id,
                )
            )
            assert entry is not None
            assert isinstance(entry.entry_date, datetime)
