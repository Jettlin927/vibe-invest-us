from datetime import datetime
from typing import Any, Dict, Optional

from app.domain.models import AtomicFact


# Verified snapshot of the three-month column in NVIDIA's furnished 8-K Exhibit 99.3.
_ACCESSION = "0001045810-26-000088"
_FILED_AT = "2026-11-17"
_PERIOD_END = "2026-10-25"
_EXHIBIT = "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000088/supplementalfinancialinfor.htm"
_NOTICE = "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000095/q3fy27nt10-q.htm"
_METRICS = (
    ("revenue", 115_844_000_000, "USD"),
    ("gross_profit", 86_676_000_000, "USD"),
    ("operating_income", 77_520_000_000, "USD"),
    ("net_income", 65_287_000_000, "USD"),
    ("eps_diluted", 2.70, "USD/share"),
)


def nvda_supplemental_financials(symbol: str, now: datetime,
                                formal: Optional[Dict[str, Any]]) -> Optional[AtomicFact]:
    if symbol != "NVDA" or now.date().isoformat() < _FILED_AT:
        return None
    formal_stops = [period.get("values", {}).get("revenue", {}) for period in (formal or {}).get("quarters", [])]
    formal_through = max((cell["observed_at"] for cell in formal_stops
                          if cell.get("status") == "available" and cell.get("observed_at")), default=None)
    if formal_through and formal_through >= _PERIOD_END:
        return None
    return AtomicFact(
        id=f"fact:NVDA:supplemental:{_ACCESSION}:99.3:{formal_through or 'unavailable'}",
        type="supplemental_financial",
        observedAt=_PERIOD_END, fetchedAt=now.isoformat(), source="sec", sourceReference=_EXHIBIT,
        evidenceLevel="reported_financial",
        value={
            "classification": "supplemental", "form": "8-K", "exhibit": "99.3", "filingId": _ACCESSION,
            "basis": "US GAAP", "audited": False, "filingStatus": "furnished", "scope": "quarter",
            "period": "FY2027Q3", "periodEnd": _PERIOD_END, "filedAt": _FILED_AT,
            "formalThrough": formal_through, "noticeReference": _NOTICE,
            "metrics": [{"metric": metric, "value": value, "unit": unit} for metric, value, unit in _METRICS],
        },
    )
