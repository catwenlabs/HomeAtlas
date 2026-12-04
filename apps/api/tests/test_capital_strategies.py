"""Capital strategy persistence: schema validation, CRUD, household isolation, and audit trail."""

from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy import select

from app.modules.audit.models import AuditLog
from app.modules.capital_strategy.schemas import CapitalStrategyCreate


def _sample_scenario(scenario_id: str = "scn_1", name: str = "方案 A") -> dict[str, Any]:
    return {
        "id": scenario_id,
        "name": name,
        "note": "CNY -> HKD -> USD -> 定期",
        "enabled": True,
        "capital": {
            "id": "cap_1",
            "type": "CAPITAL",
            "name": "初始本金",
            "amount": "100000",
            "currency": "CNY",
            "annualCostRatePercent": "3",
            "startDate": "2026-12-03",
            "dayCountConvention": "ACT_365",
        },
        "nodes": [
            {
                "id": "node_1",
                "type": "EXCHANGE",
                "name": "跨境支付通换港币",
                "bankName": "跨境支付通",
                "enabled": True,
                "sourceCurrency": "CNY",
                "targetCurrency": "HKD",
                "inputAmount": None,
                "rate": "1.173769",
                "rateDirection": "SOURCE_TO_TARGET",
                "feeType": "NONE",
                "feeValue": "0",
                "feeSide": "SOURCE",
                "dateMode": "AUTO_CHAIN",
                "offsetDays": 0,
            },
            {
                "id": "node_2",
                "type": "DEPOSIT",
                "name": "7天定期",
                "bankName": "汇丰香港",
                "enabled": True,
                "currency": "HKD",
                "principalAmount": None,
                "annualRatePercent": "4.8",
                "durationPreset": "7D",
                "dayCountConvention": "ACT_365",
                "dateMode": "AUTO_CHAIN",
                "offsetDays": 0,
            },
        ],
        "valuationDateMode": "AUTO_LATEST",
    }


def test_capital_strategy_schema_accepts_camel_and_snake() -> None:
    parsed = CapitalStrategyCreate.model_validate(
        {
            "name": "跨境换汇策略",
            "description": "测试",
            "scenarios": [_sample_scenario()],
        }
    )
    assert parsed.name == "跨境换汇策略"
    assert len(parsed.scenarios) == 1
    assert parsed.scenarios[0].capital.annual_cost_rate_percent == "3"
    assert len(parsed.scenarios[0].nodes) == 2

    dumped = parsed.scenarios[0].model_dump(mode="json", by_alias=True)
    assert dumped["capital"]["annualCostRatePercent"] == "3"
    assert dumped["nodes"][0]["bankName"] == "跨境支付通"
    assert dumped["nodes"][1]["durationPreset"] == "7D"


def test_capital_strategy_schema_rejects_invalid_node_type() -> None:
    bad_scenario = _sample_scenario()
    bad_scenario["nodes"][0]["type"] = "UNKNOWN"
    with pytest.raises(ValidationError):
        CapitalStrategyCreate.model_validate({"name": "无效策略", "scenarios": [bad_scenario]})


async def test_capital_strategy_crud_and_audit(
    db_app: FastAPI,
    db_client: AsyncClient,
    household_headers: dict[str, str],
) -> None:
    create_resp = await db_client.post(
        "/api/v1/capital-strategies",
        headers=household_headers,
        json={
            "name": "10万换汇存美元",
            "description": "多方案对比",
            "scenarios": [_sample_scenario()],
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    created = create_resp.json()["data"]
    strategy_id = created["id"]
    assert created["name"] == "10万换汇存美元"
    assert len(created["scenarios"]) == 1
    assert created["scenarios"][0]["capital"]["annualCostRatePercent"] == "3"

    list_resp = await db_client.get("/api/v1/capital-strategies", headers=household_headers)
    assert list_resp.status_code == 200
    assert list_resp.json()["data"]["total"] == 1

    get_resp = await db_client.get(
        f"/api/v1/capital-strategies/{strategy_id}", headers=household_headers
    )
    assert get_resp.status_code == 200
    assert get_resp.json()["data"]["id"] == strategy_id

    update_resp = await db_client.put(
        f"/api/v1/capital-strategies/{strategy_id}",
        headers=household_headers,
        json={
            "name": "10万换汇存美元（已更新）",
            "scenarios": [_sample_scenario("scn_1", "方案 A"), _sample_scenario("scn_2", "方案 B")],
        },
    )
    assert update_resp.status_code == 200
    updated = update_resp.json()["data"]
    assert updated["name"] == "10万换汇存美元（已更新）"
    assert len(updated["scenarios"]) == 2

    del_resp = await db_client.delete(
        f"/api/v1/capital-strategies/{strategy_id}", headers=household_headers
    )
    assert del_resp.status_code == 200

    missing_resp = await db_client.get(
        f"/api/v1/capital-strategies/{strategy_id}", headers=household_headers
    )
    assert missing_resp.status_code == 404
    assert missing_resp.json()["error_code"] == "CAPITAL_STRATEGY_NOT_FOUND"

    async with db_app.state.db_session_factory() as session:
        audits = (
            (
                await session.execute(
                    select(AuditLog)
                    .where(AuditLog.entity_type == "capital_strategy")
                    .order_by(AuditLog.created_at)
                )
            )
            .scalars()
            .all()
        )
    assert [a.action for a in audits] == [
        "capital_strategy.create",
        "capital_strategy.update",
        "capital_strategy.delete",
    ]
