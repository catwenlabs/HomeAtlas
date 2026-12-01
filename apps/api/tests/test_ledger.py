"""Phase 1 ledger tests: COA lifecycle, Accounting Engine, DB triggers, and endpoints."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from app.core.enums import JournalSourceType, SystemLedgerRole
from app.core.exceptions import AppError, ConflictError, NotFoundError
from app.modules.accounts.models import Account
from app.modules.audit.models import AuditLog
from app.modules.categories.models import Category
from app.modules.households.models import Household
from app.modules.ledger.coa import get_system_ledger_account
from app.modules.ledger.engine import PostingLine, post_entry, reverse_entry
from app.modules.ledger.models import JournalEntry, JournalEntryLine, LedgerAccount
from app.modules.loans.models import Loan


async def test_setup_initializes_system_accounts_and_binds_categories(
    db_client: AsyncClient, db_app: Any, household: dict, household_headers: dict[str, str]
):
    response = await db_client.get(
        "/api/v1/ledger/accounts?page_size=100", headers=household_headers
    )
    assert response.status_code == 200, response.text
    items = response.json()["data"]["items"]

    system_roles = {item["system_role"] for item in items if item["is_system"]}
    assert system_roles == {role.value for role in SystemLedgerRole}
    assert len([item for item in items if item["is_system"]]) == 10

    # Verify the 3 built-in categories share the 3 system ledger accounts (no duplicates).
    async with db_app.state.db_session_factory() as session:
        hid = UUID(household["id"])
        cats = {
            c.name: c
            for c in (
                await session.scalars(select(Category).where(Category.household_id == hid))
            ).all()
        }
        fee_sys = await get_system_ledger_account(
            session, hid, SystemLedgerRole.TRANSFER_FEE_EXPENSE
        )
        gain_sys = await get_system_ledger_account(
            session, hid, SystemLedgerRole.INVESTMENT_REALIZED_GAIN
        )
        loss_sys = await get_system_ledger_account(
            session, hid, SystemLedgerRole.INVESTMENT_REALIZED_LOSS
        )
        assert cats["金融手续费"].ledger_account_id == fee_sys.id
        assert cats["投资收益"].ledger_account_id == gain_sys.id
        assert cats["投资亏损"].ledger_account_id == loss_sys.id


async def test_coa_bindings_and_lifecycle(
    db_client: AsyncClient, db_app: Any, household: dict, household_headers: dict[str, str]
):
    bank = await db_client.post(
        "/api/v1/accounts",
        headers=household_headers,
        json={"name": "招行储蓄", "account_type": "bank", "currency": "CNY"},
    )
    assert bank.status_code == 201
    bank_id = UUID(bank.json()["data"]["id"])

    async with db_app.state.db_session_factory() as session:
        acc = await session.get(Account, bank_id)
        assert acc is not None and acc.ledger_account_id is not None
        la = await session.get(LedgerAccount, acc.ledger_account_id)
        assert la is not None
        assert la.account_class == "asset"
        assert la.normal_balance == "debit"
        assert la.code.startswith("1001-")

    # Switch bank -> credit updates account_class & normal_balance while keeping code.
    switched = await db_client.put(
        f"/api/v1/accounts/{bank_id}",
        headers=household_headers,
        json={"name": "招行信用卡", "account_type": "credit"},
    )
    assert switched.status_code == 200
    async with db_app.state.db_session_factory() as session:
        acc = await session.get(Account, bank_id)
        assert acc is not None
        la = await session.get(LedgerAccount, acc.ledger_account_id)
        assert la is not None
        assert la.name == "招行信用卡"
        assert la.account_class == "liability"
        assert la.normal_balance == "credit"
        assert la.code.startswith("1001-")

    # Post a manual entry touching this account and verify delete is blocked.
    async with db_app.state.db_session_factory() as session:
        hh = await session.get(Household, UUID(household["id"]))
        assert hh is not None
        acc = await session.get(Account, bank_id)
        assert acc is not None and acc.ledger_account_id is not None
        equity = await get_system_ledger_account(
            session, hh.id, SystemLedgerRole.OPENING_BALANCE_EQUITY
        )
        await post_entry(
            session,
            hh,
            source_type=JournalSourceType.MANUAL,
            source_id=None,
            entry_date=datetime(2026, 5, 1, 10, 0, tzinfo=UTC),
            description="Test manual posting",
            lines=[
                PostingLine(
                    ledger_account_id=equity.id, currency="CNY", debit_amount=Decimal("100")
                ),
                PostingLine(
                    ledger_account_id=acc.ledger_account_id,
                    currency="CNY",
                    credit_amount=Decimal("100"),
                ),
            ],
            audit_entry=True,
        )
        await session.commit()

    blocked_del = await db_client.delete(f"/api/v1/accounts/{bank_id}", headers=household_headers)
    assert blocked_del.status_code == 409
    assert blocked_del.json()["error_code"] == "LEDGER_ACCOUNT_HAS_JOURNAL_LINES"

    # Base currency is locked when journal entries exist.
    locked = await db_client.put(
        f"/api/v1/households/{household['id']}",
        headers=household_headers,
        json={"base_currency": "USD"},
    )
    assert locked.status_code == 409
    assert locked.json()["error_code"] == "BASE_CURRENCY_LOCKED"

    # Loan COA lifecycle & delete guard.
    loan_with_entry = await db_client.post(
        "/api/v1/loans",
        headers=household_headers,
        json={
            "name": "车贷",
            "principal": "50000",
            "currency": "CNY",
            "annual_rate": "0.04",
            "start_date": "2026-01-01",
            "repayment_type": "monthly_interest",
        },
    )
    assert loan_with_entry.status_code == 201
    loan_with_entry_id = UUID(loan_with_entry.json()["data"]["id"])
    blocked_loan_del = await db_client.delete(
        f"/api/v1/loans/{loan_with_entry_id}", headers=household_headers
    )
    assert blocked_loan_del.status_code == 409
    assert blocked_loan_del.json()["error_code"] == "LOAN_HAS_LEDGER_ENTRIES"

    empty_loan = await db_client.post(
        "/api/v1/loans",
        headers=household_headers,
        json={
            "name": "空台账贷款",
            "principal": "50000",
            "remaining_principal": "0",
            "currency": "CNY",
            "annual_rate": "0.04",
            "start_date": "2026-01-01",
            "repayment_type": "monthly_interest",
        },
    )
    assert empty_loan.status_code == 201
    empty_loan_id = UUID(empty_loan.json()["data"]["id"])
    async with db_app.state.db_session_factory() as session:
        loan_row = await session.get(Loan, empty_loan_id)
        assert loan_row is not None and loan_row.ledger_account_id is not None
        loan_la = await session.get(LedgerAccount, loan_row.ledger_account_id)
        assert loan_la is not None and loan_la.account_class == "liability"

    del_loan = await db_client.delete(f"/api/v1/loans/{empty_loan_id}", headers=household_headers)
    assert del_loan.status_code == 200


async def test_engine_validation_reversal_and_queries(
    db_client: AsyncClient,
    db_app: Any,
    household: dict,
    household_headers: dict[str, str],
    create_household: Any,
    auth_for_household: Any,
):
    bank = await db_client.post(
        "/api/v1/accounts",
        headers=household_headers,
        json={"name": "美元账户", "account_type": "bank", "currency": "USD"},
    )
    bank_id = UUID(bank.json()["data"]["id"])
    dining = next(
        c
        for c in (
            await db_client.get("/api/v1/categories?page_size=100", headers=household_headers)
        ).json()["data"]["items"]
        if c["name"] == "餐饮"
    )
    dining_id = UUID(dining["id"])

    second_hh_id = UUID(await create_household())

    async with db_app.state.db_session_factory() as session:
        hh = await session.get(Household, UUID(household["id"]))
        assert hh is not None
        acc = await session.get(Account, bank_id)
        cat = await session.get(Category, dining_id)
        assert acc is not None and acc.ledger_account_id is not None
        assert cat is not None and cat.ledger_account_id is not None
        equity = await get_system_ledger_account(
            session, hh.id, SystemLedgerRole.OPENING_BALANCE_EQUITY
        )
        other_equity = await get_system_ledger_account(
            session, second_hh_id, SystemLedgerRole.OPENING_BALANCE_EQUITY
        )

        # Insufficient lines
        with pytest.raises(AppError) as exc_lines:
            await post_entry(
                session,
                hh,
                source_type=JournalSourceType.MANUAL,
                source_id=None,
                entry_date=datetime(2026, 6, 1, tzinfo=UTC),
                description="bad",
                lines=[
                    PostingLine(
                        ledger_account_id=acc.ledger_account_id,
                        currency="CNY",
                        debit_amount=Decimal("10"),
                    )
                ],
            )
        assert exc_lines.value.error_code == "JOURNAL_ENTRY_INSUFFICIENT_LINES"

        # Unbalanced
        with pytest.raises(AppError) as exc_unbal:
            await post_entry(
                session,
                hh,
                source_type=JournalSourceType.MANUAL,
                source_id=None,
                entry_date=datetime(2026, 6, 1, tzinfo=UTC),
                description="unbalanced",
                lines=[
                    PostingLine(
                        ledger_account_id=acc.ledger_account_id,
                        currency="CNY",
                        debit_amount=Decimal("100"),
                    ),
                    PostingLine(
                        ledger_account_id=equity.id,
                        currency="CNY",
                        credit_amount=Decimal("90"),
                    ),
                ],
            )
        assert exc_unbal.value.error_code == "JOURNAL_ENTRY_UNBALANCED"

        # Cross-household rejected
        with pytest.raises(NotFoundError) as exc_cross:
            await post_entry(
                session,
                hh,
                source_type=JournalSourceType.MANUAL,
                source_id=None,
                entry_date=datetime(2026, 6, 1, tzinfo=UTC),
                description="cross",
                lines=[
                    PostingLine(
                        ledger_account_id=acc.ledger_account_id,
                        currency="CNY",
                        debit_amount=Decimal("10"),
                    ),
                    PostingLine(
                        ledger_account_id=other_equity.id,
                        currency="CNY",
                        credit_amount=Decimal("10"),
                    ),
                ],
            )
        assert exc_cross.value.error_code == "LEDGER_ACCOUNT_NOT_FOUND"

        # Multi-currency balanced entry: 100 USD * 7.2 = 720 CNY
        entry = await post_entry(
            session,
            hh,
            source_type=JournalSourceType.MANUAL,
            source_id=None,
            entry_date=datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
            description="FX expense",
            lines=[
                PostingLine(
                    ledger_account_id=cat.ledger_account_id,
                    currency="USD",
                    debit_amount=Decimal("100"),
                    exchange_rate=Decimal("7.2"),
                ),
                PostingLine(
                    ledger_account_id=acc.ledger_account_id,
                    currency="USD",
                    credit_amount=Decimal("100"),
                    exchange_rate=Decimal("7.2"),
                ),
            ],
            audit_entry=True,
        )
        assert entry.entry_no.startswith("JE-20260601-")
        entry_id = entry.id

        # Reversal on June 5
        reversal = await reverse_entry(
            session,
            hh,
            entry_id,
            occurred_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
            audit_entry=True,
        )
        assert reversal.entry_no.startswith("REV-20260605-")
        assert reversal.reverses_entry_id == entry_id

        # Double reversal rejected
        with pytest.raises(ConflictError) as exc_rev:
            await reverse_entry(
                session,
                hh,
                entry_id,
                occurred_at=datetime(2026, 6, 6, 12, 0, tzinfo=UTC),
            )
        assert exc_rev.value.error_code == "JOURNAL_ENTRY_ALREADY_REVERSED"

        await session.commit()

    # Check API endpoints: entries list, detail, trial balance (as_of before & after reversal)
    entries_res = await db_client.get("/api/v1/ledger/entries", headers=household_headers)
    assert entries_res.status_code == 200
    assert entries_res.json()["data"]["total"] == 2

    detail_res = await db_client.get(
        f"/api/v1/ledger/entries/{entry_id}", headers=household_headers
    )
    assert detail_res.status_code == 200
    assert detail_res.json()["data"]["status"] == "reversed"
    assert len(detail_res.json()["data"]["lines"]) == 2

    tb_before = await db_client.get(
        "/api/v1/ledger/trial-balance?as_of=2026-06-02", headers=household_headers
    )
    assert tb_before.status_code == 200
    assert tb_before.json()["data"]["is_balanced"] is True
    assert Decimal(tb_before.json()["data"]["total_debit"]) == Decimal("720")

    tb_after = await db_client.get(
        "/api/v1/ledger/trial-balance?as_of=2026-06-05", headers=household_headers
    )
    assert tb_after.status_code == 200
    assert tb_after.json()["data"]["is_balanced"] is True
    dining_tb = next(
        item
        for item in tb_after.json()["data"]["items"]
        if item["ledger_account_id"] == str(cat.ledger_account_id)
    )
    assert Decimal(dining_tb["normal_side_balance"]) == Decimal("0")

    # Cross-household entry read returns 404
    second_headers = await auth_for_household(str(second_hh_id))
    cross_get = await db_client.get(f"/api/v1/ledger/entries/{entry_id}", headers=second_headers)
    assert cross_get.status_code == 404
    assert cross_get.json()["error_code"] == "JOURNAL_ENTRY_NOT_FOUND"

    # Audit entries written for manual post & reverse
    async with db_app.state.db_session_factory() as session:
        actions = set(
            (
                await session.scalars(
                    select(AuditLog.action).where(AuditLog.entity_type == "journal_entry")
                )
            ).all()
        )
        assert actions == {"journal_entry.post", "journal_entry.reverse"}


async def test_database_triggers_enforce_invariants(
    db_client: AsyncClient,
    db_app: Any,
    household: dict,
    household_headers: dict[str, str],
    create_household: Any,
):
    second_hh_id = UUID(await create_household())
    async with db_app.state.db_session_factory() as session:
        hh_id = UUID(household["id"])
        equity = await get_system_ledger_account(
            session, hh_id, SystemLedgerRole.OPENING_BALANCE_EQUITY
        )
        exp = await get_system_ledger_account(
            session, hh_id, SystemLedgerRole.UNCATEGORIZED_EXPENSE
        )
        other_eq = await get_system_ledger_account(
            session, second_hh_id, SystemLedgerRole.OPENING_BALANCE_EQUITY
        )
        await session.commit()

    # 1. Empty journal entry blocked by deferred trigger
    async with db_app.state.db_session_factory() as session:
        session.add(
            JournalEntry(
                household_id=hh_id,
                entry_no="JE-TEST-EMPTY",
                entry_date=datetime(2026, 1, 1, tzinfo=UTC),
                source_type="manual",
                base_currency="CNY",
            )
        )
        with pytest.raises(DBAPIError):
            await session.commit()

    # 2. Unbalanced lines blocked by deferred trigger
    async with db_app.state.db_session_factory() as session:
        eid = uuid4()
        session.add(
            JournalEntry(
                id=eid,
                household_id=hh_id,
                entry_no="JE-TEST-UNBAL",
                entry_date=datetime(2026, 1, 1, tzinfo=UTC),
                source_type="manual",
                base_currency="CNY",
            )
        )
        await session.flush()
        session.add_all(
            [
                JournalEntryLine(
                    journal_entry_id=eid,
                    line_no=1,
                    ledger_account_id=exp.id,
                    currency="CNY",
                    debit_amount=Decimal("50"),
                    base_debit=Decimal("50"),
                ),
                JournalEntryLine(
                    journal_entry_id=eid,
                    line_no=2,
                    ledger_account_id=equity.id,
                    currency="CNY",
                    credit_amount=Decimal("40"),
                    base_credit=Decimal("40"),
                ),
            ]
        )
        with pytest.raises(DBAPIError):
            await session.commit()

    # 3. Cross-household line blocked by deferred trigger
    async with db_app.state.db_session_factory() as session:
        eid = uuid4()
        session.add(
            JournalEntry(
                id=eid,
                household_id=hh_id,
                entry_no="JE-TEST-CROSS",
                entry_date=datetime(2026, 1, 1, tzinfo=UTC),
                source_type="manual",
                base_currency="CNY",
            )
        )
        await session.flush()
        session.add_all(
            [
                JournalEntryLine(
                    journal_entry_id=eid,
                    line_no=1,
                    ledger_account_id=exp.id,
                    currency="CNY",
                    debit_amount=Decimal("50"),
                    base_debit=Decimal("50"),
                ),
                JournalEntryLine(
                    journal_entry_id=eid,
                    line_no=2,
                    ledger_account_id=other_eq.id,
                    currency="CNY",
                    credit_amount=Decimal("50"),
                    base_credit=Decimal("50"),
                ),
            ]
        )
        with pytest.raises(DBAPIError):
            await session.commit()

    # 4. Valid entry then attempting UPDATE or DELETE on journal_entry_lines is blocked
    async with db_app.state.db_session_factory() as session:
        eid = uuid4()
        session.add(
            JournalEntry(
                id=eid,
                household_id=hh_id,
                entry_no="JE-TEST-IMMUT",
                entry_date=datetime(2026, 1, 1, tzinfo=UTC),
                source_type="manual",
                base_currency="CNY",
            )
        )
        await session.flush()
        session.add_all(
            [
                JournalEntryLine(
                    journal_entry_id=eid,
                    line_no=1,
                    ledger_account_id=exp.id,
                    currency="CNY",
                    debit_amount=Decimal("50"),
                    base_debit=Decimal("50"),
                ),
                JournalEntryLine(
                    journal_entry_id=eid,
                    line_no=2,
                    ledger_account_id=equity.id,
                    currency="CNY",
                    credit_amount=Decimal("50"),
                    base_credit=Decimal("50"),
                ),
            ]
        )
        await session.commit()

    async with db_app.state.db_session_factory() as session:
        with pytest.raises(DBAPIError):
            await session.execute(
                text(
                    "UPDATE ledger.journal_entry_lines SET memo = 'hack' "
                    "WHERE journal_entry_id = :eid"
                ),
                {"eid": eid},
            )
        await session.rollback()
        with pytest.raises(DBAPIError):
            await session.execute(
                text("DELETE FROM ledger.journal_entry_lines WHERE journal_entry_id = :eid"),
                {"eid": eid},
            )


async def test_category_type_change_blocked_when_ledger_lines_exist(
    db_client: AsyncClient, db_app: Any, household: dict, household_headers: dict[str, str]
):
    cat_res = await db_client.post(
        "/api/v1/categories",
        headers=household_headers,
        json={"name": "可切换分类", "category_type": "expense"},
    )
    assert cat_res.status_code == 201
    cat_id = UUID(cat_res.json()["data"]["id"])

    async with db_app.state.db_session_factory() as session:
        hh = await session.get(Household, UUID(household["id"]))
        cat = await session.get(Category, cat_id)
        assert hh is not None and cat is not None and cat.ledger_account_id is not None
        equity = await get_system_ledger_account(
            session, hh.id, SystemLedgerRole.OPENING_BALANCE_EQUITY
        )
        await post_entry(
            session,
            hh,
            source_type=JournalSourceType.MANUAL,
            source_id=None,
            entry_date=datetime(2026, 6, 1, tzinfo=UTC),
            description="use category",
            lines=[
                PostingLine(
                    ledger_account_id=cat.ledger_account_id,
                    currency="CNY",
                    debit_amount=Decimal("20"),
                ),
                PostingLine(
                    ledger_account_id=equity.id,
                    currency="CNY",
                    credit_amount=Decimal("20"),
                ),
            ],
        )
        await session.commit()

    blocked = await db_client.put(
        f"/api/v1/categories/{cat_id}",
        headers=household_headers,
        json={"category_type": "income"},
    )
    assert blocked.status_code == 409
    assert blocked.json()["error_code"] == "LEDGER_ACCOUNT_HAS_JOURNAL_LINES"

    blocked_del = await db_client.delete(f"/api/v1/categories/{cat_id}", headers=household_headers)
    assert blocked_del.status_code == 409
    assert blocked_del.json()["error_code"] == "LEDGER_ACCOUNT_HAS_JOURNAL_LINES"
