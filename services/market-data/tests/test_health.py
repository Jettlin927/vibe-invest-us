import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from email.message import Message
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import app
from app.adapters.sources import (
    _PinnedHTTPConnection, YahooValuationSource, _diagnose, configure_diagnostics, read_document_page,
    validate_document_url,
)
from app.domain.models import Quote
from datetime import datetime, timezone


def test_health_reports_financial_data_service_ready():
    response = TestClient(app).get("/health")

    assert response.status_code == 200
    assert response.json() == {
        "service": "financial-data",
        "status": "ok",
    }


def test_news_document_route_reads_company_events_and_snapshot_news(monkeypatch):
    from app.domain.models import NewsItem

    now = datetime(2026, 8, 12, tzinfo=timezone.utc)
    url = "https://example.com/company-event"

    class Source:
        name = "example-ir"

        def fetch(self, symbol):
            return [NewsItem(title=f"{symbol} event", source=self.name, published_at=now,
                             fetched_at=now, url=url, summary="Event headline", symbols=[symbol])]

    def read_document(reference, max_bytes, timeout):
        assert reference == url
        assert max_bytes == 65536
        return b"<p>Verified event details</p>", "text/html", False, reference

    monkeypatch.setattr("app.service.financial_data.build_sources", lambda *_: [Source()])
    monkeypatch.setattr("app.service.financial_data.read_limited_document", read_document)
    with TestClient(app) as client:
        response = client.post("/v1/company-events", params={"symbol": "NVDA"})
        assert response.status_code == 200
        event = response.json()["facts"][0]
        assert event["type"] == "company_event"
        snapshot_news = {**event, "id": "fact:snapshot-news", "type": "news", "evidenceLevel": None}
        for candidate in [event, snapshot_news]:
            document = client.post("/v1/news-document", json={"candidate": candidate})
            assert document.status_code == 200
            result = document.json()["facts"][0]
            assert result["evidenceLevel"] == "verified_news"
            assert result["value"]["candidateFactId"] == candidate["id"]
            assert "Verified event details" in document.json()["excerpt"]


def test_financial_data_runtime_disables_access_logs_that_can_include_tool_parameters():
    repository = Path(__file__).parents[3]
    dockerfile = (repository / "services/market-data/Dockerfile").read_text()
    package = json.loads((repository / "package.json").read_text())
    verifier = (repository / "scripts/verify-self-hosted.sh").read_text()

    assert '"--no-access-log"' in dockerfile
    assert "--no-access-log" in package["scripts"]["dev:data"]
    assert "ACCESS_LOG_SENTINEL" in verifier
    assert "docker compose logs --no-color financial-data analysis-api" in verifier


def test_financial_context_fetches_capabilities_concurrently(monkeypatch):
    from app.domain.models import DailyBar, NewsItem

    barrier = threading.Barrier(4, timeout=0.5)
    state = {"barrier_broken": False}
    now = datetime(2026, 8, 12, tzinfo=timezone.utc)

    class Source:
        def __init__(self, name, value):
            self.name = name
            self.value = value

        def fetch(self, _symbol):
            try:
                barrier.wait()
            except threading.BrokenBarrierError:
                state["barrier_broken"] = True
            return self.value

    sources = {
        "quote": [Source("quote", Quote(price=123.5, observed_at=now, source_reference="quote://NVDA"))],
        "history": [Source("history", [DailyBar(
            date="2026-08-11", open=1, high=2, low=1, close=1.5, volume=100,
        )])],
        "news": [Source("news", [NewsItem(
            title="NVDA update", source="test", published_at=now, fetched_at=now,
            url="https://example.com/nvda", summary="update", symbols=["NVDA"],
        )])],
        "fundamentals": [Source("fundamentals", {})],
        "valuation": [],
    }
    monkeypatch.setattr("app.service.financial_data.build_sources", lambda _config, capability: sources[capability])

    response = TestClient(app).post("/v1/financial-context", params={"symbol": "nvda"})

    assert response.status_code == 200
    assert state["barrier_broken"] is False
    assert response.json()["symbol"] == "NVDA"


def test_openapi_contract_matches_application():
    contract_path = Path(__file__).parents[3] / "contracts/market-data/openapi.json"
    contract = json.loads(contract_path.read_text())

    assert app.openapi() == contract


def test_technical_endpoints_publish_scope_and_pagination_contracts():
    schema = app.openapi()

    assert schema["paths"]["/v1/technical-evidence"]["post"]["operationId"] == "getTechnicalEvidence"
    assert schema["paths"]["/v1/price-window"]["post"]["operationId"] == "getPriceWindow"


def test_yahoo_valuation_preserves_each_metric_fact_date(monkeypatch):
    payload = {"timeseries": {"result": [{
        "meta": {"type": ["trailingDilutedEPS"]},
        "trailingDilutedEPS": [{
            "asOfDate": "2026-07-31", "reportedValue": {"raw": 4.2},
        }],
    }, {
        "meta": {"type": ["trailingEnterpriseValue"]},
        "trailingEnterpriseValue": [{
            "asOfDate": "2026-08-12", "reportedValue": {"raw": 500},
        }],
    }, {
        "meta": {"type": ["trailingPeRatio"]},
        "trailingPeRatio": [
            {"asOfDate": "2025-08-12", "reportedValue": {"raw": 24}},
            {"asOfDate": "2026-08-12", "reportedValue": {"raw": 28}},
        ],
    }]}}
    monkeypatch.setattr("app.adapters.sources._read", lambda *args, **kwargs: json.dumps(payload))

    metrics = YahooValuationSource()._metrics("NVDA")

    assert metrics["observedAt"] == {
        "dilutedEps": "2026-07-31", "enterpriseValue": "2026-08-12", "pe": "2026-08-12",
    }
    assert metrics["historicalPe"] == [
        {"value": 24, "observedAt": "2025-08-12"},
        {"value": 28, "observedAt": "2026-08-12"},
    ]


def test_yahoo_valuation_without_quote_uses_latest_input_fact_date(monkeypatch):
    source = YahooValuationSource()
    monkeypatch.setattr(source, "_metrics", lambda symbol: {
        "dilutedEps": 4, "pe": 28, "enterpriseValue": 500,
        "ebitda": 25, "revenue": 100,
        "observedAt": {"dilutedEps": "2026-07-31", "pe": "2026-08-12"},
    })

    result = source.fetch_with_market_price("NVDA", None, None)

    assert result.as_of == "2026-08-12"
    assert "marketPrice" not in result.input_observed_at
    assert result.input_observed_at["company.dilutedEps"] == "2026-07-31"
    assert result.input_observed_at["comparables.AMD.pe"] == "2026-08-12"


def test_financial_overview_hides_xbrl_mapping_and_returns_official_facts(monkeypatch):
    from app.domain.models import AtomicFact, FactQueryResult
    expected = FactQueryResult(facts=[AtomicFact(
        id="fact:NVDA:financial:revenue:2026-Q2", type="reported_financial",
        value={"metric": "revenue", "period": "2026-Q2", "value": 30_000_000_000, "currency": "USD"},
        observedAt="2026-07-31T00:00:00Z", fetchedAt="2026-08-13T00:00:00Z",
        source="sec", sourceReference="https://www.sec.gov/Archives/example", evidenceLevel="reported_financial",
    )])
    monkeypatch.setattr("app.service.financial_data.financial_overview_facts", lambda symbol, now, source: (
        {"symbol": symbol, "latestPeriod": "2026-Q2", "qualityFlags": []}, expected.facts, expected.sources, expected.gaps,
    ))

    response = TestClient(app).post("/v1/financial-overview", params={"symbol": "nvda"})

    assert response.status_code == 200
    payload = response.json()
    assert payload["overview"] == {"symbol": "NVDA", "latestPeriod": "2026-Q2", "qualityFlags": []}
    assert payload["facts"][0]["evidenceLevel"] == "reported_financial"
    assert all(key not in json.dumps(payload) for key in ["concept", "unit", "form", "frame"])


def test_financial_metric_series_http_returns_complete_pagination_metadata(monkeypatch):
    from app.domain.models import PaginatedFactResult
    monkeypatch.setattr("app.service.financial_data.financial_metric_series_result", lambda symbol, metric, cursor, source, now: (
        PaginatedFactResult(
            facts=[], returnedCount=0, totalCount=4, nextCursor=None, truncated=False,
        )
    ))

    response = TestClient(app).post("/v1/financial-metric-series", params={
        "symbol": "nvda", "metric": "revenue_yoy", "cursor": "2",
    })

    assert response.status_code == 200
    assert response.json() == {
        "facts": [], "sources": [], "eligibility": None, "gaps": [],
        "returnedCount": 0, "totalCount": 4, "nextCursor": None, "truncated": False,
    }


def test_valuation_evidence_http_returns_host_calculated_facts_and_method_states(monkeypatch):
    from app.domain.models import AtomicFact, ValuationEvidenceResult
    expected = ValuationEvidenceResult(
        symbol="NVDA", authorizedComparables=["AMD", "AVGO", "QCOM"],
        comparables=[{"symbol": "AMD", "pe": 28}],
        currentMultiples={"pe": 30}, historicalRanges={"pe": [18, 34]},
        methods={"dcf": {"status": "unavailable", "reason": "not_implemented"}},
        facts=[AtomicFact(
            id="fact:NVDA:deterministic-valuation:pe:abc", type="deterministic_valuation",
            value={"method": "pe", "inputs": ["fact:eps", "fact:price"],
                   "formula": "diluted_eps * adopted_comparable_pe", "unit": "USD/share",
                   "targetPrice": 112, "range": {"low": 80, "high": 128},
                   "asOf": "2026-08-12T14:30:00Z"},
            observedAt="2026-08-12T14:30:00Z", fetchedAt="2026-08-13T00:00:00Z",
            source="deterministic-calculation", sourceReference="source://valuation",
            evidenceLevel="deterministic_valuation",
        )],
    )
    monkeypatch.setattr("app.service.financial_data.valuation_evidence_result", lambda symbol, now, quote, source, fundamentals, history: expected)

    response = TestClient(app).post("/v1/valuation-evidence", params={"symbol": "nvda"})

    assert response.status_code == 200
    assert response.json()["symbol"] == "NVDA"
    assert response.json()["authorizedComparables"] == ["AMD", "AVGO", "QCOM"]
    assert response.json()["comparables"] == [{"symbol": "AMD", "pe": 28}]
    assert response.json()["facts"][0]["evidenceLevel"] == "deterministic_valuation"
    assert "targetPrice" not in response.json()["methods"]["dcf"]


def test_valuation_evidence_result_combines_input_and_method_facts_once():
    from app.service.context import valuation_evidence_result
    from app.domain.valuation import ValuationInput, calculate_valuation

    class ValuationSource:
        name = "test-valuation"

        def fetch_with_market_price(self, symbol, price, observed_at):
            return calculate_valuation(ValuationInput(
                symbol=symbol, industry="semiconductor", current_price=120,
                diluted_eps=4, enterprise_value=500, ebitda=25, revenue=100,
                comparables=[{"symbol": "AMD", "pe": 28, "evToEbitda": 18}],
                source="test-valuation", as_of="2026-08-12T14:30:00Z",
            ))

    result = valuation_evidence_result(
        "NVDA", datetime(2026, 8, 13, tzinfo=timezone.utc), [], ValuationSource(),
    )

    assert [fact.type for fact in result.facts] == [
        "valuation_inputs", "deterministic_valuation", "deterministic_valuation",
    ]


def test_filing_document_http_uses_sec_adapter_and_returns_bounded_page(monkeypatch):
    monkeypatch.setattr("app.service.financial_data.SecFilingSource.fetch", lambda self, symbol, filing_id: {
        "filingId": filing_id, "form": "10-Q", "filedAt": "2026-07-31",
        "sourceReference": "https://www.sec.gov/Archives/edgar/data/example.htm",
    })
    monkeypatch.setattr("app.service.financial_data.SecFilingSource.fetch_page", lambda self, filing, cursor: {
        **filing, "summary": "Revenue increased.", "contentHash": "a" * 64,
        "startByte": 0, "endByte": 127, "totalBytes": 400,
        "nextCursor": "128", "truncated": True,
    })

    response = TestClient(app).post("/v1/filing-document", params={
        "symbol": "nvda", "filing_id": "0001045810-26-000123",
    })

    assert response.status_code == 200
    payload = response.json()
    assert payload["returnedCount"] == 128
    assert payload["totalCount"] == 400
    assert payload["nextCursor"] == "128"
    assert payload["truncated"] is True
    assert payload["facts"][0]["evidenceLevel"] == "official_filing"
    assert payload["facts"][0]["value"]["contentHash"] == "a" * 64


def test_quote_batch_uses_fallback_without_exposing_provider_payload(monkeypatch):
    class FailedSource:
        name = "primary"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, _symbol):
            raise RuntimeError("down")

    class BackupSource:
        name = "backup"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, symbol):
            return Quote(
                price=123.5, previous_close=120,
                observed_at=datetime(2026, 8, 12, tzinfo=timezone.utc),
                source_reference=f"https://example.com/{symbol}",
            )

    monkeypatch.setitem(__import__("app.service.financial_data", fromlist=["source_config"]).source_config, "quote", [
        {"name": "primary", "enabled": True, "priority": 10},
        {"name": "backup", "enabled": True, "priority": 20},
    ])
    monkeypatch.setitem(__import__("app.adapters.config", fromlist=["SOURCE_CLASSES"]).SOURCE_CLASSES, "quote", {
        "primary": FailedSource, "backup": BackupSource,
    })
    response = TestClient(app).post("/v1/quotes", json=["nvda", "amd"])

    assert response.status_code == 200
    assert response.json()["quotes"][0] == {
        "symbol": "NVDA", "price": 123.5, "previous_close": 120,
        "observed_at": "2026-08-12T00:00:00Z", "source": "backup",
        "degraded": True,
        "sources": [
            {"source": "primary", "status": "failed", "error": "down", "item_count": 0},
            {"source": "backup", "status": "ok", "error": None, "item_count": 1},
        ],
    }


def test_quote_batch_refreshes_symbols_concurrently(monkeypatch):
    refresh_barrier = threading.Barrier(4, timeout=0.5)

    class QuoteSource:
        name = "quote"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, symbol):
            refresh_barrier.wait()
            return Quote(
                price=123.5,
                observed_at=datetime(2026, 8, 12, tzinfo=timezone.utc),
                source_reference=f"https://example.com/{symbol}",
            )

    monkeypatch.setitem(__import__("app.service.financial_data", fromlist=["source_config"]).source_config, "quote", [
        {"name": "quote", "enabled": True, "priority": 10},
    ])
    monkeypatch.setitem(__import__("app.adapters.config", fromlist=["SOURCE_CLASSES"]).SOURCE_CLASSES, "quote", {
        "quote": QuoteSource,
    })

    response = TestClient(app).post("/v1/quotes", json=["nvda", "amd", "msft", "aapl"])

    assert response.status_code == 200
    assert [quote["price"] for quote in response.json()["quotes"]] == [123.5] * 4


def test_quote_batch_stops_at_first_healthy_source_and_skips_backups(monkeypatch):
    calls = []

    class PrimarySource:
        name = "primary"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, symbol):
            calls.append("primary")
            return Quote(
                price=123.5,
                observed_at=datetime(2026, 8, 12, tzinfo=timezone.utc),
                source_reference=f"https://primary.example.com/{symbol}",
            )

    class BackupSource:
        name = "backup"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, symbol):
            calls.append("backup")
            return Quote(
                price=999,
                observed_at=datetime(2026, 8, 12, tzinfo=timezone.utc),
                source_reference=f"https://backup.example.com/{symbol}",
            )

    monkeypatch.setitem(__import__("app.service.financial_data", fromlist=["source_config"]).source_config, "quote", [
        {"name": "primary", "enabled": True, "priority": 10},
        {"name": "backup", "enabled": True, "priority": 20},
    ])
    monkeypatch.setitem(__import__("app.adapters.config", fromlist=["SOURCE_CLASSES"]).SOURCE_CLASSES, "quote", {
        "primary": PrimarySource,
        "backup": BackupSource,
    })

    response = TestClient(app).post("/v1/quotes", json=["nvda"])

    assert response.status_code == 200
    assert calls == ["primary"]
    assert response.json()["quotes"][0] == {
        "symbol": "NVDA", "price": 123.5, "previous_close": None,
        "observed_at": "2026-08-12T00:00:00Z", "source": "primary",
        "degraded": False,
        "sources": [
            {"source": "primary", "status": "ok", "error": None, "item_count": 1},
        ],
    }


def test_quote_batch_does_not_wait_for_a_slow_backup_source(monkeypatch):
    class PrimarySource:
        name = "primary"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, symbol):
            return Quote(
                price=123.5,
                observed_at=datetime(2026, 8, 12, tzinfo=timezone.utc),
                source_reference=f"https://primary.example.com/{symbol}",
            )

    class BackupSource:
        name = "backup"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, symbol):
            time.sleep(0.6)
            return Quote(
                price=999,
                observed_at=datetime(2026, 8, 12, tzinfo=timezone.utc),
                source_reference=f"https://backup.example.com/{symbol}",
            )

    monkeypatch.setitem(__import__("app.service.financial_data", fromlist=["source_config"]).source_config, "quote", [
        {"name": "primary", "enabled": True, "priority": 10},
        {"name": "backup", "enabled": True, "priority": 20},
    ])
    monkeypatch.setitem(__import__("app.adapters.config", fromlist=["SOURCE_CLASSES"]).SOURCE_CLASSES, "quote", {
        "primary": PrimarySource,
        "backup": BackupSource,
    })

    started = time.monotonic()
    response = TestClient(app).post("/v1/quotes", json=["nvda"])
    elapsed = time.monotonic() - started

    assert response.status_code == 200
    assert response.json()["quotes"][0]["source"] == "primary"
    assert response.json()["quotes"][0]["price"] == 123.5
    assert elapsed < 0.3, elapsed


def test_quote_attempt_timeout_is_capped_for_the_page_critical_path(monkeypatch):
    class AnySource:
        name = "any"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, _symbol):
            return None

    monkeypatch.setitem(__import__("app.service.financial_data", fromlist=["source_config"]).source_config, "quote", [
        {"name": "any", "enabled": True, "priority": 10, "timeout_seconds": 8},
    ])
    monkeypatch.setitem(__import__("app.adapters.config", fromlist=["SOURCE_CLASSES"]).SOURCE_CLASSES, "quote", {
        "any": AnySource,
    })

    assert [source.timeout for source in __import__("app.service.financial_data", fromlist=["_quote_sources"])._quote_sources()] == [2.0]


def test_quote_attempt_timeout_keeps_a_tighter_configured_budget(monkeypatch):
    class AnySource:
        name = "any"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, _symbol):
            return None

    monkeypatch.setitem(__import__("app.service.financial_data", fromlist=["source_config"]).source_config, "quote", [
        {"name": "any", "enabled": True, "priority": 10, "timeout_seconds": 1},
    ])
    monkeypatch.setitem(__import__("app.adapters.config", fromlist=["SOURCE_CLASSES"]).SOURCE_CLASSES, "quote", {
        "any": AnySource,
    })

    assert [source.timeout for source in __import__("app.service.financial_data", fromlist=["_quote_sources"])._quote_sources()] == [1.0]


def test_quote_batch_does_not_starve_small_requests_behind_large_batch(monkeypatch):
    first_wave_started = threading.Event()
    release_first_wave = threading.Event()
    hold_remaining = threading.Event()
    started_lock = threading.Lock()
    started_count = 0

    class QuoteSource:
        name = "quote"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, symbol):
            nonlocal started_count
            if symbol != "FAST":
                with started_lock:
                    started_count += 1
                    task_number = started_count
                    if started_count == 8:
                        first_wave_started.set()
                if task_number <= 8:
                    release_first_wave.wait(timeout=2)
                else:
                    hold_remaining.wait(timeout=2)
            return Quote(
                price=123.5,
                observed_at=datetime(2026, 8, 12, tzinfo=timezone.utc),
                source_reference=f"https://example.com/{symbol}",
            )

    monkeypatch.setitem(__import__("app.service.financial_data", fromlist=["source_config"]).source_config, "quote", [
        {"name": "quote", "enabled": True, "priority": 10},
    ])
    monkeypatch.setitem(__import__("app.adapters.config", fromlist=["SOURCE_CLASSES"]).SOURCE_CLASSES, "quote", {
        "quote": QuoteSource,
    })

    client = TestClient(app)
    with ThreadPoolExecutor(max_workers=5) as requests:
        large = [requests.submit(
            client.post, "/v1/quotes", json=[f"L{batch}-{index}" for index in range(100)],
        ) for batch in range(4)]
        assert first_wave_started.wait(timeout=1)
        small = requests.submit(client.post, "/v1/quotes", json=["FAST"])
        while not small.running():
            time.sleep(0.001)
        time.sleep(0.05)
        release_first_wave.set()
        try:
            assert small.result(timeout=0.5).json()["quotes"][0]["price"] == 123.5
        finally:
            hold_remaining.set()
        assert all(request.result(timeout=2).status_code == 200 for request in large)


def test_quote_batch_treats_empty_response_as_gap_and_falls_back(monkeypatch):
    class EmptySource:
        name = "primary"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, _symbol):
            return None

    class BackupSource:
        name = "backup"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, symbol):
            return Quote(
                price=123.5,
                observed_at=datetime(2026, 8, 12, tzinfo=timezone.utc),
                source_reference=f"https://example.com/{symbol}",
            )

    monkeypatch.setitem(__import__("app.service.financial_data", fromlist=["source_config"]).source_config, "quote", [
        {"name": "primary", "enabled": True, "priority": 10},
        {"name": "backup", "enabled": True, "priority": 20},
    ])
    monkeypatch.setitem(__import__("app.adapters.config", fromlist=["SOURCE_CLASSES"]).SOURCE_CLASSES, "quote", {
        "primary": EmptySource, "backup": BackupSource,
    })
    response = TestClient(app).post("/v1/quotes", json=["nvda"])

    assert response.status_code == 200
    assert response.json()["quotes"][0] == {
        "symbol": "NVDA", "price": 123.5, "previous_close": None,
        "observed_at": "2026-08-12T00:00:00Z", "source": "backup",
        "degraded": True,
        "sources": [
            {"source": "primary", "status": "empty", "error": None, "item_count": 0},
            {"source": "backup", "status": "ok", "error": None, "item_count": 1},
        ],
    }


def test_quote_batch_reports_gap_when_all_sources_empty(monkeypatch):
    class EmptySource:
        name = "primary"
        def __init__(self, timeout=15):
            self.timeout = timeout
        def fetch(self, _symbol):
            return None

    monkeypatch.setitem(__import__("app.service.financial_data", fromlist=["source_config"]).source_config, "quote", [
        {"name": "primary", "enabled": True, "priority": 10},
    ])
    monkeypatch.setitem(__import__("app.adapters.config", fromlist=["SOURCE_CLASSES"]).SOURCE_CLASSES, "quote", {
        "primary": EmptySource,
    })
    response = TestClient(app).post("/v1/quotes", json=["nvda"])

    assert response.status_code == 200
    assert response.json()["quotes"][0] == {
        "symbol": "NVDA", "price": None, "previous_close": None, "observed_at": None, "source": None,
        "degraded": False,
        "sources": [
            {"source": "primary", "status": "empty", "error": None, "item_count": 0},
        ],
    }


def test_diagnostic_sample_is_bounded_redacted_and_expires(tmp_path):
    configure_diagnostics(True, tmp_path, max_bytes=128, retention_hours=1)
    expired = tmp_path / "expired.sample"
    expired.write_text("old")
    old_time = time.time() - 7200
    __import__("os").utime(expired, (old_time, old_time))

    _diagnose("https://example.com", b'{"api_key":"secret-value","email":"me@example.com","data":"' + b"x" * 200 + b'"}')
    samples = list(tmp_path.glob("*.sample"))
    assert len(samples) == 1
    content = samples[0].read_text()
    assert "secret-value" not in content
    assert "me@example.com" not in content
    assert len(samples[0].read_bytes()) <= 128
    configure_diagnostics(False, tmp_path, max_bytes=128, retention_hours=1)


def test_diagnostic_samples_are_safe_during_concurrent_quote_refresh(tmp_path):
    configure_diagnostics(True, tmp_path, max_bytes=128, retention_hours=1)
    old_time = time.time() - 7200
    for index in range(100):
        expired = tmp_path / f"expired-{index}.sample"
        expired.write_text("old")
        __import__("os").utime(expired, (old_time, old_time))
    first_wave = threading.Barrier(8, timeout=1)

    def write_sample(index):
        if index < 8:
            first_wave.wait()
        _diagnose(f"https://example.com/{index}", b'{"price":123.5}')

    try:
        with ThreadPoolExecutor(max_workers=8) as executor:
            list(executor.map(write_sample, range(21)))
        assert len(list(tmp_path.glob("*.sample"))) == 21
    finally:
        configure_diagnostics(False, tmp_path, max_bytes=128, retention_hours=1)


def test_document_url_rejects_non_http_and_non_public_addresses(monkeypatch):
    monkeypatch.setattr("app.adapters.sources.socket.getaddrinfo", lambda host, port, type=0: [
        (2, 1, 6, "", ("127.0.0.1", port)),
    ])
    for url in [
        "file:///etc/passwd", "http://127.0.0.1/",
        "http://169.254.169.254/latest/meta-data", "https://user:password@example.com/",
    ]:
        try:
            validate_document_url(url)
        except ValueError as error:
            assert str(error) == "news_document_url_not_public"
        else:
            raise AssertionError(f"unsafe_url_accepted:{url}")


def test_document_url_normalizes_public_http_address(monkeypatch):
    monkeypatch.setattr("app.adapters.sources.socket.getaddrinfo", lambda host, port, type=0: [
        (2, 1, 6, "", ("93.184.216.34", port)),
    ])
    assert validate_document_url("HTTPS://Example.COM:443/news#fragment") == "https://example.com/news"


def test_document_connection_uses_the_prevalidated_ip_without_resolving_hostname(monkeypatch):
    connected = []
    sentinel = object()
    monkeypatch.setattr("app.adapters.sources.socket.create_connection", lambda address, *args: (
        connected.append(address) or sentinel
    ))
    connection = _PinnedHTTPConnection("example.com", "93.184.216.34", 80, 1)
    connection.connect()
    assert connection.sock is sentinel
    assert connected == [("93.184.216.34", 80)]


def test_document_redirect_revalidates_every_hop_and_sends_no_cookie_or_credentials(monkeypatch):
    resolved = []
    requests = []
    responses = []

    class RedirectResponse:
        status = 302
        headers = Message()
        headers["Location"] = "https://second.example/final"

    class FinalResponse:
        status = 200
        headers = Message()
        headers["Content-Type"] = "text/plain"
        headers["Content-Length"] = "5"

        def read(self, _limit):
            return b"hello"

    responses.extend([RedirectResponse(), FinalResponse()])

    def resolve(url):
        resolved.append(url)
        host = "first.example" if len(resolved) == 1 else "second.example"
        return url, ["93.184.216.34"], 443, host

    class Connection:
        def __init__(self, hostname, pinned_ip, port, timeout):
            self.hostname = hostname
            self.timeout = timeout

        def request(self, method, path, headers):
            requests.append((self.hostname, self.timeout, method, path, headers))

        def getresponse(self):
            return responses.pop(0)

        def close(self):
            pass

    monkeypatch.setattr("app.adapters.sources._resolve_document_addresses", resolve)
    monkeypatch.setattr("app.adapters.sources._PinnedHTTPSConnection", Connection)

    page = read_document_page("https://first.example/start", 0, 64, timeout=7)

    assert resolved == ["https://first.example/start", "https://second.example/final"]
    assert [request[:4] for request in requests] == [
        ("first.example", 7, "GET", "/start"),
        ("second.example", 7, "GET", "/final"),
    ]
    for request in requests:
        headers = {key.lower(): value for key, value in request[4].items()}
        assert "cookie" not in headers
        assert "authorization" not in headers
    assert page["sourceReference"] == "https://second.example/final"


def test_document_page_sends_byte_range_and_uses_provider_total(monkeypatch):
    requests = []

    class Response:
        status = 206
        headers = Message()
        headers["Content-Type"] = "text/html"
        headers["Content-Range"] = "bytes 65536-65540/200000"
        def read(self, _limit):
            return b"abcde"

    class Connection:
        def __init__(self, *args):
            pass
        def request(self, method, path, headers):
            requests.append((method, path, headers))
        def getresponse(self):
            return Response()
        def close(self):
            pass

    monkeypatch.setattr("app.adapters.sources._resolve_document_addresses", lambda url: (
        url, ["93.184.216.34"], 443, "example.com",
    ))
    monkeypatch.setattr("app.adapters.sources._PinnedHTTPSConnection", Connection)

    page = read_document_page("https://example.com/filing", 65536, 65536)

    assert requests[0][2]["Range"] == "bytes=65536-131071"
    assert page["startByte"] == 65536
    assert page["endByte"] == 65540
    assert page["totalBytes"] == 200000
    assert page["nextCursor"] == "65541"
    assert page["truncated"] is True


def test_document_page_rejects_cursor_beyond_full_body(monkeypatch):
    class Response:
        status = 200
        headers = Message()
        headers["Content-Type"] = "text/html"
        def read(self, _limit):
            return b"abcde"

    class Connection:
        def __init__(self, *args):
            pass
        def request(self, method, path, headers):
            pass
        def getresponse(self):
            return Response()
        def close(self):
            pass

    monkeypatch.setattr("app.adapters.sources._resolve_document_addresses", lambda url: (
        url, ["93.184.216.34"], 443, "example.com",
    ))
    monkeypatch.setattr("app.adapters.sources._PinnedHTTPSConnection", Connection)

    try:
        read_document_page("https://example.com/filing", 65536, 65536)
    except ValueError as error:
        assert str(error) == "document_cursor_invalid"
    else:
        raise AssertionError("cursor_beyond_body_accepted")


def test_document_page_slices_full_body_when_provider_ignores_range(monkeypatch):
    body = b"x" * 100000

    class Response:
        status = 200
        headers = Message()
        headers["Content-Type"] = "text/html"
        def read(self, limit):
            return body

    class Connection:
        def __init__(self, *args):
            pass
        def request(self, method, path, headers):
            pass
        def getresponse(self):
            return Response()
        def close(self):
            pass

    monkeypatch.setattr("app.adapters.sources._resolve_document_addresses", lambda url: (
        url, ["93.184.216.34"], 443, "example.com",
    ))
    monkeypatch.setattr("app.adapters.sources._PinnedHTTPSConnection", Connection)

    page = read_document_page("https://example.com/filing", 65536, 65536)

    assert page["payload"] == b"x" * (100000 - 65536)
    assert page["startByte"] == 65536
    assert page["endByte"] == 99999
    assert page["totalBytes"] == 100000
    assert page["nextCursor"] is None
    assert page["truncated"] is False

def test_document_page_falls_back_to_next_pinned_ip_on_edge_rejection(monkeypatch):
    attempts = []

    class ForbiddenResponse:
        status = 403
        headers = Message()

        def read(self, _limit):
            return b""

    class OkResponse:
        status = 200
        headers = Message()
        headers["Content-Type"] = "text/html"
        headers["Content-Length"] = "5"

        def read(self, _limit):
            return b"hello"

    responses = [ForbiddenResponse(), OkResponse()]

    class Connection:
        def __init__(self, hostname, pinned_ip, port, timeout):
            self.pinned_ip = pinned_ip

        def request(self, method, path, headers):
            attempts.append(self.pinned_ip)

        def getresponse(self):
            return responses.pop(0)

        def close(self):
            pass

    monkeypatch.setattr("app.adapters.sources._resolve_document_addresses", lambda url: (
        url, ["203.0.113.10", "93.184.216.34"], 443, "example.com",
    ))
    monkeypatch.setattr("app.adapters.sources._PinnedHTTPSConnection", Connection)

    page = read_document_page("https://example.com/doc", 0, 64)

    assert attempts == ["203.0.113.10", "93.184.216.34"]
    assert page["payload"] == b"hello"


def test_document_page_raises_after_all_pinned_ips_rejected(monkeypatch):
    class ForbiddenResponse:
        status = 403
        headers = Message()

        def read(self, _limit):
            return b""

    class Connection:
        def __init__(self, *args):
            pass

        def request(self, method, path, headers):
            pass

        def getresponse(self):
            return ForbiddenResponse()

        def close(self):
            pass

    monkeypatch.setattr("app.adapters.sources._resolve_document_addresses", lambda url: (
        url, ["203.0.113.10", "198.51.100.20"], 443, "example.com",
    ))
    monkeypatch.setattr("app.adapters.sources._PinnedHTTPSConnection", Connection)

    try:
        read_document_page("https://example.com/doc", 0, 64)
    except ValueError as error:
        assert str(error) == "news_document_http_status"
    else:
        raise AssertionError("all_ips_rejected_accepted")


def test_html_to_text_strips_script_and_style_noise():
    from app.adapters.sources import html_to_text
    payload = (
        b"<html><head><style>body { color: red; }</style></head>"
        b"<body><script>window.finNeoPageStart = Date.now();</script>"
        b"<h1>Guidance</h1><p>Management raised guidance.</p></body></html>"
    )
    assert html_to_text(payload) == "Guidance Management raised guidance."


def test_html_to_text_drops_unclosed_script_at_truncation_boundary():
    from app.adapters.sources import html_to_text
    payload = (
        b"<p>Real article lead.</p>"
        b"<script>(function(){var tracker = 'unclosed because of byte cap';"
    )
    assert html_to_text(payload) == "Real article lead."
