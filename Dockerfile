# Stage 1: Build React frontend
FROM node:20-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Python 3.13 SNMP Simulator runtime (non-root)
FROM python:3.13-slim
WORKDIR /app

RUN groupadd --system --gid 1000 netsim \
  && useradd --system --uid 1000 --gid netsim --home-dir /app --no-create-home netsim

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=netsim:netsim backend/ ./backend/
COPY --chown=netsim:netsim profiles/ ./profiles/
COPY --chown=netsim:netsim config/ ./config/
COPY --chown=netsim:netsim --from=frontend-builder /app/frontend/dist ./frontend/dist

RUN mkdir -p /app/logs && chown -R netsim:netsim /app/logs

USER netsim

ENV PYTHONUNBUFFERED=1
EXPOSE 8080 9000 161/udp 162/udp

# Note: Binding UDP 161/162 inside Docker works as non-root on Linux with
# net.ipv4.ip_unprivileged_port_start=0 or NET_BIND_SERVICE capability (see docker-compose.yml).
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import json, os, sys, urllib.request; port = os.getenv('SIM_HTTP_PORT', '8080'); data = json.loads(urllib.request.urlopen(f'http://127.0.0.1:{port}/api/health', timeout=3).read()); sys.exit(0 if data.get('status') == 'ok' else 1)" || exit 1

CMD ["python", "-m", "backend.main"]
