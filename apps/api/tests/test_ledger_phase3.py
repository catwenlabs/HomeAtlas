"""Phase 3 tests: ledger-backed statistics, balance sheet report, and category mapping."""

from decimal import Decimal

from httpx import AsyncClient


async def test_balance_sheet_and_category_statistics(
    db_client: AsyncClient, household_headers: dict[str, str]
):
    categories = (
        await db_client.get("/api/v1/categories?page_size=100", headers=household_headers)
    ).json()["data"]["items"]
    salary = next(c for c in categories if c["name"] == "工资")
    dining = next(c for c in categories if c["name"] == "餐饮")

    bank = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "工商银行", "account_type": "bank", "currency": "CNY"},
        )
    ).json()["data"]
    usd_bank = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "美元户", "account_type": "bank", "currency": "USD"},
        )
    ).json()["data"]
    card = (
        await db_client.post(
            "/api/v1/accounts",
            headers=household_headers,
            json={"name": "信用卡", "account_type": "credit", "currency": "CNY"},
        )
    ).json()["data"]

    await db_client.put(
        f"/api/v1/accounts/{bank['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "10000", "transaction_date": "2026-06-01T09:00:00+08:00"},
    )
    await db_client.put(
        f"/api/v1/accounts/{usd_bank['id']}/opening-balance",
        headers=household_headers,
        json={
            "amount": "100",
            "currency": "USD",
            "exchange_rate": "7.2",
            "transaction_date": "2026-06-01T09:00:00+08:00",
        },
    )
    await db_client.put(
        f"/api/v1/accounts/{card['id']}/opening-balance",
        headers=household_headers,
        json={"amount": "-500", "transaction_date": "2026-06-01T09:00:00+08:00"},
    )

    # Income 3000, Dining 200, Uncategorized expense 50, Transfer with fee 10
    await db_client.post(
        "/api/v1/transactions",
        headers=household_headers,
        json={
            "account_id": bank["id"],
            "category_id": salary["id"],
            "transaction_type": "income",
            "amount": "3000",
            "transaction_date": "2026-06-05T10:00:00+08:00",
            "status": "confirmed",
        },
    )
    await db_client.post(
        "/api/v1/transactions",
        headers=household_headers,
        json={
            "account_id": card["id"],
            "category_id": dining["id"],
            "transaction_type": "expense",
            "amount": "200",
            "transaction_date": "2026-06-06T12:00:00+08:00",
            "status": "confirmed",
        },
    )
    await db_client.post(
        "/api/v1/transactions",
        headers=household_headers,
        json={
            "account_id": bank["id"],
            "category_id": None,
            "transaction_type": "expense",
            "amount": "50",
            "transaction_date": "2026-06-07T12:00:00+08:00",
            "status": "confirmed",
        },
    )
    await db_client.post(
        "/api/v1/transfers",
        headers=household_headers,
        json={
            "from_account_id": bank["id"],
            "to_account_id": card["id"],
            "from_amount": "100",
            "to_amount": "100",
            "fee": "10",
            "transfer_date": "2026-06-08T12:00:00+08:00",
            "status": "confirmed",
        },
    )

    # Balance sheet as_of 2026-06-08
    bs = await db_client.get(
        "/api/v1/reports/balance-sheet?as_of=2026-06-08", headers=household_headers
    )
    assert bs.status_code == 200, bs.text
    report = bs.json()["data"]
    assert report["is_balanced"] is True
    # Assets: bank (10000 + 3000 - 50 - 110 = 12840) + usd (720) = 13560
    assert Decimal(report["total_assets"]) == Decimal("13560")
    # Liabilities: card (500 + 200 - 100 = 600)
    assert Decimal(report["total_liabilities"]) == Decimal("600")
    # Net income: 3000 - 200 - 50 - 10 = 2740
    assert Decimal(report["net_income"]) == Decimal("2740")
    # Opening equity: 10000 + 720 - 500 = 10220 -> Total equity = 10220 + 2740 = 12960
    assert Decimal(report["total_equity"]) == Decimal("12960")
    assert Decimal(report["total_liabilities_and_equity"]) == Decimal("13560")

    # Category statistics: uncategorized vs named categories vs built-in fee
    cat_stats = await db_client.get(
        "/api/v1/statistics/category?start_date=2026-06-01&end_date=2026-06-30",
        headers=household_headers,
    )
    assert cat_stats.status_code == 200
    by_name = {item["category_name"]: item for item in cat_stats.json()["data"]["items"]}
    assert by_name["未分类"]["category_id"] is None
    assert Decimal(by_name["未分类"]["amount"]) == Decimal("50")
    assert Decimal(by_name["餐饮"]["amount"]) == Decimal("200")
    assert Decimal(by_name["金融手续费"]["amount"]) == Decimal("10")
    assert Decimal(by_name["工资"]["amount"]) == Decimal("3000")
