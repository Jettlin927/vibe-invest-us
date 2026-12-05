import json
from pathlib import Path
from random import Random

from app.domain.financials import build_financials


def item(value, start, end, fp, filed="2026-11-20"):
    return dict(val=value, start=start, end=end, fp=fp, fy=2026, filed=filed, form="10-Q")


def values(*items, unit="USD"):
    return {"units": {unit: list(items)}}


def test_ytd_is_kept_separately_and_average_never_uses_differences():
    q1 = item(10, "2026-01-01", "2026-03-31", "Q1")
    q2 = item(15, "2026-04-01", "2026-06-30", "Q2")
    six_months = item(25, "2026-01-01", "2026-06-30", "Q2")
    nine_months = item(50, "2026-01-01", "2026-09-30", "Q3")
    gaap = {
        "NetCashProvidedByUsedInOperatingActivities": values(q1, q2, six_months, nine_months),
        "WeightedAverageNumberOfDilutedSharesOutstanding": values(
            {**q1, "val": 24_000_000_000}, {**six_months, "val": 23_947_000_000}, unit="shares",
        ),
    }
    result = build_financials("NVDA", gaap, "https://sec.example/NVDA")
    q3, q2, *_ = result["quarters"]
    assert q3["values"]["operating_cash_flow"]["value"] == 25
    assert q2["values"]["operating_cash_flow"]["value"] == 15
    assert q2["values"]["diluted_shares"]["status"] == "missing"
    rng = Random(59)
    for _ in range(10):
        for concept in gaap.values():
            for facts in concept["units"].values():
                rng.shuffle(facts)
        assert build_financials("NVDA", gaap, "https://sec.example/NVDA") == result


def test_missing_intermediate_ytd_cannot_be_used_to_guess_a_quarter():
    gaap = {"NetCashProvidedByUsedInOperatingActivities": values(
        item(12, "2026-01-01", "2026-03-31", "Q1"),
        item(62, "2026-01-01", "2026-09-30", "Q3"),
    )}
    result = build_financials("NVDA", gaap, "https://sec.example/NVDA")
    assert result["quarters"][0]["values"]["operating_cash_flow"]["status"] == "missing"
    assert any(gap["reason"] == "period_scope_ambiguous" for gap in result["gaps"])

def test_real_nvda_snapshot_has_discrete_cash_flow_positive_shares_and_fcf():
    path = Path(__file__).with_name("fixtures") / "nvda-2026-12-03.json"
    snapshot = json.loads(path.read_text(encoding="utf-8"))
    gaap = snapshot["companyfacts"]
    result = build_financials("NVDA", gaap, "https://data.sec.gov/api/xbrl/companyfacts/CIK0001045810.json")
    q3 = result["quarters"][0]
    assert q3["values"]["revenue"]["value"] == 96_221_000_000
    assert q3["values"]["operating_cash_flow"]["value"] == 74_421_000_000 - 50_344_000_000
    assert q3["values"]["diluted_shares"]["value"] == 24_285_000_000
    yoy = next(m for m in result["derived_metrics"] if m["period"] == q3["period"] and m["metric"] == "share_count_yoy")
    assert -0.05 < yoy["value"] < 0.05
    assert not any(flag["flag_type"] == "diluted_share_count_increase" for flag in result["quality_flags"])
    assert all(result["ttm"]["values"][metric]["status"] == "available" for metric in ("capex", "free_cash_flow", "fcf_margin"))
    assert q3["values"]["debt"]["value"] == 33_366_000_000
    assert len(snapshot["bars"]) == 60
    assert snapshot["technical"]["actualEnd"] == snapshot["bars"][-1]["date"]
    rng = Random(59)
    for _ in range(8):
        for concept in gaap.values():
            for records in concept["units"].values():
                rng.shuffle(records)
        assert build_financials("NVDA", gaap, result["sourceReference"]) == result


def test_freshness_only_flags_a_new_filing_period():
    from app.domain.financials import check_financial_freshness

    gaap = {"Revenues": values(item(30, "2026-04-01", "2026-06-30", "Q2"))}
    result = build_financials("NVDA", gaap, "https://sec.example/NVDA")
    check_financial_freshness(result, {"form": ["10-Q"], "reportDate": ["2026-06-30"], "filingDate": ["2026-08-01"]})
    assert not any(gap["reason"] == "stale_period" for gap in result["gaps"])
    check_financial_freshness(result, {"form": ["10-Q"], "reportDate": ["2026-09-30"], "filingDate": ["2026-11-01"]})
    assert result["gaps"][-1] == {
        "capability": "freshness", "reason": "stale_period", "category": "stale",
        "details": {"standardizedThrough": "2026-06-30", "reportedThrough": "2026-09-30",
                    "filingDate": "2026-11-01", "daysBehind": 92},
    }


def test_invalid_share_count_margin_and_coverage_stay_out_of_evidence():
    gaap = {
        "Revenues": values(item(10, "2026-01-01", "2026-03-31", "Q1")),
        "GrossProfit": values(item(13, "2026-01-01", "2026-03-31", "Q1")),
        "WeightedAverageNumberOfDilutedSharesOutstanding": values(
            item(-53_000_000, "2026-01-01", "2026-03-31", "Q1"), unit="shares",
        ),
    }
    report = build_financials("NVDA", gaap, "https://sec.example/NVDA")
    quarter = report["quarters"][0]["values"]
    assert quarter["diluted_shares"]["status"] == quarter["gross_margin"]["status"] == "missing"
    assert {gap["reason"] for gap in report["gaps"]} >= {"positive_shares", "margin_out_of_range"}
    assert all(fact["metric"] != "diluted_shares" for fact in report["reported_facts"])


def test_expected_ant_history_shortage_and_news_http_error_are_successful_gaps(monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import app

    class NewListingHistory:
        name = "fixture"

        def fetch_range(self, symbol, start, end):
            assert symbol == "ANT"
            return [{"date": end, "open": 20, "close": 20, "high": 21, "low": 19, "volume": 1000}]

    monkeypatch.setattr("app.service.financial_data.build_sources", lambda *_: [NewListingHistory()])
    client = TestClient(app, raise_server_exceptions=False)
    path = Path(__file__).with_name("fixtures") / "ant-net-2026-12-03.json"
    ant = json.loads(path.read_text(encoding="utf-8"))["ANT"]
    assert ant["oldError"] == "financial_data_fact_query_http_500"
    result = client.post("/v1/technical-evidence", params=ant["input"])
    assert result.status_code == 200
    assert result.json()["gaps"][0]["reason"] == "technical_history_insufficient"
    assert result.json()["gaps"][0]["category"] == "capability_missing"
    assert result.json()["facts"] == []

    candidate = {"id": "fixture:news", "type": "news", "value": {}, "source": "fixture",
                 "sourceReference": "https://example.com/news", "observedAt": "2026-12-03", "fetchedAt": "2026-12-03"}

    def blocked(*_args, **_kwargs):
        raise ValueError("news_document_http_status")

    monkeypatch.setattr("app.service.financial_data.read_limited_document", blocked)
    result = client.post("/v1/news-document", json={"candidate": candidate})
    assert result.status_code == 200
    assert result.json()["gaps"][0]["reason"] == "news_document_http_status"
    assert result.json()["sources"][0]["status"] == "failed"

    def crash(*_args, **_kwargs):
        raise RuntimeError("injected_fault")

    monkeypatch.setattr("app.service.financial_data.read_limited_document", crash)
    assert client.post("/v1/news-document", json={"candidate": candidate}).status_code == 500


def test_provider_circuit_skips_requests_during_cooldown(monkeypatch):
    from urllib.error import URLError
    import pytest
    from app.adapters import sources

    requests = []

    def unreachable(*args, **kwargs):
        requests.append(args)
        raise URLError("unreachable")

    monkeypatch.setattr(sources, "urlopen", unreachable)
    monkeypatch.setattr(sources, "_read_health", {})
    for _ in range(2):
        with pytest.raises(URLError):
            sources._read("https://source-health.example/news")
    with pytest.raises(sources.SourceCoolingDown):
        sources._read("https://source-health.example/history")
    assert len(requests) == 2
