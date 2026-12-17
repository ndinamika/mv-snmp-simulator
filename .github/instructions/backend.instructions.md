---
applyTo: "backend/**"
---

# Backend Review & Coding Guidelines (Python / FastAPI / PySNMP)

- **Async safety**: Do not introduce blocking network, file, or `time.sleep` calls inside `async def` routes, WebSocket handlers, or SNMP callbacks; use `asyncio` primitives or offload heavy work safely.
- **SNMP & OID handling**:
  - Use helpers from `backend/snmp/types.py` (`parse_oid`, `format_oid`, `to_pysnmp_value`, `from_pysnmp_value`) instead of ad-hoc OID string parsing or ASN.1 casting.
  - Ensure `GET`, `GETNEXT`, `GETBULK`, and `SET` paths preserve proper SNMP error statuses (`NoSuchObject`, `NoSuchInstance`, `EndOfMibView`, read-only checks) and VACM/USM authentication logging.
- **Security & Validation**:
  - Always use `yaml.safe_load` when parsing YAML.
  - Guard all file-path lookups (e.g., profile loading/saving, log file tailing, SPA static file serving) against path traversal (`..` escaping the intended base directory).
  - Validate request models with Pydantic and return clear HTTP 4xx status codes rather than unhandled 500s on bad user input.
- **Lifecycle & Resources**: Ensure spawned background tasks, UDP transports, and WebSocket connections are cleanly cancelled/closed on device stop or app shutdown.
- **Tests**: Changes to `backend/snmp/`, `backend/simulation/`, `backend/api/`, or `backend/logging_config.py` should include or update `pytest` tests in `tests/`.
