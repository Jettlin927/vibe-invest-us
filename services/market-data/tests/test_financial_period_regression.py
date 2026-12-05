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


def test_direct_quarter_survives_ytd_mismatch_and_records_both_values():
    first = {**item(176_000_000, "2015-01-26", "2015-04-26", "Q1", "2016-05-25"),
             "accn": "0001045810-16-000275"}
    ytd = {**item(250_000_000, "2015-01-26", "2015-07-26", "Q2", "2016-08-23"),
           "accn": "0001045810-16-000300"}
    quarter = {**ytd, "start": "2015-04-27", "val": 76_000_000}
    report = build_financials("NVDA", {"OperatingIncomeLoss": values(first, ytd, quarter)}, "https://sec.example/NVDA")
    assert report["quarters"][0]["values"]["operating_income"]["value"] == 76_000_000
    mismatch = next(gap for gap in report["gaps"] if gap["reason"] == "ytd_quarter_sum")
    assert mismatch["details"]["reportedValue"] == 76_000_000
    assert mismatch["details"]["derivedValue"] == 74_000_000


def test_related_quarter_inputs_survive_projection_and_out_of_window_warnings_do_not():
    old_ytd = item(55, "2015-01-01", "2015-09-30", "Q3", "2015-10-30")
    base = item(10, "2024-01-01", "2024-03-31", "Q1", "2024-04-25")
    ytd = item(30, "2024-01-01", "2024-06-30", "Q2", "2024-07-24")
    current = [
        {**item(40, f"{year}-{start}", f"{year}-{end}", f"Q{index}", f"{year}-12-31"),
         "frame": f"CY{year}Q{index}"}
        for year, dates in [
            (2024, [(3, "07-01", "09-30"), (4, "10-01", "12-31")]),
            (2025, [(1, "01-01", "03-31"), (2, "04-01", "06-30"), (3, "07-01", "09-30"), (4, "10-01", "12-31")]),
            (2026, [(1, "01-01", "03-31")]),
        ]
        for index, start, end in dates
    ]
    report = build_financials("NVDA", {
        "NetCashProvidedByUsedInOperatingActivities": values(old_ytd, base, ytd, *current),
    }, "https://sec.example/NVDA")
    assert report["quarters"][-1]["period"] == "CY2024Q2"
    cell = report["quarters"][-1]["values"]["operating_cash_flow"]
    assert cell["value"] == 20
    assert set(cell["input_fact_ids"]) <= {fact["fact_id"] for fact in report["reported_facts"]}
    assert not any(gap["details"]["period"].startswith("CY2015") for gap in report["gaps"])


def test_missing_quarter_does_not_mix_tags_or_use_later_comparison_values():
    latest = item(35, "2026-01-01", "2026-06-30", "Q2", "2026-08-01")
    older = item(11, "2026-01-01", "2026-03-31", "Q1", "2026-05-01")
    restated = {**older, "val": 10, "filed": "2026-09-01"}
    for gaap in (
        {"PaymentsToAcquireProductiveAssets": values(latest),
         "PaymentsToAcquirePropertyPlantAndEquipment": values(older)},
        {"PaymentsToAcquireProductiveAssets": values(latest, restated)},
    ):
        report = build_financials("NVDA", gaap, "https://sec.example/NVDA")
        assert report["quarters"][0]["values"]["capex"]["status"] == "missing"
        assert any(gap["reason"] == "period_scope_ambiguous" for gap in report["gaps"])


def test_ytd_uses_original_comparable_baseline_when_a_later_filing_exists():
    older = item(10, "2026-01-01", "2026-03-31", "Q1", "2026-05-01")
    later = {**older, "val": 11, "filed": "2026-09-01"}
    ytd = item(30, "2026-01-01", "2026-06-30", "Q2", "2026-08-01")
    report = build_financials("NVDA", {
        "NetCashProvidedByUsedInOperatingActivities": values(ytd, later, older),
    }, "https://sec.example/NVDA")
    quarter = report["quarters"][0]["values"]["operating_cash_flow"]
    assert quarter["value"] == 20
    raw = {fact["fact_id"]: fact["value"] for fact in report["reported_facts"]}
    assert [raw[identity] for identity in quarter["input_fact_ids"]] == [10, 30]


def test_nvda_8k_supplement_is_visible_in_context_and_overview_without_changing_ttm():
    from datetime import datetime, timezone
    from app.service.context import build_financial_context, financial_overview_facts

    snapshot = json.loads((Path(__file__).with_name("fixtures") / "nvda-2026-12-03.json").read_text(encoding="utf-8"))
    formal = build_financials("NVDA", snapshot["companyfacts"], "https://data.sec.gov/api/xbrl/companyfacts/CIK0001045810.json")
    now = datetime(2026, 12, 6, tzinfo=timezone.utc)

    class Source:
        name = "sec"
        def fetch(self, symbol):
            assert symbol == "NVDA"
            return formal

    overview, facts, _, _ = financial_overview_facts("NVDA", now, Source())
    supplement = next(f for f in facts if f.type == "supplemental_financial")
    assert overview["latestPeriod"] == "CY2026Q3"
    assert supplement.observedAt == "2026-10-25"
    assert supplement.value["formalThrough"] == "2026-07-26"
    assert supplement.value["period"] == "FY2027Q3" and supplement.value["audited"] is False
    assert supplement.value["filingStatus"] == "furnished"
    assert supplement.value["exhibit"] == "99.3" and "000104581026000088" in supplement.sourceReference
    rows = {m["metric"]: (m["value"], m["unit"]) for m in supplement.value["metrics"]}
    assert rows == {"revenue": (115_844_000_000, "USD"), "gross_profit": (86_676_000_000, "USD"),
                    "operating_income": (77_520_000_000, "USD"), "net_income": (65_287_000_000, "USD"),
                    "eps_diluted": (2.70, "USD/share")}
    assert formal["ttm"]["values"]["revenue"]["value"] == 302_969_000_000

    context = build_financial_context("NVDA", now, [], [], [], Source())
    assert next(f for f in context.facts if f.type == "supplemental_financial").id == supplement.id


def test_curated_supplement_respects_publication_and_formal_replacement():
    from datetime import datetime, timezone
    from app.adapters.sec_disclosures import nvda_supplemental_financials

    now = datetime(2026, 12, 6, tzinfo=timezone.utc)
    formal = {"quarters": [{"values": {"revenue": {"status": "available", "observed_at": "2026-10-25"}}}]}
    assert nvda_supplemental_financials("NVDA", now, formal) is None
    assert nvda_supplemental_financials("NET", now, None) is None
    assert nvda_supplemental_financials("NVDA", datetime(2026, 11, 16, tzinfo=timezone.utc), None) is None
    assert nvda_supplemental_financials("NVDA", now, None) is not None
