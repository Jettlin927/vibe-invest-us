import json
import math
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from hashlib import sha256
from typing import Any, Iterable, List, Optional, Union
from urllib.parse import urlsplit

from app.adapters.sec_disclosures import nvda_supplemental_financials
from app.adapters.sources import SourceCoolingDown
from app.domain.indicators import calculate_indicators
from app.domain.models import (
    CapabilityResult,
    AtomicFact,
    DailyBar,
    DataGap,
    FinancialContext,
    NewsItem,
    Quote,
    SourceObservation,
    SourceStatus,
    PaginatedFactResult,
    FilingDocumentResult,
    ValuationEvidenceResult,
    TechnicalEvidenceResult,
    TechnicalEvidenceGap,
    TechnicalWindowStructure,
    TechnicalVolatility,
    TechnicalDrawdown,
    TechnicalVolumePrice,
    TechnicalKeyLevels,
    PriceWindowResult,
)
from app.domain.valuation import COMPARABLES, ValuationResult, valuation_evidence


_FINANCIAL_CONTEXT_EXECUTOR = ThreadPoolExecutor(
    max_workers=8, thread_name_prefix="financial-context",
)


def build_financial_context(
    symbol: str,
    now: datetime,
    quote_sources: Iterable[Any],
    history_sources: Iterable[Any],
    news_sources: Iterable[Any],
    fundamentals_source: Optional[Any],
    valuation_source: Optional[Any] = None,
) -> FinancialContext:
    normalized_symbol = symbol.upper()
    history_sources = list(history_sources)
    quote_future = _FINANCIAL_CONTEXT_EXECUTOR.submit(
        _first_available, list(quote_sources), normalized_symbol,
    )
    history_future = _FINANCIAL_CONTEXT_EXECUTOR.submit(
        _first_available_history_range, history_sources, normalized_symbol,
        (now - timedelta(days=550)).date().isoformat(), now.date().isoformat(), 252,
    )
    news_future = _FINANCIAL_CONTEXT_EXECUTOR.submit(
        _collect_news, list(news_sources), normalized_symbol, now,
    )
    fundamentals_future = _FINANCIAL_CONTEXT_EXECUTOR.submit(
        _first_available,
        [] if fundamentals_source is None else [fundamentals_source], normalized_symbol,
    )

    quote = quote_future.result()
    valuation_future = None
    if valuation_source is not None:
        quote_value = quote.value if isinstance(quote.value, Quote) else None
        valuation_future = _FINANCIAL_CONTEXT_EXECUTOR.submit(
            _fetch_valuation, valuation_source, normalized_symbol, quote_value,
        )

    history = history_future.result()
    news = news_future.result()
    fundamentals = fundamentals_future.result()
    if valuation_future is None:
        valuation = None
        valuation_sources = []
        valuation_gap = DataGap(capability="valuation", reason="source_disabled")
    else:
        valuation, valuation_sources, valuation_gap = valuation_future.result()
    fallback_valuation = None
    if valuation is None or not getattr(valuation, "current_multiples", {}):
        fallback_valuation = _fallback_valuation_evidence(
            normalized_symbol, now, quote, fundamentals, valuation_sources, history.value or [],
        )
        if fallback_valuation.currentMultiples:
            valuation = ValuationResult(
                symbol=normalized_symbol, industry=fallback_valuation.industry or "unsupported",
                comparable_symbols=fallback_valuation.authorizedComparables, comparables=[],
                methods={name: method.model_dump(exclude_none=True)
                         for name, method in fallback_valuation.methods.items()}, historical_ranges=fallback_valuation.historicalRanges,
                current_multiples=fallback_valuation.currentMultiples, inputs=fallback_valuation.inputs, input_observed_at={},
                source="deterministic-calculation", as_of=quote.value.observed_at.isoformat(),
            )
            valuation_sources = fallback_valuation.sources
            valuation_gap = None
        else:
            fallback_valuation = None
    gaps = []
    for capability, result in (("quote", quote), ("history", history), ("news", news), ("fundamentals", fundamentals)):
        if result.value is None and not result.items:
            gaps.append(DataGap(capability=capability, reason="all_sources_unavailable", category="source_unavailable"
                                if any(source.status in {"failed", "unavailable"} for source in result.sources)
                                else "capability_missing"))
    if isinstance(fundamentals.value, dict):
        gaps.extend(DataGap(**gap) for gap in fundamentals.value.get("gaps", []))
    if valuation_gap:
        gaps.append(valuation_gap)
    if fallback_valuation is not None:
        gaps.extend(fallback_valuation.gaps)

    history_bars = history.value
    indicators = None
    if isinstance(history_bars, list) and len(history_bars) >= 20:
        indicators = calculate_indicators([bar if isinstance(bar, DailyBar) else DailyBar(**bar) for bar in history_bars])

    facts = _atomic_facts(normalized_symbol, now, quote, history, news, fundamentals)
    close_source = next((source for source in history_sources if source.name == history.adopted_source
                         and hasattr(source, "fetch_regular_close")), None)
    if close_source is not None and history_bars:
        try:
            bar = history_bars[-1]
            close = _accepted_quote(close_source.fetch_regular_close(normalized_symbol, bar))
            facts.append(_quote_fact(normalized_symbol, now, close_source.name, close, "regular_close"))
        except Exception as error:
            gaps.append(DataGap(capability="regular_close", reason=_safe_error(error),
                                category="source_unavailable", details={"source": close_source.name}))
    if indicators is not None:
        facts.append(AtomicFact(
            id=f"fact:{normalized_symbol}:indicators:{now.isoformat()}", type="indicators",
            value=indicators.model_dump(), observedAt=history.value[-1].date,
            fetchedAt=now.isoformat(), source="deterministic-calculation",
            sourceReference="internal://indicators",
        ))
    if fallback_valuation is not None:
        existing_ids = {fact.id for fact in facts}
        facts.extend(fact for fact in fallback_valuation.facts if fact.id not in existing_ids)
    elif valuation is not None:
        facts.append(AtomicFact(
            id=f"fact:{normalized_symbol}:valuation:{now.isoformat()}", type="valuation",
            value=valuation.model_dump(), observedAt=valuation.as_of or now.isoformat(), fetchedAt=now.isoformat(),
            source=valuation.source, sourceReference="https://finance.yahoo.com/",
        ))
    return FinancialContext(
        symbol=normalized_symbol, fetched_at=now, quote=quote, history=history, news=news,
        fundamentals=fundamentals, indicators=indicators, valuation=valuation,
        valuation_sources=valuation_sources, facts=facts, gaps=gaps,
    )


def financial_overview_facts(symbol: str, now: datetime, fundamentals_source: Optional[Any]):
    normalized_symbol = symbol.strip().upper()
    result = _first_available(
        [] if fundamentals_source is None else [fundamentals_source], normalized_symbol,
    )
    facts: List[AtomicFact] = []
    if isinstance(result.value, dict):
        _append_financial_facts(facts, normalized_symbol, now, result)
    value = result.value if isinstance(result.value, dict) else {}
    supplement = nvda_supplemental_financials(normalized_symbol, now, value)
    if supplement:
        facts.append(supplement)
    periods = [*value.get("quarters", []), *value.get("annuals", [])]
    overview = {
        "symbol": normalized_symbol,
        "latestPeriod": periods[0].get("period") if periods else None,
        "qualityFlags": [
            {key: flag.get(key) for key in ("flag_type", "severity", "period")}
            for flag in value.get("quality_flags", [])
        ],
    }
    gaps = [DataGap(**gap) for gap in value.get("gaps", [])]
    if not isinstance(result.value, dict):
        gaps.append(DataGap(
            capability="fundamentals",
            reason="source_unavailable" if any(source.status in {"failed", "unavailable"} for source in result.sources)
            else "capability_missing",
        ))
    return overview, facts, result.sources, gaps


def financial_metric_series(symbol: str, metric: str, cursor: Optional[str],
                            normalized: Any, now: datetime, page_size: int = 20) -> PaginatedFactResult:
    normalized_symbol = symbol.strip().upper()
    try:
        offset = int(cursor or "0")
    except ValueError as error:
        raise ValueError("financial_metric_cursor_invalid") from error
    if offset < 0 or page_size < 1:
        raise ValueError("financial_metric_cursor_invalid")
    records = [
        record for record in normalized.get("derived_metrics", [])
        if record.get("metric") == metric
    ] if isinstance(normalized, dict) else []
    page = records[offset:offset + page_size]
    facts = [AtomicFact(
        id=record["fact_id"], type="derived_financial_metric",
        value={
            "classification": "derived", "metric": record["metric"],
            "scope": record["scope"], "period": record["period"], "value": record["value"],
            "inputFactIds": record.get("input_fact_ids", []),
        },
        observedAt=record["period"], fetchedAt=now.isoformat(),
        source="deterministic-calculation",
        sourceReference=normalized.get("sourceReference", "https://www.sec.gov/"),
        evidenceLevel="deterministic_financial_metric",
    ) for record in page]
    next_offset = offset + len(page)
    return PaginatedFactResult(
        facts=facts, returnedCount=len(facts), totalCount=len(records),
        nextCursor=str(next_offset) if next_offset < len(records) else None,
        truncated=next_offset < len(records),
    )


def financial_metric_series_result(symbol: str, metric: str, cursor: Optional[str],
                                   fundamentals_source: Optional[Any], now: datetime) -> PaginatedFactResult:
    if fundamentals_source is None:
        raise ValueError("fundamentals_source_unavailable")
    normalized = fundamentals_source.fetch(symbol.strip().upper())
    return financial_metric_series(symbol, metric, cursor, normalized, now)


def valuation_evidence_result(symbol: str, now: datetime, quote_sources: Iterable[Any],
                              valuation_source: Optional[Any],
                              fundamentals_source: Optional[Any] = None,
                              history_sources: Iterable[Any] = ()) -> ValuationEvidenceResult:
    normalized_symbol = symbol.strip().upper()
    quote_future = _FINANCIAL_CONTEXT_EXECUTOR.submit(_first_available, quote_sources, normalized_symbol)
    fundamentals_future = _FINANCIAL_CONTEXT_EXECUTOR.submit(
        _first_available, [fundamentals_source] if fundamentals_source is not None else [], normalized_symbol,
    )
    history_future = _FINANCIAL_CONTEXT_EXECUTOR.submit(
        _first_available_history_range, history_sources, normalized_symbol,
        (now - timedelta(days=550)).date().isoformat(), now.date().isoformat(), 252,
    )
    quote = quote_future.result()
    quote_value = quote.value if isinstance(quote.value, Quote) else None
    result, sources, _ = _fetch_valuation(valuation_source, normalized_symbol, quote_value) \
        if valuation_source is not None else (None, [], None)
    if result is None or not result.current_multiples:
        history = history_future.result()
        fallback = _fallback_valuation_evidence(
            normalized_symbol, now, quote, fundamentals_future.result(), [*sources, *history.sources], history.value or [],
        )
        if result is None or fallback.currentMultiples:
            return fallback
    snapshot_value = {
        "symbol": result.symbol, "industry": result.industry,
        "authorizedComparables": result.comparable_symbols,
        "comparables": result.comparables,
        "inputs": result.inputs,
        "inputObservedAt": result.input_observed_at,
        "currentMultiples": result.current_multiples,
        "historicalRanges": result.historical_ranges,
        "methods": {name: value.model_dump(exclude_none=True) for name, value in result.methods.items()},
        "asOf": result.as_of,
    }
    fingerprint = sha256(json.dumps(
        snapshot_value, sort_keys=True, separators=(",", ":"),
    ).encode()).hexdigest()[:16]
    snapshot = AtomicFact(
        id=f"fact:{normalized_symbol}:valuation-inputs:{fingerprint}",
        type="valuation_inputs", value=snapshot_value,
        observedAt=max(result.input_observed_at.values(), default=result.as_of or now.isoformat()),
        fetchedAt=now.isoformat(),
        source=result.source, sourceReference="https://finance.yahoo.com/",
        evidenceLevel="verified_valuation_input",
    )
    evidence = valuation_evidence(result, now, [snapshot.id])
    method_facts = evidence.pop("facts")
    return ValuationEvidenceResult(
        **evidence, industry=result.industry, inputs=result.inputs, facts=[snapshot, *method_facts],
        sources=[SourceStatus(source=result.source, status="ok", item_count=len(method_facts))],
    )


def _fallback_valuation_evidence(symbol, now, quote, fundamentals, sources, history=()):
    """仅以已验证的行情市值和 SEC TTM 计算当前倍数，不生成目标价。"""
    market = quote.value if isinstance(quote.value, Quote) else None
    financials = fundamentals.value if isinstance(fundamentals.value, dict) else {}
    ttm = financials.get("ttm", {})
    cells = ttm.get("values", {}) if ttm.get("status") == "available" else {}
    facts = []
    if financials:
        _append_financial_facts(facts, symbol, now, fundamentals)
    by_id = {fact.id: fact for fact in facts}
    selected = {}
    multiples = {}
    industry, peers = COMPARABLES.get(symbol, ("unsupported", []))
    inputs = {}
    gaps = [DataGap(capability="valuation", reason="source_unavailable", category="source_unavailable")
            for source in sources if source.source == "yahoo-timeseries" and source.status in {"failed", "unavailable"}]
    historical = _historical_pe(financials.get("quarters", []), history)
    sensitivity = {}
    methods = {
        "relative": {"status": "unavailable", "reason": "missing_comparables_and_historical_anchor"},
        "evToRevenue": {"status": "unavailable", "reason": "missing_enterprise_value"},
    }
    if market:
        market_value = {
            "symbol": symbol, "inputs": {"currentPrice": market.price, "marketCap": market.market_cap},
            "inputObservedAt": {"marketPrice": market.observed_at.isoformat()},
            "currency": "USD",
        }
        fingerprint = sha256(json.dumps(market_value, sort_keys=True).encode()).hexdigest()[:16]
        market_fact = AtomicFact(
            id=f"fact:{symbol}:valuation-market:{quote.adopted_source}:{market.observed_at.isoformat()}:{fingerprint}",
            type="valuation_inputs", value=market_value,
            observedAt=market.observed_at.isoformat(), fetchedAt=now.isoformat(),
            source=quote.adopted_source, sourceReference=market.source_reference,
            evidenceLevel="verified_valuation_input",
        )
        latest = next(iter(financials.get("quarters", [])), {}).get("values", {})
        cash, debt, shares = (latest.get(name, {}) for name in ("cash", "debt", "diluted_shares"))
        market_cap = market.market_cap
        market_cap_ids = []
        if market_cap is None and shares.get("status") == "available":
            market_cap = market.price * shares["value"]
            market_cap_ids = [shares["fact_id"]]
        enterprise = None
        enterprise_ids = []
        if market_cap is not None and cash.get("status") == debt.get("status") == "available":
            enterprise = market_cap + debt["value"] - cash["value"]
            enterprise_ids = [debt["fact_id"], cash["fact_id"], *market_cap_ids]
            inputs["enterpriseValue"] = enterprise
        income, amortization = (cells.get(name, {}) for name in ("operating_income", "depreciation_amortization"))
        ebitda = None
        if income.get("status") == amortization.get("status") == "available":
            ebitda = income["value"] + amortization["value"]
        candidates = [
            ("ps", market_cap, cells.get("revenue", {}).get("value"), [cells.get("revenue", {}).get("fact_id"), *market_cap_ids], "market_cap_usd / ttm_revenue_usd"),
            ("pe", market.price, cells.get("eps_diluted", {}).get("value"), [cells.get("eps_diluted", {}).get("fact_id")], "price_usd / ttm_diluted_eps_usd"),
            ("evToRevenue", enterprise, cells.get("revenue", {}).get("value"), [cells.get("revenue", {}).get("fact_id"), *enterprise_ids], "enterprise_value_usd / ttm_revenue_usd"),
            ("evToEbitda", enterprise, ebitda, [income.get("fact_id"), amortization.get("fact_id"), *enterprise_ids], "enterprise_value_usd / ttm_ebitda_usd"),
        ]
        for method, numerator, denominator, input_ids, formula in candidates:
            if denominator is None or numerator is None:
                methods[method] = {"status": "unavailable", "reason": "missing_current_multiple_inputs"}
                continue
            if denominator <= 0 or numerator <= 0:
                methods[method] = {"status": "unavailable", "reason": "non_positive_earnings" if method == "pe" else "non_positive_inputs"}
                gaps.append(DataGap(capability="valuation", reason="method_not_applicable",
                                    category="method_not_applicable", details={"method": method}))
                continue
            # 拒绝无法闭合的财务引用；递归保留 TTM -> 季度 -> 原始披露的完整依赖。
            pending, dependencies = list(input_ids), {}
            while pending:
                fact_id = pending.pop()
                if fact_id in dependencies:
                    continue
                fact = by_id.get(fact_id)
                if fact is None:
                    break
                dependencies[fact_id] = fact
                pending.extend(fact.value.get("inputFactIds", []))
            else:
                multiple = round(numerator / denominator, 4)
                sensitivity[method] = [round(multiple * 0.8, 4), round(multiple * 1.2, 4)]
                value = {
                    "method": method, "multiple": multiple, "formula": formula, "unit": "multiple",
                    "sensitivityRange": sensitivity[method],
                    "inputFactIds": [market_fact.id, *input_ids],
                    "financialPeriod": ttm.get("through_period"),
                }
                digest = sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:16]
                fact = AtomicFact(
                    id=f"fact:{symbol}:current-multiple:{method}:{digest}", type="valuation_multiple", value=value,
                    observedAt=market.observed_at.isoformat(), fetchedAt=now.isoformat(),
                    source="deterministic-calculation", sourceReference=financials["sourceReference"],
                    evidenceLevel="verified_valuation",
                )
                selected.update(dependencies)
                selected[market_fact.id] = market_fact
                selected[fact.id] = fact
                multiples[method] = multiple
                methods[method] = {"status": "unavailable", "reason": "no_verified_target_price_anchor"}
                continue
            methods[method] = {"status": "unavailable", "reason": "missing_financial_input_evidence"}
    return ValuationEvidenceResult(
        symbol=symbol, industry=industry, inputs=inputs, authorizedComparables=peers, comparables=[],
        currentMultiples=multiples, historicalRanges={"pe": historical} if historical else {},
        sensitivityRanges=sensitivity, methods=methods, facts=list(selected.values()),
        sources=[*sources, *quote.sources, *fundamentals.sources],
        gaps=[*gaps, DataGap(capability="valuation_methods" if multiples else "valuation",
                     reason="current_multiples_only" if multiples else "missing_fallback_inputs",
                     category="capability_missing")],
    )


def _historical_pe(quarters, history):
    bars = [bar if isinstance(bar, DailyBar) else DailyBar(**bar) for bar in history]
    multiples = []
    for index in range(len(quarters) - 3):
        window = quarters[index:index + 4]
        cells = [period["values"].get("eps_diluted", {}) for period in window]
        if any(cell.get("status") != "available" or not cell.get("filed_at") for cell in cells):
            continue
        ends = [period["observed_at"] for period in window]
        if any(not 70 <= (datetime.fromisoformat(new) - datetime.fromisoformat(old)).days <= 115
               for new, old in zip(ends, ends[1:])):
            continue
        last_filed = max(cell["filed_at"] for cell in cells)
        eps = sum(cell["value"] for cell in cells)
        close = next((bar.close for bar in bars if 0 <= (
            datetime.fromisoformat(bar.date) - datetime.fromisoformat(last_filed)
        ).days <= 7), None)
        if close and eps > 0:
            multiples.append(round(close / eps, 4))
    return [min(multiples), max(multiples)] if multiples else []


def filing_document_page(symbol: str, filing_id: str, cursor: Optional[str],
                         filing: Any, now: datetime) -> FilingDocumentResult:
    normalized_symbol = symbol.strip().upper()
    if not isinstance(filing, dict) or filing.get("filingId") != filing_id:
        raise ValueError("filing_not_found")
    source_reference = str(filing.get("sourceReference", ""))
    if not source_reference.startswith("https://www.sec.gov/") \
            and not source_reference.startswith("https://sec.gov/"):
        raise ValueError("filing_source_not_official")
    offset = int(cursor or "0")
    if offset < 0 or filing.get("startByte") != offset:
        raise ValueError("filing_cursor_invalid")
    end_byte = int(filing.get("endByte", offset - 1))
    total_bytes = filing.get("totalBytes")
    summary = str(filing.get("summary", ""))[:500]
    passages = [part[:500] for part in filing.get("passages", []) if isinstance(part, str)][:132]
    content_hash = str(filing.get("contentHash", ""))
    if not summary or not re.fullmatch(r"[a-f0-9]{64}", content_hash):
        raise ValueError("filing_page_not_qualifiable")
    page = [{
        "startByte": offset, "endByte": end_byte,
        "summary": summary, "contentHash": content_hash,
    }]
    fact = AtomicFact(
        id=(f"fact:{normalized_symbol}:filing:{filing_id}:bytes:{offset}-{end_byte}:"
            f"{content_hash[:16]}" + (":text-v2" if passages else "")), type="filing_document",
        value={
            "symbol": normalized_symbol, "filingId": filing_id,
            "form": filing.get("form"), "filedAt": filing.get("filedAt"),
            "startByte": offset, "endByte": end_byte,
            "summary": summary, "contentHash": content_hash,
            **({"passages": passages} if passages else {}),
        },
        observedAt=str(filing.get("filedAt") or now.isoformat()), fetchedAt=now.isoformat(),
        source="sec", sourceReference=source_reference, evidenceLevel="official_filing",
    )
    return FilingDocumentResult(
        facts=[fact], items=page, returnedCount=max(0, end_byte - offset + 1),
        totalCount=total_bytes if isinstance(total_bytes, int) else max(0, end_byte + 1),
        nextCursor=filing.get("nextCursor"), truncated=bool(filing.get("truncated")),
    )
def search_news_facts(keyword: str, now: datetime, news_sources: Iterable[Any],
                      include_eligibility: bool = False, qualified_urls=None):
    normalized_keyword = " ".join(keyword.strip().split())

    def fetch(source):
        try:
            return source.name, source.fetch(normalized_keyword) or [], None
        except Exception as error:
            return source.name, [], _safe_error(error)

    statuses, collected, source_items = [], [], []
    for name, items, error in _FINANCIAL_CONTEXT_EXECUTOR.map(fetch, news_sources):
        statuses.append(SourceStatus(
            source=name, status=("unavailable" if error == "source_cooldown" else "failed") if error else "ok" if items else "empty",
            error=error, item_count=len(items),
        ))
        collected.extend(items)
        source_items.append((name, items, "unavailable" if error else None))
    facts, seen = [], set()
    for candidate in sorted(collected, key=lambda item: item.published_at, reverse=True):
        item = candidate if isinstance(candidate, NewsItem) else NewsItem(**candidate)
        key = " ".join(item.title.lower().split())
        if key in seen:
            continue
        seen.add(key)
        facts.append(AtomicFact(
            id=f"fact:news-search:{sha256(normalized_keyword.lower().encode()).hexdigest()[:12]}:{item.published_at.isoformat()}:{sha256(item.url.encode()).hexdigest()[:16]}",
            type="news", value={"keyword": normalized_keyword, "title": item.title, "summary": item.summary, "url": item.url},
            observedAt=item.published_at.isoformat(), fetchedAt=now.isoformat(),
            source=item.source, sourceReference=item.url,
            evidenceLevel="title_only",
        ))
    if not include_eligibility:
        return facts[:30], statuses
    if len(source_items) != 3:
        eligibility = {"eligible": False, "normalizedQuery": normalized_keyword, "reasons": [
            {"source": name, "reason": error or ("empty" if not items else "title_only")}
            for name, items, error in source_items
        ]}
        return facts[:30], statuses, eligibility
    query_terms = {term.lower() for term in normalized_keyword.split() if len(term) > 1}
    qualified_urls = set(qualified_urls or [])
    reasons = []
    for name, items, error in source_items:
        if error:
            reason = error
        elif not items:
            reason = "empty"
        elif any(getattr(item, "url", None) in qualified_urls for item in items):
            reason = "qualified"
        else:
            relevant = any(query_terms & set((item.title + " " + item.summary).lower().split()) for item in items)
            reason = "title_only" if relevant else "irrelevant"
        reasons.append({"source": name, "reason": reason})
    eligibility = {
        "eligible": all(item["reason"] in {"unavailable", "empty", "irrelevant", "title_only"} for item in reasons),
        "normalizedQuery": normalized_keyword, "reasons": reasons,
    }
    return facts[:30], statuses, eligibility


def read_news_document_fact(candidate: AtomicFact, now: datetime, reader, max_bytes: int = 65536):
    read_result = reader(candidate.sourceReference, max_bytes)
    payload, content_type = read_result[:2]
    truncated = bool(read_result[2]) if len(read_result) > 2 else False
    final_url = read_result[3] if len(read_result) > 3 else candidate.sourceReference
    bounded = bytes(payload[:max_bytes])
    text = re.sub(r"<[^>]+>", " ", bounded.decode("utf-8", errors="replace"))
    excerpt = " ".join(text.split())[:max_bytes]
    return AtomicFact(
        id=f"fact:news-document:{sha256(candidate.id.encode()).hexdigest()[:16]}:{sha256(bounded).hexdigest()[:16]}",
        type="news_document",
        value={
            "candidateFactId": candidate.id,
            "url": final_url,
            "summary": excerpt[:500],
            "contentHash": sha256(bounded).hexdigest(),
            "metadata": {
                "contentType": content_type, "excerptBytes": len(excerpt.encode()),
                "truncated": truncated,
            },
        },
        observedAt=candidate.observedAt,
        fetchedAt=now.isoformat(),
        source=candidate.source,
        sourceReference=final_url,
        evidenceLevel="verified_news",
    )


def company_event_facts(symbol: str, now: datetime, news_sources: Iterable[Any]):
    normalized_symbol = symbol.strip().upper()
    news_facts, statuses = search_news_facts(normalized_symbol, now, news_sources)
    facts = [fact.model_copy(update={
        "id": fact.id.replace("fact:news-search:", "fact:company-event:"),
        "type": "company_event",
        "value": {
            "symbol": normalized_symbol,
            "title": fact.value["title"], "summary": fact.value["summary"],
            "url": fact.value["url"],
        },
    }) for fact in news_facts]
    return facts, statuses


def official_company_event_facts(symbol: str, now: datetime, source: Any):
    normalized_symbol = symbol.strip().upper()
    try:
        events = source.list_events(normalized_symbol) if hasattr(source, "list_events") \
            else source.fetch(normalized_symbol)
        facts = [AtomicFact(
            id=f"fact:{normalized_symbol}:official-event:{event['filingId']}",
            type="company_event",
            value={
                "symbol": normalized_symbol, "filingId": event["filingId"],
                "form": event["form"], "filedAt": event["filedAt"],
                "eventType": event["eventType"],
            },
            observedAt=event["filedAt"], fetchedAt=now.isoformat(), source=source.name,
            sourceReference=event["sourceReference"], evidenceLevel="official_company_event",
        ) for event in events[:20]]
        return facts, [SourceStatus(
            source=source.name, status="ok" if facts else "empty", item_count=len(facts),
        )]
    except Exception as error:
        return [], [SourceStatus(
            source=source.name, status="unavailable" if isinstance(error, SourceCoolingDown) else "failed", error=_safe_error(error), item_count=0,
        )]


def web_search_lead_facts(query: str, now: datetime, searcher):
    normalized_query = " ".join(query.strip().split())
    if not normalized_query or len(normalized_query) > 500:
        raise ValueError("web_search_query_invalid")
    facts = []
    for item in searcher(normalized_query)[:10]:
        parsed = urlsplit(item["url"])
        if parsed.scheme.lower() not in {"http", "https"} or not parsed.hostname:
            continue
        facts.append(AtomicFact(
            id=f"fact:web-search-lead:{sha256(normalized_query.lower().encode()).hexdigest()[:12]}:{sha256(item['url'].encode()).hexdigest()[:16]}",
            type="web_search_lead",
            value={"query": normalized_query, "title": item["title"], "summary": item["summary"], "url": item["url"]},
            observedAt=now.isoformat(), fetchedAt=now.isoformat(), source="bing-web-search",
            sourceReference=item["url"], evidenceLevel="lead",
        ))
    return facts


def technical_indicator_facts(symbol: str, start_date: str, end_date: str, now: datetime, history_sources: Iterable[Any]):
    normalized_symbol = symbol.strip().upper()
    history = _first_available_history_range(history_sources, normalized_symbol, start_date, end_date)
    bars = [
        bar if isinstance(bar, DailyBar) else DailyBar(**bar)
        for bar in (history.value or [])
        if start_date <= (bar.date if isinstance(bar, DailyBar) else bar["date"]) <= end_date
    ]
    if len(bars) < 20:
        return [], history.sources
    indicators = calculate_indicators(bars)
    fingerprint = sha256("|".join(f"{bar.date}:{bar.close}:{bar.volume}" for bar in bars).encode()).hexdigest()[:16]
    source = history.adopted_source or "unknown"
    fact = AtomicFact(
        id=f"fact:{normalized_symbol}:technical-indicators:{start_date}:{end_date}:{fingerprint}",
        type="indicators",
        value={
            **indicators.model_dump(), "symbol": normalized_symbol,
            "startDate": start_date, "endDate": end_date, "barCount": len(bars),
        },
        observedAt=bars[-1].date, fetchedAt=now.isoformat(), source="deterministic-calculation",
        sourceReference=f"source://{source}/{normalized_symbol}/history?start={start_date}&end={end_date}",
    )
    return [fact], history.sources


def technical_evidence_result(symbol: str, start_date: str, end_date: str, now: datetime,
                              history_sources: Iterable[Any]) -> Union[TechnicalEvidenceResult, TechnicalEvidenceGap]:
    normalized_symbol = symbol.strip().upper()
    history = _first_available_history_range(history_sources, normalized_symbol, start_date, end_date, 252)
    bars = sorted([
        bar if isinstance(bar, DailyBar) else DailyBar(**bar)
        for bar in (history.value or [])
    ], key=lambda bar: bar.date)
    if len(bars) < 20:
        failed = not bars and any(source.status in {"failed", "unavailable"} for source in history.sources)
        return TechnicalEvidenceGap(
            symbol=normalized_symbol, facts=[], sources=history.sources, totalBarCount=len(bars),
            actualStart=bars[0].date if bars else None, actualEnd=bars[-1].date if bars else None,
            gaps=[DataGap(capability="technical_evidence", reason="technical_history_insufficient",
                          category="source_unavailable" if failed else "capability_missing")],
        )
    indicators = calculate_indicators(bars)
    structures = {}
    directions = []
    for size in (20, 60, 120, 252):
        key = f"{size}d"
        if len(bars) < size:
            structures[key] = TechnicalWindowStructure(
                status="unavailable", barCount=len(bars), reason="insufficient_history",
            )
            continue
        window = bars[-size:]
        change = round(window[-1].close / window[0].close - 1, 4)
        directions.append((key, change))
        structures[key] = TechnicalWindowStructure(
            status="available", barCount=size, returnPct=change,
            high=max(bar.high for bar in window), low=min(bar.low for bar in window),
        )
    conflicts = [
        f"{left}_vs_{right}"
        for index, (left, left_change) in enumerate(directions)
        for right, right_change in directions[index + 1:]
        if left_change * right_change < 0
    ]
    support = min(bar.low for bar in bars[-20:])
    resistance = max(bar.high for bar in bars[-20:])
    value = {
        "symbol": normalized_symbol, "actualStart": bars[0].date, "actualEnd": bars[-1].date,
        "totalBarCount": len(bars),
        "structures": {key: item.model_dump(exclude_none=True) for key, item in structures.items()},
        "indicators": indicators.model_dump(),
        "volatility": {"annualized": indicators.annualized_volatility},
        "drawdown": {"maximum": indicators.max_drawdown},
        "volumePrice": {"volumeRatio5To20": indicators.volume_ratio_5_to_20},
        "keyLevels": {"support": support, "resistance": resistance},
        "conflicts": conflicts,
    }
    fingerprint = sha256(json.dumps([history.adopted_source, value], sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:16]
    fact = AtomicFact(
        id=f"fact:{normalized_symbol}:technical-evidence:{fingerprint}",
        type="technical_evidence", value=value, observedAt=bars[-1].date,
        fetchedAt=now.isoformat(), source="deterministic-calculation",
        sourceReference=f"source://{history.adopted_source or 'unknown'}/{normalized_symbol}/history",
        evidenceLevel="deterministic_technical",
    )
    return TechnicalEvidenceResult(
        symbol=normalized_symbol, actualStart=bars[0].date, actualEnd=bars[-1].date,
        totalBarCount=len(bars), structures=structures, indicators=indicators,
        volatility=TechnicalVolatility(annualized=indicators.annualized_volatility),
        drawdown=TechnicalDrawdown(maximum=indicators.max_drawdown),
        volumePrice=TechnicalVolumePrice(volumeRatio5To20=indicators.volume_ratio_5_to_20),
        keyLevels=TechnicalKeyLevels(support=support, resistance=resistance),
        conflicts=conflicts, facts=[fact], sources=history.sources,
    )


def price_window_result(symbol: str, start_date: str, end_date: str, cursor: Optional[str],
                        page_size: int, now: datetime,
                        history_sources: Iterable[Any]) -> PriceWindowResult:
    normalized_symbol = symbol.strip().upper()
    if page_size < 1 or page_size > 100:
        raise ValueError("price_window_page_size_invalid")
    try:
        offset = int(cursor or "0")
    except ValueError as error:
        raise ValueError("price_window_cursor_invalid") from error
    if offset < 0:
        raise ValueError("price_window_cursor_invalid")
    history = _first_available_history_range(history_sources, normalized_symbol, start_date, end_date)
    bars = sorted([
        bar if isinstance(bar, DailyBar) else DailyBar(**bar)
        for bar in (history.value or [])
    ], key=lambda bar: bar.date)
    if not bars:
        raise ValueError("price_window_empty")
    sampling = "weekly" if len(bars) > 120 else "daily"
    sampled = _weekly_bars(bars) if sampling == "weekly" else bars
    page = sampled[offset:offset + page_size]
    source = history.adopted_source or "unknown"
    facts = [AtomicFact(
        id=f"fact:{normalized_symbol}:price-window:{source}:{sampling}:{bar.date}",
        type="price_window_bar", value=bar.model_dump(), observedAt=bar.date,
        fetchedAt=now.isoformat(), source=source,
        sourceReference=f"source://{source}/{normalized_symbol}/history",
        evidenceLevel="market_observation",
    ) for bar in page]
    next_offset = offset + len(page)
    return PriceWindowResult(
        symbol=normalized_symbol, actualStart=bars[0].date, actualEnd=bars[-1].date,
        totalBarCount=len(bars), sampling=sampling, facts=facts, sources=history.sources,
        returnedCount=len(facts), totalCount=len(sampled),
        nextCursor=str(next_offset) if next_offset < len(sampled) else None,
        truncated=next_offset < len(sampled),
    )


def _weekly_bars(bars: List[DailyBar]) -> List[DailyBar]:
    weeks = []
    current_key = None
    current = []
    for bar in bars:
        calendar = datetime.fromisoformat(bar.date).isocalendar()
        key = (calendar.year, calendar.week)
        if current and key != current_key:
            weeks.append(_aggregate_week(current))
            current = []
        current_key = key
        current.append(bar)
    if current:
        weeks.append(_aggregate_week(current))
    return weeks


def _aggregate_week(bars: List[DailyBar]) -> DailyBar:
    return DailyBar(
        date=bars[-1].date, open=bars[0].open,
        high=max(bar.high for bar in bars), low=min(bar.low for bar in bars),
        close=bars[-1].close, volume=sum(bar.volume for bar in bars),
    )


def _first_available_history_range(sources: Iterable[Any], symbol: str, start_date: str, end_date: str,
                                   minimum_bars: int = 0):
    statuses, observations, adopted, value = [], [], None, None
    adopted_score = None
    for source in sources:
        try:
            candidate = source.fetch_range(symbol, start_date, end_date) if hasattr(source, "fetch_range") else [
                bar for bar in source.fetch(symbol)
                if start_date <= (bar.date if isinstance(bar, DailyBar) else bar["date"]) <= end_date
            ]
            if minimum_bars:
                normalized = [bar if isinstance(bar, DailyBar) else DailyBar(**bar) for bar in candidate]
                if any(not all(math.isfinite(number) and number > 0 for number in (bar.open, bar.high, bar.low, bar.close))
                       or not math.isfinite(bar.volume) or bar.volume < 0
                       or bar.low > min(bar.open, bar.close) or bar.high < max(bar.open, bar.close)
                       for bar in normalized):
                    raise ValueError("invalid_history_bar")
                candidate = sorted({bar.date: bar for bar in normalized
                                    if start_date <= bar.date <= end_date}.values(), key=lambda bar: bar.date)
            if not candidate:
                statuses.append(SourceStatus(source=source.name, status="empty", item_count=0))
                continue
            statuses.append(SourceStatus(source=source.name, status="ok", item_count=len(candidate)))
            observations.append(SourceObservation(source=source.name, value=candidate))
            score = (candidate[-1].date, min(len(candidate), minimum_bars)) if minimum_bars else None
            if adopted is None or (score is not None and score > adopted_score):
                adopted, value = source.name, candidate
                adopted_score = score
        except Exception as error:
            statuses.append(SourceStatus(source=source.name, status="unavailable" if isinstance(error, SourceCoolingDown) else "failed", error=_safe_error(error), item_count=0))
    return CapabilityResult(
        value=value, adopted_source=adopted, degraded=bool(adopted and statuses[0].status != "ok"),
        sources=statuses, observations=observations,
    )


def _atomic_facts(symbol, now, quote, history, news, fundamentals):
    facts = []
    for observation in quote.observations:
        value = observation.value if isinstance(observation.value, Quote) else Quote(**observation.value)
        facts.append(_quote_fact(symbol, now, observation.source, value))
    for observation in history.observations:
        if not isinstance(observation.value, list):
            continue
        for value in observation.value:
            bar = value if isinstance(value, DailyBar) else DailyBar(**value)
            facts.append(AtomicFact(
                id=f"fact:{symbol}:daily-bar:{observation.source}:{bar.date}",
                type="daily_bar", value=bar.model_dump(), observedAt=bar.date,
                fetchedAt=now.isoformat(), source=observation.source,
                sourceReference=f"source://{observation.source}/{symbol}/history",
            ))
    for item in news.items:
        news_item = item if isinstance(item, NewsItem) else NewsItem(**item)
        candidate = AtomicFact(
            id=f"fact:{symbol}:news:{news_item.source}:{news_item.published_at.isoformat()}:{sha256(news_item.url.encode()).hexdigest()[:16]}",
            type="news", value={"title": news_item.title, "summary": news_item.summary, "url": news_item.url},
            observedAt=news_item.published_at.isoformat(), fetchedAt=news_item.fetched_at.isoformat(),
            source=news_item.source, sourceReference=news_item.url, evidenceLevel="title_only",
        )
        facts.append(candidate)
        if news_item.provider_body:
            body = news_item.provider_body.encode("utf-8")
            facts.append(read_news_document_fact(
                candidate, now, lambda _url, limit: (body[:limit], "text/plain", len(body) > limit, news_item.url),
            ))
    formal = fundamentals.value if isinstance(fundamentals.value, dict) else None
    if formal is not None:
        _append_financial_facts(facts, symbol, now, fundamentals)
    supplement = nvda_supplemental_financials(symbol, now, formal)
    if supplement:
        facts.append(supplement)
    return facts


def _append_financial_facts(facts, symbol, now, fundamentals):
    value = fundamentals.value
    source = fundamentals.adopted_source or "sec"
    source_reference = value.get("sourceReference", "https://www.sec.gov/")
    reported_fact_ids = set()
    for reported in value.get("reported_facts", []):
        facts.append(AtomicFact(
            id=reported["fact_id"], type="reported_financial",
            value={
                "classification": "reported", "metric": reported["metric"],
                "scope": reported["scope"], "period": reported["period"], "value": reported["value"],
            },
            observedAt=reported.get("observed_at") or reported["period"], fetchedAt=now.isoformat(),
            source=source, sourceReference=source_reference, evidenceLevel="reported_financial",
        ))
        reported_fact_ids.add(reported["fact_id"])
    emitted_fact_ids = set(reported_fact_ids)
    for period in [*value.get("quarters", []), *value.get("annuals", [])]:
        for metric, cell in period.get("values", {}).items():
            if cell.get("status") != "available" or not cell.get("fact_id") or cell["fact_id"] in reported_fact_ids:
                continue
            facts.append(AtomicFact(
                id=cell["fact_id"], type="derived_financial_metric",
                value={
                    "classification": "derived", "metric": metric, "period": period["period"],
                    "value": cell["value"], "inputFactIds": cell.get("input_fact_ids", []),
                },
                observedAt=cell.get("observed_at") or period.get("observed_at") or now.isoformat(),
                fetchedAt=now.isoformat(), source="deterministic-calculation", sourceReference=source_reference,
                evidenceLevel="deterministic_financial_metric",
            ))
            emitted_fact_ids.add(cell["fact_id"])
    for metric in value.get("derived_metrics", []):
        if metric["fact_id"] in emitted_fact_ids:
            continue
        facts.append(AtomicFact(
            id=metric["fact_id"], type="derived_financial_metric",
            value={
                "classification": "derived", "metric": metric["metric"], "scope": metric["scope"],
                "period": metric["period"], "value": metric["value"],
                "inputFactIds": metric["input_fact_ids"],
            },
            observedAt=metric["period"], fetchedAt=now.isoformat(), source="deterministic-calculation",
            sourceReference=source_reference, evidenceLevel="deterministic_financial_metric",
        ))
        emitted_fact_ids.add(metric["fact_id"])
    for flag in value.get("quality_flags", []):
        facts.append(AtomicFact(
            id=flag["fact_id"], type="financial_quality_flag",
            value={
                "classification": "derived", "flagType": flag["flag_type"], "severity": flag["severity"],
                "period": flag["period"], "evidenceFactIds": flag["evidence_fact_ids"],
            },
            observedAt=flag["period"], fetchedAt=now.isoformat(), source="deterministic-calculation",
            sourceReference=source_reference, evidenceLevel="deterministic_financial_metric",
        ))

    # Preserve the four original annual fact types for stored-report and UI compatibility.
    latest_annual = next(iter(value.get("annuals", [])), None)
    legacy_fields = {
        "eps_diluted": "dilutedEps", "revenue": "revenue",
        "net_income": "netIncome", "operating_cash_flow": "operatingCashFlow",
    }
    if latest_annual:
        for metric, fact_type in legacy_fields.items():
            cell = latest_annual.get("values", {}).get(metric, {})
            if cell.get("status") == "available":
                facts.append(AtomicFact(
                    id=f"fact:{symbol}:fundamental:{fact_type}:{cell.get('observed_at')}", type=fact_type,
                    value=cell["value"], observedAt=cell.get("observed_at") or latest_annual["period"],
                    fetchedAt=now.isoformat(), source=source, sourceReference=source_reference,
                ))


def _first_available(sources: Iterable[Any], symbol: str) -> CapabilityResult:
    return _capability_result([_fetch_source(source, symbol) for source in sources])


def _fetch_valuation(source, symbol: str, quote: Optional[Quote]):
    try:
        if hasattr(source, "fetch_with_market_price"):
            value = source.fetch_with_market_price(
                symbol,
                quote.price if quote else None,
                quote.observed_at.isoformat() if quote else None,
            )
        else:
            value = source.fetch(symbol)
        return value, [SourceStatus(source=source.name, status="ok", item_count=1)], None
    except Exception as error:
        return None, [SourceStatus(
            source=source.name, status="unavailable" if isinstance(error, SourceCoolingDown) else "failed", error=_safe_error(error), item_count=0,
        )], DataGap(capability="valuation", reason="source_unavailable")


def _first_available_chain(source_groups, scheduler) -> List[CapabilityResult]:
    """按优先级依次尝试每个标的的源，第一个有结果的源即被采用。

    只有上一源失败、超时或返回空结果时才请求下一源，因此响应时间由第一个健康源决定，
    不会像"并发请求全部源再等全部返回"那样被最慢的备用源拖住。
    """
    groups = [(symbol, list(sources)) for symbol, sources in source_groups]
    attempts = scheduler.run([
        lambda sources=sources, symbol=symbol: _fetch_first_available(sources, symbol)
        for symbol, sources in groups
    ])
    return [_capability_result(results) for results in attempts]


def _fetch_first_available(sources, symbol: str):
    results = []
    for source in sources:
        result = _fetch_source(source, symbol)
        results.append(result)
        _, candidate, error = result
        if error is None and candidate:
            break
    return results


def _quote_fact(symbol, now, source, quote, fact_type="quote"):
    session_id = f":{quote.market_session}" if quote.market_session else ""
    return AtomicFact(
        id=f"fact:{symbol}:{fact_type}:{source}:{quote.observed_at.isoformat()}{session_id}",
        type=fact_type, value=quote.price, observedAt=quote.observed_at.isoformat(),
        fetchedAt=(quote.fetched_at or now).isoformat(), source=source, sourceReference=quote.source_reference,
        marketSession=quote.market_session, evidenceLevel="verified_market" if fact_type == "regular_close" else None,
    )


def _accepted_quote(quote):
    received_at = datetime.now(quote.observed_at.tzinfo) if quote.observed_at.tzinfo else None
    if received_at is None or quote.observed_at > received_at:
        raise ValueError("future_quote_timestamp" if received_at else "invalid_quote_timestamp")
    return quote.model_copy(update={"fetched_at": received_at})


def _fetch_source(source, symbol: str):
    try:
        result = source.fetch(symbol)
        return source, _accepted_quote(result) if isinstance(result, Quote) else result, None
    except Exception as error:
        return source, None, error


def _capability_result(results) -> CapabilityResult:
    statuses: List[SourceStatus] = []
    observations: List[SourceObservation] = []
    adopted = None
    value = None
    for source, candidate, error in results:
        if error is not None:
            statuses.append(SourceStatus(source=source.name, status="unavailable" if isinstance(error, SourceCoolingDown) else "failed", error=_safe_error(error), item_count=0))
            continue
        if candidate is None or candidate == [] or candidate == {}:
            statuses.append(SourceStatus(source=source.name, status="empty", item_count=0))
            continue
        statuses.append(SourceStatus(source=source.name, status="ok", item_count=_item_count(candidate)))
        observations.append(SourceObservation(source=source.name, value=candidate))
        if adopted is None:
            adopted, value = source.name, candidate
    return CapabilityResult(
        value=value,
        adopted_source=adopted,
        degraded=bool(adopted and statuses[0].status != "ok"),
        sources=statuses,
        observations=observations,
    )


def _collect_news(sources: Iterable[Any], symbol: str, now: datetime) -> CapabilityResult:
    statuses, collected = [], []
    for source in sources:
        try:
            fetch_with_content = getattr(source, "fetch_with_content", None)
            items = (fetch_with_content(symbol) if fetch_with_content else source.fetch(symbol)) or []
            statuses.append(SourceStatus(
                source=source.name, status="ok" if items else "empty", item_count=len(items),
            ))
            collected.extend(items)
            if fetch_with_content and any(
                item.provider_body and symbol in [tag.upper() for tag in item.symbols]
                and now - timedelta(days=30) <= item.published_at <= now + timedelta(minutes=5)
                for item in items
            ):
                break
        except Exception as error:
            statuses.append(SourceStatus(source=source.name, status="unavailable" if isinstance(error, SourceCoolingDown) else "failed", error=_safe_error(error), item_count=0))

    accepted, seen = [], set()
    for candidate in collected:
        item = candidate if isinstance(candidate, NewsItem) else NewsItem(**candidate)
        key = " ".join(item.title.lower().split())
        if symbol not in [value.upper() for value in item.symbols]:
            continue
        if not now - timedelta(days=30) <= item.published_at <= now + timedelta(minutes=5):
            continue
        if key in seen:
            continue
        seen.add(key)
        accepted.append(item)

    successful = [status for status in statuses if status.status == "ok"]
    accepted.sort(key=lambda item: item.published_at, reverse=True)
    return CapabilityResult(
        items=accepted[:30],
        adopted_source="multiple" if len(successful) > 1 else successful[0].source if successful else None,
        degraded=bool(statuses and any(status.status != "ok" for status in statuses)),
        sources=statuses,
    )


def _item_count(value: Any) -> int:
    return len(value) if isinstance(value, list) else 1


def _safe_error(error: Exception) -> str:
    message = str(error)
    if message and re.match(r"^[A-Za-z0-9_.:-]+$", message):
        return message[:120]
    if hasattr(error, "code"):
        return f"{type(error).__name__}:{getattr(error, 'code')}"
    return type(error).__name__
