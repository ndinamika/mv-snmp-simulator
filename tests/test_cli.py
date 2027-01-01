"""Unit tests for the mv-snmp-simulator CLI entrypoint."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI

from backend import main as backend_main


def test_cli_parser_defaults_and_overrides(tmp_path: Path) -> None:
    parser = backend_main.build_cli_parser()

    defaults = parser.parse_args([])
    assert defaults.host == backend_main.app_cfg.SIM_BIND_HOST
    assert defaults.port == backend_main.app_cfg.SIM_HTTP_PORT
    assert defaults.mode is None
    assert defaults.profiles_dir is None
    assert defaults.config_dir is None
    assert defaults.log_level is None

    custom = parser.parse_args(
        [
            "--host",
            "127.0.0.1",
            "--port",
            "9090",
            "--mode",
            "hub",
            "--profiles-dir",
            str(tmp_path / "profiles"),
            "--config-dir",
            str(tmp_path / "config"),
            "--log-level",
            "DEBUG",
        ]
    )
    assert custom.host == "127.0.0.1"
    assert custom.port == 9090
    assert custom.mode == "hub"
    assert custom.profiles_dir == tmp_path / "profiles"
    assert custom.config_dir == tmp_path / "config"
    assert custom.log_level == "DEBUG"


@pytest.mark.parametrize("bad_port", ["0", "65536", "-1", "notaport"])
def test_cli_parser_rejects_invalid_ports(bad_port: str) -> None:
    parser = backend_main.build_cli_parser()
    with pytest.raises(SystemExit) as exc_info:
        parser.parse_args(["--port", bad_port])
    assert exc_info.value.code != 0


def test_cli_version_flag(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exc_info:
        backend_main.cli(["--version"])
    assert exc_info.value.code == 0
    captured = capsys.readouterr()
    assert f"mv-snmp-simulator {backend_main.APP_VERSION}" in captured.out


def test_cli_runs_uvicorn_with_default_and_override_apps(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls: list[dict[str, Any]] = []
    logging_calls: list[dict[str, Any]] = []

    def fake_uvicorn_run(app: Any, *, host: str, port: int, reload: bool) -> None:
        calls.append({"app": app, "host": host, "port": port, "reload": reload})

    def fake_setup_logging(**kwargs: Any) -> dict[str, object]:
        logging_calls.append(kwargs)
        return {}

    monkeypatch.setattr(backend_main.uvicorn, "run", fake_uvicorn_run)
    monkeypatch.setattr(backend_main, "setup_logging", fake_setup_logging)

    backend_main.cli(["--host", "127.0.0.1", "--port", "8888"])
    assert len(calls) == 1
    assert calls[0] == {
        "app": "backend.main:app",
        "host": "127.0.0.1",
        "port": 8888,
        "reload": False,
    }
    assert logging_calls == []

    backend_main.cli(
        [
            "--host",
            "127.0.0.1",
            "--port",
            "9001",
            "--mode",
            "standalone",
            "--profiles-dir",
            str(tmp_path),
            "--config-dir",
            str(tmp_path),
            "--log-level",
            "WARNING",
        ]
    )
    assert len(calls) == 2
    assert isinstance(calls[1]["app"], FastAPI)
    assert calls[1]["host"] == "127.0.0.1"
    assert calls[1]["port"] == 9001
    assert logging_calls == [{"level": "WARNING", "force": True}]
