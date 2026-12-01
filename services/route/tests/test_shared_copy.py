from pathlib import Path

ROUTE = Path(__file__).resolve().parents[1]


def test_bundled_shared_matches_canonical():
    """services/route/shared (deployed with the API) must equal the repo-level shared/."""
    for name in ("weights.json", "cities.json"):
        assert (ROUTE / "shared" / name).read_bytes() == (ROUTE.parents[1] / "shared" / name).read_bytes(), \
            f"run: cp shared/{name} services/route/shared/"
