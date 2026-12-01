"""Phase 2a dual-write tests: transactions, opening_balance, and imports."""

from decimal import Decimal
from typing import Any
from uuid import UUID

from httpx import AsyncClient
from sqlalchemy import func, select

from app.modules.accounts.models import Account
from app.modules.accounts.service import get_household_book_balances
from app.modules.ledger.models import JournalEntry, JournalEntryLine


async def _assert_ledger_balances_match_book(
    db_app: Any, household_id: UUID
) -> dict[UUID, dict[str, Decimal]]:
    async with db_app.state.db_session_factory() as session:
        book = await get_household_book_balances(session, household_id)
        rows = (
            await session.execute(
                select(
                    Account.id,
                    JournalEntryLine.currency,
                    func.coalesce(
                        func.sum(JournalEntryLine.debit_amount - JournalEntryLine.credit_amount), 0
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


async def test_phase2a_transactions_and_opening_balance_dual_write(
    db_client: AsyncClient,
    db_app: Any,
    household: dict,
    household_headers: dict[str, str],
):
    hid = UUID(household["id"])
    categories = (
        await db_client.get("/api/v1/categories?page_size=100", headers=household_headers)
    ).json()["data"]["items"]
    dining = next(c for c in categories if c["name"] == "餐饮")
    shopping = next(c for c in categories if c["name"] == "购物")
    salary = next(c for c in categories if c["name"] == "工资")

    bank = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "招行", "account_type": "bank", "currency": "CNY"},
        )
    ).json()["data"]
    card = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "信用卡", "account_type": "credit", "currency": "CNY"},
        )
    ).json()["data"]

    # 1. Opening balance positive, update, zero, negative
    op1 = await db_client.put(
        f"/api/v1/accounts/{bank['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "1000"},
    )
    assert op1.status_code == 200
    assert op1.json()["data"]["journal_entry_id"] is not None

    op2 = await db_client.put(
        f"/api/v1/accounts/{bank['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "0"},
    )
    assert op2.status_code == 200
    assert op2.json()["data"]["journal_entry_id"] is None

    op3 = await db_client.put(
        f"/api/v1/accounts/{bank['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "2000"},
    )
    assert op3.status_code == 200
    assert op3.json()["data"]["journal_entry_id"] is not None

    op_card = await db_client.put(
        f"/api/v1/accounts/{card['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "-500"},
    )
    assert op_card.status_code == 200
    assert op_card.json()["data"]["journal_entry_id"] is not None

    # 2. Draft transaction has no journal_entry_id; confirm creates one
    draft = await db_client.post(
        "/api/v1/transactions",
        headers=household_headers,
        json={
            "account_id": bank["id"],
            "category_id": salary["id"],
            "transaction_type": "income",
            "amount": "5000",
            "transaction_date": "2026-06-01T10:00:00+08:00",
            "status": "draft",
        },
    )
    assert draft.status_code == 201
    assert draft.json()["data"]["journal_entry_id"] is None

    confirmed = await db_client.put(
        f"/api/v1/transactions/{draft.json()['data']['id']}",
        headers=household_headers,
        json={"status": "confirmed"},
    )
    assert confirmed.status_code == 200
    assert confirmed.json()["data"]["journal_entry_id"] is not None

    # 3. Confirmed expense + metadata reclassification (category_id change)
    exp = await db_client.post(
        "/api/v1/transactions",
        headers=household_headers,
        json={
            "account_id": card["id"],
            "category_id": dining["id"],
            "transaction_type": "expense",
            "amount": "300",
            "transaction_date": "2026-06-02T12:00:00+08:00",
            "description": "聚餐",
            "status": "confirmed",
        },
    )
    assert exp.status_code == 201
    old_je_id = exp.json()["data"]["journal_entry_id"]
    assert old_je_id is not None

    reclass = await db_client.put(
        f"/api/v1/transactions/{exp.json()['data']['id']}",
        headers=household_headers,
        json={"category_id": shopping["id"], "description": "买日用品"},
    )
    assert reclass.status_code == 200
    new_je_id = reclass.json()["data"]["journal_entry_id"]
    assert new_je_id is not None and new_je_id != old_je_id

    # Point-in-time trial balance on 2026-06-02 must NOT double count the reclassified expense
    tb = await db_client.get(
        "/api/v1/ledger/trial-balance?as_of=2026-06-02", headers=household_headers
    )
    assert tb.status_code == 200
    assert tb.json()["data"]["is_balanced"] is True
    tb_by_name = {
        item["name"]: Decimal(item["normal_side_balance"]) for item in tb.json()["data"]["items"]
    }
    assert tb_by_name["餐饮"] == Decimal("0")
    assert tb_by_name["购物"] == Decimal("300")

    # 4. Reversal
    rev = await db_client.post(
        f"/api/v1/transactions/{exp.json()['data']['id']}/reverse",
        headers=household_headers,
        json={"transaction_date": "2026-06-05T12:00:00+08:00"},
    )
    assert rev.status_code == 201
    assert rev.json()["data"]["journal_entry_id"] is not None

    # Verify full balance parity and trial balance
    balances = await _assert_ledger_balances_match_book(db_app, hid)
    assert balances[UUID(bank["id"])]["CNY"] == Decimal("7000")
    assert balances[UUID(card["id"])]["CNY"] == Decimal("-500")

    tb_now = await db_client.get("/api/v1/ledger/trial-balance", headers=household_headers)
    assert tb_now.status_code == 200
    assert tb_now.json()["data"]["is_balanced"] is True


async def test_phase2a_import_confirmed_posts_ledger_entries(
    db_client: AsyncClient,
    db_app: Any,
    household: dict,
    household_headers: dict[str, str],
):
    hid = UUID(household["id"])
    bank = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "导入银行", "account_type": "bank", "currency": "CNY"},
        )
    ).json()["data"]
    await db_client.put(
        f"/api/v1/accounts/{bank['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "1000"},
    )

    csv_content = (
        "date,amount,direction,category,description\n"
        "2026-06-01,200,income,工资,发薪\n"
        "2026-06-02,50,expense,餐饮,午饭\n"
    )
    upload = await db_client.post(
        "/api/v1/imports",
        headers=household_headers,
        files={"file": ("statement.csv", csv_content.encode("utf-8"), "text/csv")},
        data={"account_id": bank["id"]},
    )
    assert upload.status_code == 201, upload.text
    batch_id = upload.json()["data"]["id"]

    mapping = await db_client.put(
        f"/api/v1/imports/{batch_id}/mapping",
        headers=household_headers,
        json={
            "header_row": 1,
            "amount_mode": "type_column",
            "columns": {
                "transaction_date": "date",
                "amount": "amount",
                "direction": "direction",
                "category": "category",
                "description": "description",
            },
            "direction_map": {"income": "income", "expense": "expense"},
        },
    )
    assert mapping.status_code == 200, mapping.text

    preview = await db_client.post(f"/api/v1/imports/{batch_id}/preview", headers=household_headers)
    assert preview.status_code == 200, preview.text

    confirm = await db_client.post(
        f"/api/v1/imports/{batch_id}/confirm",
        headers=household_headers,
        json={"create_status": "confirmed", "on_duplicate": "skip"},
    )
    assert confirm.status_code == 200, confirm.text
    assert confirm.json()["data"]["imported_rows"] == 2

    balances = await _assert_ledger_balances_match_book(db_app, hid)
    assert balances[UUID(bank["id"])]["CNY"] == Decimal("1150")

    tb = await db_client.get("/api/v1/ledger/trial-balance", headers=household_headers)
    assert tb.status_code == 200
    assert tb.json()["data"]["is_balanced"] is True
