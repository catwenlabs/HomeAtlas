"""Unit tests for Yahoo Finance extended-hours parsing and hybrid routing."""

from datetime import UTC, datetime
from decimal import Decimal

import pytest

from app.modules.market.provider import (
    HybridQuoteProvider,
    Quote,
    parse_yahoo_chart_payload,
    to_yahoo_symbol,
)


def test_to_yahoo_symbol_formatting():
    assert to_yahoo_symbol("US", "AAPL") == "AAPL"
    assert to_yahoo_symbol("US", "brk.b") == "BRK-B"
    assert to_yahoo_symbol("HK", "00700") == "0700.HK"
    assert to_yahoo_symbol("HK", "09988") == "9988.HK"
    assert to_yahoo_symbol("SH", "600519") == "600519.SS"
    assert to_yahoo_symbol("SZ", "000001") == "000001.SZ"


def test_parse_yahoo_chart_post_market():
    now = datetime(2026, 12, 7, 5, 0, tzinfo=UTC)
    payload = {
        "chart": {
            "result": [
                {
                    "meta": {
                        "shortName": "Apple Inc.",
                        "currency": "USD",
                        "regularMarketPrice": 345.87,
                        "regularMarketTime": 1796418001,
                        "tradingPeriods": {
                            "pre": [[{"start": 1796374800, "end": 1796394600}]],
                            "regular": [[{"start": 1796394600, "end": 1796418000}]],
                            "post": [[{"start": 1796418000, "end": 1796432400}]],
                        },
                    },
                    "timestamp": [1796417940, 1796432280, 1796432300],
                    "indicators": {"quote": [{"close": [345.87, 344.94, None]}]},
                }
            ]
        }
    }
    quote = parse_yahoo_chart_payload("US", "AAPL", payload, quoted_at=now)
    assert quote is not None
    assert quote.name == "Apple Inc."
    assert quote.session == "post"
    assert quote.price == Decimal("344.94")
    assert quote.regular_price == Decimal("345.87")
    assert quote.currency == "USD"


def test_parse_yahoo_chart_pre_market():
    now = datetime(2026, 12, 7, 10, 0, tzinfo=UTC)
    payload = {
        "chart": {
            "result": [
                {
                    "meta": {
                        "shortName": "NVIDIA Corp.",
                        "currency": "USD",
                        "regularMarketPrice": 140.5,
                        "regularMarketTime": 1796418001,
                        "tradingPeriods": {
                            "pre": [[{"start": 1796634000, "end": 1796653800}]],
                            "regular": [[{"start": 1796653800, "end": 1796677200}]],
                            "post": [[{"start": 1796677200, "end": 1796691600}]],
                        },
                    },
                    "timestamp": [1796635000, 1796635060],
                    "indicators": {"quote": [{"close": [141.2, 142.35]}]},
                }
            ]
        }
    }
    quote = parse_yahoo_chart_payload("US", "NVDA", payload, quoted_at=now)
    assert quote is not None
    assert quote.session == "pre"
    assert quote.price == Decimal("142.35")
    assert quote.regular_price == Decimal("140.5")


def test_parse_yahoo_chart_regular_session():
    now = datetime(2026, 12, 7, 16, 0, tzinfo=UTC)
    payload = {
        "chart": {
            "result": [
                {
                    "meta": {
                        "shortName": "Apple Inc.",
                        "currency": "USD",
                        "regularMarketPrice": 346.2,
                        "regularMarketTime": 1796660000,
                        "tradingPeriods": {
                            "pre": [[{"start": 1796634000, "end": 1796653800}]],
                            "regular": [[{"start": 1796653800, "end": 1796677200}]],
                            "post": [[{"start": 1796677200, "end": 1796691600}]],
                        },
                    },
                    "timestamp": [1796659940, 1796660000],
                    "indicators": {"quote": [{"close": [346.1, 346.2]}]},
                }
            ]
        }
    }
    quote = parse_yahoo_chart_payload("US", "AAPL", payload, quoted_at=now)
    assert quote is not None
    assert quote.session == "regular"
    assert quote.price == Decimal("346.2")
    assert quote.regular_price == Decimal("346.2")


def test_parse_yahoo_chart_invalid_payload():
    now = datetime(2026, 12, 7, 16, 0, tzinfo=UTC)
    assert (
        parse_yahoo_chart_payload("US", "BAD", {"chart": {"result": None}}, quoted_at=now) is None
    )


@pytest.mark.asyncio
async def test_hybrid_provider_routes_and_falls_back(monkeypatch: pytest.MonkeyPatch):
    now = datetime(2026, 12, 7, 16, 0, tzinfo=UTC)
    provider = HybridQuoteProvider()

    async def fake_yahoo(refs: list[tuple[str, str]]) -> dict[str, Quote]:
        # Succeed for AAPL, miss MSFT to exercise Tencent fallback.
        return {
            "US:AAPL": Quote(
                market="US",
                symbol="AAPL",
                name="Apple Inc.",
                price=Decimal("344.94"),
                currency="USD",
                quoted_at=now,
                session="post",
                regular_price=Decimal("345.87"),
            )
        }

    tencent_calls: list[list[tuple[str, str]]] = []

    async def fake_tencent(refs: list[tuple[str, str]]) -> dict[str, Quote]:
        tencent_calls.append(list(refs))
        out: dict[str, Quote] = {}
        for market, symbol in refs:
            out[f"{market}:{symbol}"] = Quote(
                market=market,
                symbol=symbol,
                name=f"TC {symbol}",
                price=Decimal("100"),
                currency="CNY" if market in ("SH", "SZ") else "USD",
                quoted_at=now,
                session="regular",
                regular_price=Decimal("100"),
            )
        return out

    monkeypatch.setattr(provider._yahoo, "fetch", fake_yahoo)
    monkeypatch.setattr(provider._tencent, "fetch", fake_tencent)

    quotes = await provider.fetch([("SH", "600519"), ("US", "AAPL"), ("US", "MSFT")])
    assert set(quotes.keys()) == {"SH:600519", "US:AAPL", "US:MSFT"}
    assert quotes["US:AAPL"].session == "post"
    assert quotes["US:AAPL"].price == Decimal("344.94")
    assert quotes["US:MSFT"].name == "TC MSFT"
    assert quotes["SH:600519"].name == "TC 600519"
    assert tencent_calls == [[("SH", "600519")], [("US", "MSFT")]]
