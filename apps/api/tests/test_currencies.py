"""Currency endpoints and seed data."""

from httpx import AsyncClient

from app.modules.currencies.defaults import BUILTIN_CURRENCIES, BUILTIN_CURRENCY_CODES


async def test_list_currencies_returns_seed(db_client: AsyncClient, clean_db: None):
    response = await db_client.get("/api/v1/currencies")
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["data"]["total"] == len(BUILTIN_CURRENCY_CODES)
    codes = [item["code"] for item in body["data"]["items"]]
    assert codes == sorted(BUILTIN_CURRENCY_CODES)
    jpy = next(item for item in body["data"]["items"] if item["code"] == "JPY")
    assert jpy["decimal_places"] == 0


async def test_list_currency_catalog_returns_all_builtins(db_client: AsyncClient, clean_db: None):
    response = await db_client.get("/api/v1/currencies/catalog")
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    items = body["data"]
    assert [item["code"] for item in items] == list(BUILTIN_CURRENCY_CODES)
    cnh = next(item for item in items if item["code"] == "CNH")
    assert cnh == {
        "code": "CNH",
        "name": "离岸人民币",
        "symbol": "¥",
        "decimal_places": 2,
    }
    assert len(items) == len(BUILTIN_CURRENCIES)


async def test_get_currency_is_case_insensitive(db_client: AsyncClient, clean_db: None):
    response = await db_client.get("/api/v1/currencies/cny")
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["code"] == "CNY"


async def test_get_currency_unknown_returns_404(db_client: AsyncClient, clean_db: None):
    response = await db_client.get("/api/v1/currencies/XXX")
    assert response.status_code == 404
    assert response.json()["error_code"] == "CURRENCY_NOT_FOUND"


async def test_currency_list_rejects_unknown_sort(db_client: AsyncClient, clean_db: None):
    response = await db_client.get("/api/v1/currencies?sort_by=drop_table")
    assert response.status_code == 400
    assert response.json()["error_code"] == "INVALID_SORT_FIELD"


async def test_currency_pagination(db_client: AsyncClient, clean_db: None):
    response = await db_client.get("/api/v1/currencies?page=2&page_size=2")
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["page"] == 2
    assert data["page_size"] == 2
    assert data["total"] == len(BUILTIN_CURRENCY_CODES)
    assert len(data["items"]) == 2
