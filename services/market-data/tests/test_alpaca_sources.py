from datetime import timezone

import pytest

from app.adapters.sources import AlpacaHistorySource, AlpacaNewsSource, AlpacaQuoteSource
from app.adapters.config import build_sources, load_source_config
from app.domain.models import DailyBar


def test_highest_success_rate_sources_are_first_by_default():
    config = load_source_config()

    assert [source.name for source in build_sources(config, "quote")][:2] == ["tencent", "sina"]
    assert [source.name for source in build_sources(config, "history")] == ["alpaca-sip"]
    assert [source.name for source in build_sources(config, "news")] == ["alpaca", "yahoo", "google-news"]


def test_alpaca_quote_uses_latest_trade_and_iex_by_default(monkeypatch):
    calls = []
    monkeypatch.delenv("ALPACA_DATA_FEED", raising=False)
    monkeypatch.setattr(AlpacaQuoteSource, "read", lambda self, path, params=None: (
        calls.append((path, params)) or {
            "symbol": "NVDA", "latestTrade": {"p": 181.42, "t": "2026-08-12T14:30:00Z"},
            "dailyBar": {"c": 181.42, "t": "2026-08-12T04:00:00Z"},
            "prevDailyBar": {"c": 180, "t": "2026-08-11T04:00:00Z"},
        }
    ))

    quote = AlpacaQuoteSource().fetch("NVDA")

    assert quote.price == 181.42
    assert quote.previous_close == 180
    assert quote.observed_at.tzinfo == timezone.utc
    assert calls == [("/v2/stocks/NVDA/snapshot", {"feed": "iex"})]
    assert "feed=iex" in quote.source_reference


def test_alpaca_quote_accepts_nanosecond_timestamp(monkeypatch):
    monkeypatch.setattr(AlpacaQuoteSource, "read", lambda self, path, params=None: {
        "symbol": "NVDA", "latestTrade": {"p": 181.42, "t": "2026-08-11T19:59:57.900326649Z"},
    })

    quote = AlpacaQuoteSource().fetch("NVDA")

    assert quote.observed_at.isoformat() == "2026-08-11T19:59:57.900326+00:00"
    assert quote.previous_close is None


def test_alpaca_premarket_uses_last_completed_daily_bar(monkeypatch):
    monkeypatch.setattr(AlpacaQuoteSource, "read", lambda self, path, params=None: {
        "symbol": "NVDA", "latestTrade": {"p": 181.42, "t": "2026-08-12T12:00:00Z"},
        "dailyBar": {"c": 180, "t": "2026-08-11T04:00:00Z"},
        "prevDailyBar": {"c": 175, "t": "2026-08-10T04:00:00Z"},
    })
    assert AlpacaQuoteSource().fetch("NVDA").previous_close == 180


def test_alpaca_credentials_are_only_sent_as_headers(monkeypatch):
    captured = {}
    monkeypatch.setenv("ALPACA_API_KEY", "key-id")
    monkeypatch.setenv("ALPACA_API_SECRET", "secret-key")

    def read(url, params=None, headers=None, timeout=15):
        captured.update(url=url, params=params, headers=headers, timeout=timeout)
        return b'{"symbol":"NVDA","latestTrade":{"p":181.42,"t":"2026-08-12T14:30:00Z"}}'

    monkeypatch.setattr("app.adapters.sources._read", read)
    quote = AlpacaQuoteSource(timeout=7).fetch("NVDA")

    assert captured["url"] == "https://data.alpaca.markets/v2/stocks/NVDA/snapshot"
    assert captured["params"] == {"feed": "iex"}
    assert captured["headers"] == {
        "APCA-API-KEY-ID": "key-id", "APCA-API-SECRET-KEY": "secret-key",
    }
    assert captured["timeout"] == 7
    assert "key-id" not in quote.source_reference
    assert "secret-key" not in quote.source_reference


def test_alpaca_history_follows_page_token_and_normalizes_daily_bars(monkeypatch):
    calls = []
    pages = iter([
        {"bars": [{"t": "2026-08-10T04:00:00Z", "o": 1, "h": 3, "l": 1, "c": 2, "v": 10}],
         "next_page_token": "page-2"},
        {"bars": [{"t": "2026-08-11T04:00:00Z", "o": 2, "h": 4, "l": 2, "c": 3, "v": 20}],
         "next_page_token": None},
    ])

    def read(_self, path, params=None):
        calls.append((path, dict(params)))
        return next(pages)

    monkeypatch.setattr(AlpacaHistorySource, "read", read)
    bars = AlpacaHistorySource().fetch("NVDA")

    assert [bar.date for bar in bars] == ["2026-08-10", "2026-08-11"]
    assert calls[0][1]["adjustment"] == "all"
    assert calls[0][1]["feed"] == "sip"
    assert calls[0][1]["sort"] == "asc"
    assert calls[1][1]["page_token"] == "page-2"


def test_alpaca_history_keeps_all_paginated_bars_for_252_day_structure(monkeypatch):
    provider_bars = [{
        "t": f"2025-01-{index + 1:02d}T04:00:00Z", "o": index + 1,
        "h": index + 2, "l": index, "c": index + 1.5, "v": 100 + index,
    } for index in range(20)]
    provider_bars.extend({
        "t": f"2025-{index // 28 + 2:02d}-{index % 28 + 1:02d}T04:00:00Z", "o": index + 21,
        "h": index + 22, "l": index + 20, "c": index + 21.5, "v": 120 + index,
    } for index in range(240))
    pages = iter([
        {"bars": provider_bars[:130], "next_page_token": "page-2"},
        {"bars": provider_bars[130:], "next_page_token": None},
    ])
    monkeypatch.setattr(AlpacaHistorySource, "read", lambda *_args, **_kwargs: next(pages))

    result = AlpacaHistorySource().fetch_range("NVDA", "2025-01-01", "2026-01-01")

    assert len(result) == 260


def test_alpaca_news_follows_page_token_and_maps_metadata(monkeypatch):
    calls = []
    pages = iter([
        {"news": [{
            "headline": "NVIDIA update", "source": "Benzinga",
            "created_at": "2026-08-12T10:00:00Z", "url": "https://example.com/1",
            "summary": "Summary", "symbols": ["NVDA"],
        }], "next_page_token": "page-2"},
        {"news": [{
            "headline": "Second update", "created_at": "2026-08-11T10:00:00Z",
            "url": "https://example.com/2", "symbols": ["NVDA"],
        }], "next_page_token": None},
    ])

    def read(_self, path, params=None):
        calls.append((path, dict(params)))
        return next(pages)

    monkeypatch.setattr(AlpacaNewsSource, "read", read)
    items = AlpacaNewsSource().fetch("NVDA")

    assert [item.title for item in items] == ["NVIDIA update", "Second update"]
    assert items[0].source == "Benzinga"
    assert items[1].summary == "Second update"
    assert calls[0][1]["include_content"] == "false"
    assert calls[1][1]["page_token"] == "page-2"


def test_alpaca_research_fetches_clean_provider_content_without_serializing_it(monkeypatch):
    def read(_self, path, params):
        assert path == "/v1beta1/news"
        assert params["include_content"] == "true"
        return {"news": [{
            "headline": "Reported event", "created_at": "2026-08-12T10:00:00Z",
            "source": "wire", "url": "https://example.com/event", "symbols": ["NVDA"],
            "content": "<p>Public event details</p><script>ignored()</script>",
        }]}

    monkeypatch.setattr(AlpacaNewsSource, "read", read)
    item = AlpacaNewsSource().fetch_with_content("NVDA")[0]
    assert item.provider_body == "Public event details"
    assert "provider_body" not in item.model_dump()


def test_alpaca_requires_both_credentials(monkeypatch):
    monkeypatch.delenv("ALPACA_API_KEY", raising=False)
    monkeypatch.delenv("ALPACA_API_SECRET", raising=False)

    with pytest.raises(RuntimeError, match="alpaca_credentials_missing"):
        AlpacaQuoteSource().fetch("NVDA")


def test_alpaca_feed_must_be_explicitly_supported(monkeypatch):
    monkeypatch.setenv("ALPACA_DATA_FEED", "unknown")

    with pytest.raises(ValueError, match="ALPACA_DATA_FEED_invalid"):
        AlpacaQuoteSource().fetch("NVDA")


def test_iex_after_hours_trade_and_matching_sip_official_close_are_distinct(monkeypatch):
    def read(_self, path, params=None):
        if path.endswith("/snapshot"):
            assert params == {"feed": "iex"}
            return {"symbol": "NVDA", "latestTrade": {
                "t": "2026-12-04T21:56:03.713014273Z", "p": 136.52, "c": ["@", "T"],
            }}
        assert path == "/v2/stocks/auctions" and params == {
            "symbols": "NVDA", "start": "2026-12-04", "end": "2026-12-04", "feed": "sip",
        }
        return {"auctions": {"NVDA": [{"d": "2026-12-04", "c": [
            {"c": "M", "p": 138.81, "t": "2026-12-04T21:00:00.636Z", "x": "Q"},
            {"c": "M", "p": 138.62, "t": "2026-12-04T21:00:01Z", "x": "P"},
        ]}]}}

    monkeypatch.setenv("ALPACA_DATA_FEED", "iex")
    monkeypatch.setattr(AlpacaQuoteSource, "read", read)
    monkeypatch.setattr(AlpacaHistorySource, "read", read)
    bar = DailyBar(date="2026-12-04", open=140.05, high=141.18, low=136.51, close=138.81, volume=346613232)
    trade = AlpacaQuoteSource().fetch("NVDA")
    close = AlpacaHistorySource().fetch_regular_close("NVDA", bar)
    assert (trade.market_session, trade.price) == ("after_hours", 136.52)
    assert (close.market_session, close.price) == ("regular_close", 138.81)
    with pytest.raises(ValueError, match="sip_regular_close_unconfirmed"):
        AlpacaHistorySource().fetch_regular_close("NVDA", bar.model_copy(update={"close": 140.00}))
