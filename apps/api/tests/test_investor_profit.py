"""Capital-days investor profit allocation."""

from __future__ import annotations

from datetime import date
from uuid import uuid4

from app.models.enums import InvestorEventKind
from app.models.operations import Investor
from app.services.investor_profit import (
    InvestorEventInput,
    allocate_investor_pool,
    capital_days_for_events,
    inclusive_days,
)


def _inv(key: str, name: str = "") -> Investor:
    return Investor(
        id=uuid4(),
        organization_id=uuid4(),
        key=key,
        name_en=name or key.title(),
        name_ar=None,
        is_active=True,
    )


def test_inclusive_days() -> None:
    assert inclusive_days(date(2026, 9, 9), date(2026, 9, 9)) == 1
    assert inclusive_days(date(2026, 9, 9), date(2026, 12, 4)) == 87


def test_capital_days_single_tranche() -> None:
    inv_id = uuid4()
    capital, days = capital_days_for_events(
        [
            InvestorEventInput(
                investor_id=inv_id,
                kind=InvestorEventKind.CONTRIBUTION,
                amount_egp=50_000,
                effective_on=date(2026, 10, 27),
            )
        ],
        as_of=date(2026, 12, 4),
    )
    assert capital == 50_000
    assert days == 50_000 * inclusive_days(date(2026, 10, 27), date(2026, 12, 4))


def test_marwan_moaz_weighting() -> None:
    marwan = _inv("marwan", "Marwan")
    moaz = _inv("moaz", "Moaz")
    result = allocate_investor_pool(
        net_clinic_profit_egp=25_111,
        as_of=date(2026, 12, 4),
        investors=[
            (
                marwan,
                [
                    InvestorEventInput(
                        investor_id=marwan.id,
                        kind=InvestorEventKind.CONTRIBUTION,
                        amount_egp=30_000,
                        effective_on=date(2026, 9, 9),
                    ),
                    InvestorEventInput(
                        investor_id=marwan.id,
                        kind=InvestorEventKind.CONTRIBUTION,
                        amount_egp=20_000,
                        effective_on=date(2026, 10, 5),
                    ),
                ],
            ),
            (
                moaz,
                [
                    InvestorEventInput(
                        investor_id=moaz.id,
                        kind=InvestorEventKind.CONTRIBUTION,
                        amount_egp=50_000,
                        effective_on=date(2026, 10, 27),
                    )
                ],
            ),
        ],
    )
    assert result["poolEGP"] == 3_766  # 25111 * 15 // 100
    by_key = {row["key"]: row for row in result["investors"]}
    assert by_key["marwan"]["earnedEGP"] + by_key["moaz"]["earnedEGP"] == result["poolEGP"]
    assert by_key["marwan"]["earnedEGP"] > by_key["moaz"]["earnedEGP"]
    assert by_key["marwan"]["weightPercent"] > 60
    assert by_key["moaz"]["owedEGP"] == by_key["moaz"]["earnedEGP"]


def test_payout_reduces_owed() -> None:
    inv = _inv("marwan")
    result = allocate_investor_pool(
        net_clinic_profit_egp=100_000,
        as_of=date(2026, 12, 4),
        investors=[
            (
                inv,
                [
                    InvestorEventInput(
                        investor_id=inv.id,
                        kind=InvestorEventKind.CONTRIBUTION,
                        amount_egp=50_000,
                        effective_on=date(2026, 9, 9),
                    ),
                    InvestorEventInput(
                        investor_id=inv.id,
                        kind=InvestorEventKind.PAYOUT,
                        amount_egp=1_000,
                        effective_on=date(2026, 12, 1),
                    ),
                ],
            )
        ],
    )
    row = result["investors"][0]
    assert row["earnedEGP"] == 15_000
    assert row["paidEGP"] == 1_000
    assert row["owedEGP"] == 14_000


def test_negative_profit_pool_is_zero() -> None:
    inv = _inv("moaz")
    result = allocate_investor_pool(
        net_clinic_profit_egp=-5_000,
        as_of=date(2026, 12, 4),
        investors=[
            (
                inv,
                [
                    InvestorEventInput(
                        investor_id=inv.id,
                        kind=InvestorEventKind.CONTRIBUTION,
                        amount_egp=50_000,
                        effective_on=date(2026, 10, 27),
                    )
                ],
            )
        ],
    )
    assert result["poolEGP"] == 0
    assert result["investors"][0]["owedEGP"] == 0
