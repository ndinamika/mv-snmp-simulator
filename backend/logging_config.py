"""Centralized logging configuration with rotating files and NMS traffic log stream."""

from __future__ import annotations

import logging
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Optional

from backend import config as app_cfg

TRAFFIC_LOGGER_NAME = "snmp.traffic"
PYSNMP_LOGGER_NAME = "pysnmp.protocol"

LOG_FORMAT = "%(asctime)s [%(levelname)s] %(name)s: %(message)s"
DATE_FORMAT = "%Y-%m-%d %H:%M:%S"

_CONFIGURED = False


def get_traffic_logger() -> logging.Logger:
    """Return the dedicated logger for NMS <-> Simulator SNMP traffic and auth diagnostics."""
    return logging.getLogger(TRAFFIC_LOGGER_NAME)


def _resolve_level(level_name: str) -> int:
    return getattr(logging, level_name.upper(), logging.INFO)


def _enable_pysnmp_debug(flags_csv: str) -> None:
    """Route PySNMP protocol debug traces into standard Python logging."""
    flags = [f.strip() for f in flags_csv.split(",") if f.strip()]
    if not flags:
        return
    try:
        from pysnmp import debug as pysnmp_debug

        proto_logger = logging.getLogger(PYSNMP_LOGGER_NAME)
        proto_logger.setLevel(logging.DEBUG)
        pysnmp_debug.set_logger(
            pysnmp_debug.Debug(*flags, printer=lambda msg: proto_logger.debug("%s", msg))
        )
        logging.getLogger(__name__).info("Enabled PySNMP protocol debug flags: %s", ", ".join(flags))
    except Exception as exc:
        logging.getLogger(__name__).warning("Failed enabling PySNMP debug (%s): %s", flags_csv, exc)


def setup_logging(
    log_dir: Optional[Path] = None,
    level: Optional[str] = None,
    log_to_file: Optional[bool] = None,
    max_bytes: Optional[int] = None,
    backup_count: Optional[int] = None,
    pysnmp_debug_flags: Optional[str] = None,
    force: bool = False,
) -> dict[str, object]:
    """Configure console + rotating file handlers for app and SNMP traffic logs.

    Creates two rotating files inside ``log_dir`` when file logging is enabled:
      - ``simulator.log``: full application, API, lifecycle, and SNMP logs
      - ``snmp_traffic.log``: focused NMS <-> Simulator SNMP polls, SETs, traps, and auth errors
    """
    global _CONFIGURED
    if _CONFIGURED and not force:
        return get_logging_info()

    target_dir = log_dir if log_dir is not None else app_cfg.LOG_DIR
    target_level_name = (level or app_cfg.LOG_LEVEL).upper()
    target_level = _resolve_level(target_level_name)
    file_enabled = app_cfg.LOG_TO_FILE if log_to_file is None else log_to_file
    rotate_bytes = app_cfg.LOG_MAX_BYTES if max_bytes is None else max_bytes
    rotate_backups = app_cfg.LOG_BACKUP_COUNT if backup_count is None else backup_count
    debug_flags = app_cfg.PYSNMP_DEBUG if pysnmp_debug_flags is None else pysnmp_debug_flags

    formatter = logging.Formatter(fmt=LOG_FORMAT, datefmt=DATE_FORMAT)

    root_logger = logging.getLogger()
    root_logger.setLevel(target_level)

    # Remove previously attached simulator handlers when reconfiguring
    for h in list(root_logger.handlers):
        if getattr(h, "_snmp_sim_handler", False):
            root_logger.removeHandler(h)
            try:
                h.close()
            except Exception:
                pass

    # Console handler (stdout/stderr)
    has_stream = any(
        isinstance(h, logging.StreamHandler) and not isinstance(h, logging.FileHandler)
        for h in root_logger.handlers
    )
    if not has_stream:
        console_handler = logging.StreamHandler()
        console_handler.setLevel(target_level)
        console_handler.setFormatter(formatter)
        console_handler._snmp_sim_handler = True  # type: ignore[attr-defined]
        root_logger.addHandler(console_handler)

    traffic_logger = get_traffic_logger()
    traffic_logger.setLevel(target_level)
    traffic_logger.propagate = True
    for h in list(traffic_logger.handlers):
        if getattr(h, "_snmp_sim_handler", False):
            traffic_logger.removeHandler(h)
            try:
                h.close()
            except Exception:
                pass

    sim_log_path: Optional[Path] = None
    traffic_log_path: Optional[Path] = None

    if file_enabled:
        try:
            target_dir.mkdir(parents=True, exist_ok=True)
            sim_log_path = target_dir / "simulator.log"
            traffic_log_path = target_dir / "snmp_traffic.log"

            app_file_handler = RotatingFileHandler(
                sim_log_path,
                maxBytes=rotate_bytes,
                backupCount=rotate_backups,
                encoding="utf-8",
            )
            app_file_handler.setLevel(target_level)
            app_file_handler.setFormatter(formatter)
            app_file_handler._snmp_sim_handler = True  # type: ignore[attr-defined]
            root_logger.addHandler(app_file_handler)

            traffic_file_handler = RotatingFileHandler(
                traffic_log_path,
                maxBytes=rotate_bytes,
                backupCount=rotate_backups,
                encoding="utf-8",
            )
            traffic_file_handler.setLevel(target_level)
            traffic_file_handler.setFormatter(formatter)
            traffic_file_handler._snmp_sim_handler = True  # type: ignore[attr-defined]
            traffic_logger.addHandler(traffic_file_handler)
        except Exception as exc:
            root_logger.warning("Could not initialize file logging in %s: %s", target_dir, exc)

    # Keep noisy third-party loggers reasonable unless DEBUG is explicitly requested
    if target_level > logging.DEBUG:
        logging.getLogger("httpx").setLevel(logging.WARNING)
        logging.getLogger("httpcore").setLevel(logging.WARNING)

    if debug_flags:
        _enable_pysnmp_debug(debug_flags)

    _CONFIGURED = True
    return {
        "level": target_level_name,
        "log_to_file": file_enabled,
        "log_dir": str(target_dir),
        "simulator_log": str(sim_log_path) if sim_log_path else None,
        "snmp_traffic_log": str(traffic_log_path) if traffic_log_path else None,
        "pysnmp_debug": debug_flags or None,
    }


def get_logging_info() -> dict[str, object]:
    """Return active log file paths and configuration for diagnostics endpoints."""
    sim_log: Optional[str] = None
    traffic_log: Optional[str] = None

    for h in logging.getLogger().handlers:
        if isinstance(h, RotatingFileHandler) and getattr(h, "_snmp_sim_handler", False):
            sim_log = h.baseFilename
            break
    for h in get_traffic_logger().handlers:
        if isinstance(h, RotatingFileHandler) and getattr(h, "_snmp_sim_handler", False):
            traffic_log = h.baseFilename
            break

    return {
        "level": logging.getLevelName(logging.getLogger().level),
        "log_to_file": bool(sim_log or traffic_log),
        "log_dir": str(Path(sim_log).parent) if sim_log else str(app_cfg.LOG_DIR),
        "simulator_log": sim_log,
        "snmp_traffic_log": traffic_log,
        "pysnmp_debug": app_cfg.PYSNMP_DEBUG or None,
    }
