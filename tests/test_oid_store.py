"""Unit tests for OidStore lexicographic ordering, overrides, and baseline restore."""

from backend.models.device import OidGeneratorConfig
from backend.snmp.oid_store import OidStore


def test_lexicographic_numeric_ordering():
    store = OidStore()
    # Deliberately insert out of order with multi-digit sub-identifiers (2 vs 10)
    store.upsert("1.3.6.1.2.1.2.2.1.1.10", 10, "Integer32", name="ifIndex.10", is_baseline=True)
    store.upsert("1.3.6.1.2.1.2.2.1.1.2", 2, "Integer32", name="ifIndex.2", is_baseline=True)
    store.upsert("1.3.6.1.2.1.2.2.1.1.1", 1, "Integer32", name="ifIndex.1", is_baseline=True)

    nxt = store.get_next_pysnmp("1.3.6.1.2.1.2.2.1.1")
    assert nxt is not None and nxt[0] == (1, 3, 6, 1, 2, 1, 2, 2, 1, 1, 1)

    nxt = store.get_next_pysnmp("1.3.6.1.2.1.2.2.1.1.1")
    assert nxt is not None and nxt[0] == (1, 3, 6, 1, 2, 1, 2, 2, 1, 1, 2)

    nxt = store.get_next_pysnmp("1.3.6.1.2.1.2.2.1.1.2")
    assert nxt is not None and nxt[0] == (1, 3, 6, 1, 2, 1, 2, 2, 1, 1, 10)

    assert store.get_next_pysnmp("1.3.6.1.2.1.2.2.1.1.10") is None


def test_override_pin_and_baseline_restore():
    store = OidStore()
    gen = OidGeneratorConfig(kind="counter_rate", rate_per_sec=1000)
    store.upsert(
        "1.3.6.1.4.1.9.9.109.1.1.1.1.8.1",
        25,
        "Gauge32",
        name="cpmCPUTotal5minRev.1",
        generator=gen,
        is_baseline=True,
    )

    store.set_value("1.3.6.1.4.1.9.9.109.1.1.1.1.8.1", 97, pin=True, rate_per_sec=50000)
    entry = store.get_entry("1.3.6.1.4.1.9.9.109.1.1.1.1.8.1")
    assert entry is not None
    assert entry.value == 97
    assert entry.pinned is True
    assert entry.generator is not None and entry.generator.rate_per_sec == 50000

    store.restore_all_baselines()
    assert entry.value == 25
    assert entry.pinned is False
    assert entry.generator.rate_per_sec == 1000
