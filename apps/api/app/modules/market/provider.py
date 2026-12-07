"""Quote provider abstraction (2C-2).

Providers turn (market, symbol) references into live quotes:
- ``hybrid`` (default): US quotes use Yahoo Finance (supports pre-market and
  after-hours sessions) with automatic fallback to Tencent; SH/SZ/HK quotes
  use Tencent (fast batch endpoint with Chinese names, no API key).
- ``tencent``: Tencent qt.gtimg.cn only (regular-session prices, no API key).
- ``yahoo``: Yahoo Finance v8 chart API for all markets (no API key).
- ``fake``: deterministic offline provider for CI and tests.
"""

import asyncio
import hashlib
import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, Protocol

import httpx

from app.core.enums import Market

logger = logging.getLogger(__name__)

MARKET_CURRENCY = {
    Market.SH.value: "CNY",
    Market.SZ.value: "CNY",
    Market.HK.value: "HKD",
    Market.US.value: "USD",
}

_TENCENT_PREFIX = {
    Market.SH.value: "sh",
    Market.SZ.value: "sz",
    Market.HK.value: "hk",
    Market.US.value: "us",
}


@dataclass(frozen=True)
class Quote:
    market: str
    symbol: str
    name: str
    price: Decimal
    currency: str
    quoted_at: datetime
    session: str = "regular"  # "pre" | "regular" | "post"
    regular_price: Decimal | None = None


def quote_key(market: str, symbol: str) -> str:
    return f"{market}:{symbol}"


class QuoteProvider(Protocol):
    async def fetch(self, refs: list[tuple[str, str]]) -> dict[str, Quote]:
        """Return quotes keyed by 'MARKET:SYMBOL'; missing keys are errors."""
        ...


class FakeQuoteProvider:
    """Deterministic offline provider: price derived from the symbol hash."""

    async def fetch(self, refs: list[tuple[str, str]]) -> dict[str, Quote]:
        quotes: dict[str, Quote] = {}
        for market, symbol in refs:
            digest = hashlib.sha256(f"{market}:{symbol}".encode()).hexdigest()
            price = Decimal(10 + int(digest[:8], 16) % 10_000) / Decimal("10")
            quotes[quote_key(market, symbol)] = Quote(
                market=market,
                symbol=symbol,
                name=fake_name(symbol),
                price=price,
                currency=MARKET_CURRENCY[market],
                quoted_at=datetime.now(UTC),
            )
        return quotes


def fake_name(symbol: str) -> str:
    return f"FAKE {symbol}"


class TencentQuoteProvider:
    """qt.gtimg.cn quotes: GBK text, '~'-separated fields, no API key."""

    BASE_URL = "https://qt.gtimg.cn/q="

    async def fetch(self, refs: list[tuple[str, str]]) -> dict[str, Quote]:
        from app.core.config import get_settings

        settings = get_settings()
        codes = [f"{_TENCENT_PREFIX[market]}{symbol}" for market, symbol in refs]
        quoted_at = datetime.now(UTC)
        async with httpx.AsyncClient(
            timeout=settings.quote_timeout_seconds,
            proxy=settings.quote_proxy_url,
            headers={"User-Agent": "HomeAtlas/2C-2"},
        ) as client:
            response = await client.get(self.BASE_URL + ",".join(codes))
            response.raise_for_status()
        text = response.content.decode("gbk", errors="replace")
        quotes: dict[str, Quote] = {}
        for market, symbol in refs:
            marker = f'v_{_TENCENT_PREFIX[market]}{symbol}="'
            start = text.find(marker)
            if start < 0:
                continue
            fields = text[start + len(marker) :].split('"')[0].split("~")
            if len(fields) < 4:
                continue
            try:
                price = Decimal(fields[3])
            except Exception:  # noqa: BLE001, S112 - provider payload is untrusted
                continue
            if price <= 0:
                continue
            quotes[quote_key(market, symbol)] = Quote(
                market=market,
                symbol=symbol,
                name=fields[1],
                price=price,
                currency=MARKET_CURRENCY[market],
                quoted_at=quoted_at,
                session="regular",
                regular_price=price,
            )
        return quotes


def to_yahoo_symbol(market: str, symbol: str) -> str:
    """Translate HomeAtlas (market, symbol) into a Yahoo Finance ticker."""
    sym = symbol.strip().upper()
    if market == Market.US.value:
        return sym.replace(".", "-")
    if market == Market.HK.value:
        digits = sym.lstrip("0") or "0"
        return f"{digits.zfill(4)}.HK"
    if market == Market.SH.value:
        return f"{sym}.SS"
    if market == Market.SZ.value:
        return f"{sym}.SZ"
    return sym


def _parse_positive_decimal(value: Any) -> Decimal | None:
    if value is None:
        return None
    try:
        parsed = Decimal(str(value))
    except Exception:  # noqa: BLE001
        return None
    return parsed if parsed > 0 else None


def _extract_period_ranges(meta: dict[str, Any], key: str) -> list[tuple[int, int]]:
    ranges: list[tuple[int, int]] = []
    trading_periods = meta.get("tradingPeriods")
    if isinstance(trading_periods, dict):
        raw = trading_periods.get(key)
        if isinstance(raw, list):
            for group in raw:
                items = group if isinstance(group, list) else [group]
                for item in items:
                    if isinstance(item, dict):
                        start = item.get("start")
                        end = item.get("end")
                        if isinstance(start, int) and isinstance(end, int):
                            ranges.append((start, end))
    current = meta.get("currentTradingPeriod")
    if isinstance(current, dict):
        item = current.get(key)
        if isinstance(item, dict):
            start = item.get("start")
            end = item.get("end")
            if isinstance(start, int) and isinstance(end, int):
                ranges.append((start, end))
    return ranges


def _classify_session(ts: int, meta: dict[str, Any]) -> str:
    for start, end in _extract_period_ranges(meta, "pre"):
        if start <= ts < end:
            return "pre"
    for start, end in _extract_period_ranges(meta, "post"):
        if start <= ts <= end:
            return "post"
    for start, end in _extract_period_ranges(meta, "regular"):
        if start <= ts <= end:
            return "regular"
    return "regular"


def parse_yahoo_chart_payload(
    market: str,
    symbol: str,
    payload: dict[str, Any],
    *,
    quoted_at: datetime,
) -> Quote | None:
    """Parse Yahoo Finance v8 chart JSON into a Quote with pre/post awareness."""
    chart = payload.get("chart")
    if not isinstance(chart, dict):
        return None
    results = chart.get("result")
    if not isinstance(results, list) or not results or not isinstance(results[0], dict):
        return None

    result = results[0]
    meta = result.get("meta")
    if not isinstance(meta, dict):
        return None

    name = str(meta.get("shortName") or meta.get("longName") or symbol).strip() or symbol
    currency = str(meta.get("currency") or MARKET_CURRENCY[market]).strip().upper()
    regular_price = _parse_positive_decimal(meta.get("regularMarketPrice"))
    regular_time = meta.get("regularMarketTime")
    regular_ts = regular_time if isinstance(regular_time, int) else 0

    # Collect extended-hours candidates from both meta fields and 1m chart bars.
    candidates: list[tuple[int, Decimal, str]] = []

    pre_price = _parse_positive_decimal(meta.get("preMarketPrice"))
    if pre_price is not None:
        pre_time = meta.get("preMarketTime")
        candidates.append((pre_time if isinstance(pre_time, int) else 0, pre_price, "pre"))

    post_price = _parse_positive_decimal(meta.get("postMarketPrice"))
    if post_price is not None:
        post_time = meta.get("postMarketTime")
        candidates.append((post_time if isinstance(post_time, int) else 0, post_price, "post"))

    timestamps = result.get("timestamp")
    indicators = result.get("indicators")
    closes: list[Any] | None = None
    if isinstance(indicators, dict):
        quote_list = indicators.get("quote")
        if isinstance(quote_list, list) and quote_list and isinstance(quote_list[0], dict):
            raw_closes = quote_list[0].get("close")
            if isinstance(raw_closes, list):
                closes = raw_closes

    latest_bar_price: Decimal | None = None
    if isinstance(timestamps, list) and closes is not None:
        for idx in range(min(len(timestamps), len(closes)) - 1, -1, -1):
            ts = timestamps[idx]
            bar_price = _parse_positive_decimal(closes[idx])
            if isinstance(ts, int) and bar_price is not None:
                latest_bar_price = bar_price
                bar_session = _classify_session(ts, meta)
                if bar_session in ("pre", "post"):
                    candidates.append((ts, bar_price, bar_session))
                break

    # Pick the newest extended-hours price if it occurred after the regular market print.
    extended = [c for c in candidates if c[0] > regular_ts or regular_price is None]
    if extended:
        extended.sort(key=lambda item: item[0], reverse=True)
        _, price, session = extended[0]
        return Quote(
            market=market,
            symbol=symbol,
            name=name,
            price=price,
            currency=currency,
            quoted_at=quoted_at,
            session=session,
            regular_price=regular_price,
        )

    final_price = regular_price or latest_bar_price
    if final_price is None:
        return None
    return Quote(
        market=market,
        symbol=symbol,
        name=name,
        price=final_price,
        currency=currency,
        quoted_at=quoted_at,
        session="regular",
        regular_price=final_price,
    )


class YahooQuoteProvider:
    """Yahoo Finance v8 chart API: supports US pre-market and after-hours without API key."""

    BASE_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"
    MAX_CONCURRENCY = 6

    async def _fetch_one(
        self,
        client: httpx.AsyncClient,
        sem: asyncio.Semaphore,
        market: str,
        symbol: str,
        quoted_at: datetime,
    ) -> Quote | None:
        ticker = to_yahoo_symbol(market, symbol)
        url = self.BASE_URL.format(ticker=ticker)
        async with sem:
            try:
                response = await client.get(
                    url,
                    params={"interval": "1m", "range": "1d", "includePrePost": "true"},
                )
                response.raise_for_status()
                payload = response.json()
            except Exception as exc:  # noqa: BLE001 - provider errors handled per symbol
                logger.warning("Yahoo quote fetch failed for %s:%s: %s", market, symbol, exc)
                return None
        return parse_yahoo_chart_payload(market, symbol, payload, quoted_at=quoted_at)

    async def fetch(self, refs: list[tuple[str, str]]) -> dict[str, Quote]:
        from app.core.config import get_settings

        settings = get_settings()
        quoted_at = datetime.now(UTC)
        sem = asyncio.Semaphore(self.MAX_CONCURRENCY)
        async with httpx.AsyncClient(
            timeout=settings.quote_timeout_seconds,
            proxy=settings.quote_proxy_url,
            headers={
                "User-Agent": "Mozilla/5.0 (compatible; HomeAtlas/2C-2)",
                "Accept": "application/json",
            },
        ) as client:
            results = await asyncio.gather(
                *(
                    self._fetch_one(client, sem, market, symbol, quoted_at)
                    for market, symbol in refs
                )
            )
        quotes: dict[str, Quote] = {}
        for quote in results:
            if quote is not None:
                quotes[quote_key(quote.market, quote.symbol)] = quote
        return quotes


class HybridQuoteProvider:
    """US quotes via Yahoo (pre/post-market, fallback to Tencent); SH/SZ/HK via Tencent."""

    def __init__(self) -> None:
        self._tencent = TencentQuoteProvider()
        self._yahoo = YahooQuoteProvider()

    async def fetch(self, refs: list[tuple[str, str]]) -> dict[str, Quote]:
        us_refs = [ref for ref in refs if ref[0] == Market.US.value]
        other_refs = [ref for ref in refs if ref[0] != Market.US.value]

        quotes: dict[str, Quote] = {}

        tasks: list[Any] = []
        if other_refs:
            tasks.append(self._tencent.fetch(other_refs))
        if us_refs:
            tasks.append(self._yahoo.fetch(us_refs))

        if tasks:
            for batch in await asyncio.gather(*tasks):
                quotes.update(batch)

        missing_us = [ref for ref in us_refs if quote_key(*ref) not in quotes]
        if missing_us:
            try:
                fallback = await self._tencent.fetch(missing_us)
                quotes.update(fallback)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Tencent fallback failed for US quotes: %s", exc)

        return quotes
