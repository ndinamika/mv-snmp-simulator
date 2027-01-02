export type SnmpValueType =
  | "OctetString"
  | "Integer32"
  | "Gauge32"
  | "Counter32"
  | "Counter64"
  | "TimeTicks"
  | "IpAddress"
  | "ObjectIdentifier";

export interface SnmpV2Config {
  enabled: boolean;
  read_community: string;
  write_community: string;
}

export interface SnmpV3User {
  username: string;
  auth_protocol: "NONE" | "MD5" | "SHA" | "SHA224" | "SHA256" | "SHA384" | "SHA512";
  auth_key: string;
  priv_protocol: "NONE" | "DES" | "AES128" | "AES192" | "AES256";
  priv_key: string;
  writable: boolean;
}

export interface HeadlineMetric {
  label: string;
  raw: unknown;
  display: string;
}

export interface DeviceChaosConfig {
  latency_ms: number;
  jitter_ms: number;
  packet_loss_pct: number;
  blackhole: boolean;
  dropped_packets: number;
  delayed_packets: number;
}

export interface DeviceChaosUpdate {
  latency_ms?: number;
  jitter_ms?: number;
  packet_loss_pct?: number;
  blackhole?: boolean;
  reset_counters?: boolean;
}

export interface DeviceSummary {
  id: string;
  name: string;
  vendor: string;
  device_type: string;
  platform: string;
  profile: string;
  bind_ip: string;
  display_ip: string;
  port: number;
  auto_start?: boolean;
  running: boolean;
  reachable?: boolean;
  error?: string | null;
  engine_id: string;
  snmp_v2: SnmpV2Config;
  snmp_v3_users: SnmpV3User[];
  active_scenarios: string[];
  oid_count: number;
  poll_count: number;
  trap_count: number;
  chaos?: DeviceChaosConfig;
  metrics: Record<string, HeadlineMetric>;
}

export interface DeviceUpdateRequest {
  name?: string;
  bind_ip?: string;
  display_ip?: string;
  port?: number;
  auto_start?: boolean;
}

export interface ControlDefinition {
  id: string;
  label: string;
  group: string;
  kind: "slider" | "toggle" | "select" | "number" | "text";
  oid: string;
  controls_rate_mbps?: boolean;
  min_val?: number;
  max_val?: number;
  step?: number;
  unit: string;
  on_value: unknown;
  off_value: unknown;
  options: { label: string; value: unknown }[];
  description: string;
  on_trap_id?: string | null;
  off_trap_id?: string | null;
}

export interface DeviceDetail extends DeviceSummary {
  description: string;
  sys_object_id: string;
  controls: ControlDefinition[];
  control_values: Record<string, unknown>;
}

export interface OidEntry {
  oid: string;
  name: string;
  mib: string;
  type: SnmpValueType;
  value: unknown;
  baseline_value: unknown;
  writable: boolean;
  pinned: boolean;
  description: string;
  generator?: { kind: string; rate_per_sec?: number; min_val?: number; max_val?: number } | null;
}

export interface ScenarioAction {
  oid: string;
  value: unknown;
  pin: boolean;
  rate_per_sec?: number | null;
  name?: string | null;
  mib?: string | null;
}

export interface ScenarioDefinition {
  id: string;
  name: string;
  category: string;
  severity: "critical" | "major" | "warning" | "info";
  description: string;
  actions: ScenarioAction[];
  trap_template_id?: string | null;
  trap_oid?: string | null;
  recovery_trap_template_id?: string | null;
  recovery_trap_oid?: string | null;
  active: boolean;
  auto_recover_at?: string | null;
  flapping?: boolean;
  flap_interval_sec?: number | null;
  flap_count?: number;
}

export type ThresholdOperator = "gt" | "gte" | "lt" | "lte" | "eq" | "ne";

export interface ThresholdRule {
  id: string;
  name: string;
  oid: string;
  operator: ThresholdOperator;
  threshold: number;
  trap_template_id: string;
  recovery_trap_template_id?: string | null;
  cooldown_sec: number;
  enabled: boolean;
  oid_name?: string | null;
  trap_oid?: string | null;
  recovery_trap_oid?: string | null;
  breached: boolean;
  last_value?: number | null;
  last_triggered_at?: string | null;
  trigger_count: number;
}

export interface ThresholdRuleUpsertRequest {
  id?: string;
  name: string;
  oid: string;
  operator: ThresholdOperator;
  threshold: number;
  trap_template_id: string;
  recovery_trap_template_id?: string | null;
  cooldown_sec?: number;
  enabled?: boolean;
}

export interface TrapVarBind {
  oid: string;
  name: string;
  type: SnmpValueType;
  value: string | number;
}

export interface TrapTemplate {
  id: string;
  name: string;
  severity: string;
  trap_oid: string;
  mib: string;
  description: string;
  varbinds: TrapVarBind[];
}

export interface TrapDestination {
  id: string;
  name: string;
  host: string;
  port: number;
  enabled: boolean;
  version: "v2c" | "v3";
  pdu_type: "trap" | "inform";
  community: string;
  v3_username: string;
  v3_auth_protocol: SnmpV3User["auth_protocol"];
  v3_auth_key: string;
  v3_priv_protocol: SnmpV3User["priv_protocol"];
  v3_priv_key: string;
}

export interface TrapLogEntry {
  id: string;
  timestamp: string;
  direction: "outbound" | "inbound";
  device_id?: string | null;
  device_name?: string | null;
  source: string;
  destination: string;
  version: string;
  pdu_type: string;
  trap_oid: string;
  trap_name: string;
  severity: string;
  varbinds: { oid: string; name: string; type: string; value: string }[];
  status: "sent" | "received" | "error";
  delivery_note?: string | null;
  error?: string | null;
  security_name?: string;
  security_level?: string;
  engine_id?: string;
}

export interface PollEvent {
  timestamp: string;
  device_id: string;
  device_name: string;
  operation: string;
  requested_oids: string[];
  results: { oid: string; type: string; value: string }[];
  latency_ms: number;
  source?: string;
  version?: string;
  security_name?: string;
  security_level?: string;
  status?: "ok" | "error";
  error?: string | null;
}

export interface LogTailResponse {
  file: "snmp_traffic" | "simulator";
  path: string;
  count: number;
  lines: string[];
}

export interface SelfPollResponse {
  ok: boolean;
  device_id: string;
  target: string;
  operation: string;
  version: string;
  duration_ms: number;
  results: { oid: string; type: string; value: string }[];
  error?: string | null;
}

export interface ProfileSummary {
  id: string;
  vendor: string;
  device_type: string;
  platform: string;
  default_port: number;
  sys_object_id: string;
  description: string;
  oid_count: number;
  scenario_count: number;
  trap_count: number;
}

const TOKEN_STORAGE_KEY = "netsim_admin_token";

export class AuthRequiredError extends Error {
  constructor(message = "Authentication required") {
    super(message);
    this.name = "AuthRequiredError";
  }
}

export function getAdminToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export function setAdminToken(token: string): void {
  try {
    const trimmed = token.trim();
    if (trimmed) {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, trimmed);
    } else {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

let _authRequiredListener: (() => void) | null = null;
export function onAuthRequired(cb: (() => void) | null): void {
  _authRequiredListener = cb;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAdminToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(token ? { "X-API-Key": token } : {}),
    ...((init?.headers as Record<string, string>) || {}),
  };
  const res = await fetch(path, {
    ...init,
    headers,
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = text;
    try {
      const parsed = JSON.parse(text);
      msg = parsed.detail || text;
    } catch {
      // keep raw text
    }
    if (res.status === 401) {
      _authRequiredListener?.();
      throw new AuthRequiredError(msg || "Authentication required");
    }
    throw new Error(msg || `HTTP ${res.status}`);
  }
  return res.json();
}

export interface LogStatusResponse {
  level: string;
  log_to_file: boolean;
  log_dir: string;
  simulator_log?: string | null;
  snmp_traffic_log?: string | null;
  pysnmp_debug?: string | null;
  mode?: string;
  agents?: string[];
}

export interface HealthResponse {
  status: string;
  mode: string;
  device_count: number;
  running_count?: number;
  trap_receiver_running: boolean;
  trap_receiver_port: number;
  agents?: { url: string; reachable: boolean; device_ids: string[]; error?: string | null }[];
}

export type LogLevelName = "DEBUG" | "INFO" | "WARNING" | "ERROR";
export type ConfigResetScope = "devices" | "traps" | "device_state" | "settings" | "all";

export interface PersistenceFileStatus {
  name: string;
  label: string;
  exists: boolean;
  is_override: boolean;
  size_bytes: number;
  modified_at?: string | null;
}

export interface SettingsSnapshot {
  version: string;
  runtime: {
    mode: string;
    bind_host: string;
    http_port: number;
    trap_receiver_enabled: boolean;
    trap_receiver_running: boolean;
    trap_receiver_port: number;
    telemetry_interval_sec: number;
    max_poll_log_size: number;
    max_trap_log_size: number;
    poll_log_count: number;
    trap_log_count: number;
    device_count: number;
    running_count: number;
    agents: { url: string; reachable: boolean; device_ids: string[]; error?: string | null }[];
  };
  logging: {
    level: LogLevelName | string;
    log_to_file: boolean;
    log_dir: string;
    simulator_log?: string | null;
    snmp_traffic_log?: string | null;
    log_max_bytes: number;
    log_backup_count: number;
    pysnmp_debug: string;
    available_pysnmp_flags: string[];
  };
  security: {
    auth_enabled: boolean;
    agent_token_configured: boolean;
    bind_host: string;
    cors_origins: string[];
    exposed_without_auth: boolean;
  };
  persistence: {
    config_dir: string;
    profiles_dir: string;
    has_local_devices: boolean;
    has_local_traps: boolean;
    has_device_state: boolean;
    has_local_settings: boolean;
    files: PersistenceFileStatus[];
  };
}

export interface RuntimeSettingsUpdate {
  trap_receiver_enabled?: boolean;
  trap_receiver_port?: number;
  telemetry_interval_sec?: number;
  max_poll_log_size?: number;
  max_trap_log_size?: number;
}

export interface LoggingSettingsUpdate {
  level?: LogLevelName;
  pysnmp_debug?: string;
  apply_to_agents?: boolean;
}

export interface LabConfigBundle {
  format?: string;
  format_version?: number;
  app_version?: string;
  exported_at?: string;
  mode?: string;
  devices?: Record<string, unknown>[] | null;
  trap_destinations?: Record<string, unknown>[] | null;
  device_state?: Record<string, unknown> | null;
  settings?: Record<string, unknown> | null;
}

async function reqText(path: string): Promise<string> {
  const token = getAdminToken();
  const headers: Record<string, string> = {
    ...(token ? { "X-API-Key": token } : {}),
  };
  const res = await fetch(path, { headers });
  if (!res.ok) {
    const text = await res.text();
    let msg = text;
    try {
      const parsed = JSON.parse(text);
      msg = parsed.detail || text;
    } catch {
      // keep raw text
    }
    if (res.status === 401) {
      _authRequiredListener?.();
      throw new AuthRequiredError(msg || "Authentication required");
    }
    throw new Error(msg || `HTTP ${res.status}`);
  }
  return res.text();
}

export const api = {
  authStatus: () => req<{ auth_required: boolean; authenticated: boolean }>("/api/auth/status"),
  health: () => req<HealthResponse>("/api/health"),
  listDevices: () => req<DeviceSummary[]>("/api/devices"),
  getDevice: (id: string) => req<DeviceDetail>(`/api/devices/${id}`),
  createDevice: (body: {
    id: string;
    name: string;
    profile: string;
    port: number;
    bind_ip?: string;
    display_ip?: string;
    auto_start?: boolean;
  }) => req<DeviceDetail>("/api/devices", { method: "POST", body: JSON.stringify(body) }),
  updateDevice: (id: string, body: DeviceUpdateRequest) =>
    req<DeviceDetail>(`/api/devices/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteDevice: (id: string) => req(`/api/devices/${id}`, { method: "DELETE" }),
  startDevice: (id: string, autoStopConflicting = true) =>
    req<DeviceSummary>(
      `/api/devices/${id}/start?auto_stop_conflicting=${autoStopConflicting}`,
      { method: "POST" }
    ),
  stopDevice: (id: string) => req<DeviceSummary>(`/api/devices/${id}/stop`, { method: "POST" }),
  setPortMode: (body: {
    mode: "single_161" | "multi_port";
    active_device_id?: string;
    base_port?: number;
  }) => req<DeviceSummary[]>("/api/devices/port-mode", { method: "POST", body: JSON.stringify(body) }),
  resetDevice: (id: string) => req<DeviceDetail>(`/api/devices/${id}/reset`, { method: "POST" }),
  updateCredentials: (id: string, body: { snmp_v2?: SnmpV2Config; snmp_v3_users?: SnmpV3User[]; engine_id?: string }) =>
    req<DeviceSummary>(`/api/devices/${id}/credentials`, { method: "PUT", body: JSON.stringify(body) }),
  updateChaos: (id: string, body: DeviceChaosUpdate) =>
    req<DeviceDetail>(`/api/devices/${id}/chaos`, { method: "PUT", body: JSON.stringify(body) }),

  listThresholds: (id: string) => req<ThresholdRule[]>(`/api/devices/${id}/thresholds`),
  upsertThreshold: (id: string, body: ThresholdRuleUpsertRequest) =>
    req<ThresholdRule>(`/api/devices/${id}/thresholds`, { method: "PUT", body: JSON.stringify(body) }),
  deleteThreshold: (id: string, ruleId: string) =>
    req(`/api/devices/${id}/thresholds/${encodeURIComponent(ruleId)}`, { method: "DELETE" }),

  updateControl: (id: string, controlId: string, body: { value: unknown; pin?: boolean; emit_trap?: boolean }) =>
    req<DeviceDetail>(`/api/devices/${id}/controls/${controlId}`, { method: "POST", body: JSON.stringify(body) }),

  listOids: (id: string, search = "") =>
    req<OidEntry[]>(`/api/devices/${id}/oids?search=${encodeURIComponent(search)}`),
  upsertOid: (id: string, body: Partial<OidEntry> & { oid: string; value: unknown }) =>
    req<OidEntry>(`/api/devices/${id}/oids`, { method: "PUT", body: JSON.stringify(body) }),
  unpinOid: (id: string, oid: string) =>
    req<OidEntry>(`/api/devices/${id}/oids/${encodeURIComponent(oid)}/unpin`, { method: "POST" }),
  deleteOid: (id: string, oid: string) =>
    req(`/api/devices/${id}/oids/${encodeURIComponent(oid)}`, { method: "DELETE" }),

  listScenarios: (id: string) => req<ScenarioDefinition[]>(`/api/devices/${id}/scenarios`),
  triggerScenario: (
    id: string,
    scId: string,
    opts: { emit_trap?: boolean; duration_sec?: number | null; flap_interval_sec?: number | null } = {}
  ) =>
    req<{
      device: DeviceDetail;
      traps_sent: TrapLogEntry[];
      flapping?: boolean;
      auto_recover_at?: string | null;
    }>(
      `/api/devices/${id}/scenarios/${scId}/trigger`,
      {
        method: "POST",
        body: JSON.stringify({
          emit_trap: opts.emit_trap ?? true,
          ...(opts.duration_sec ? { duration_sec: opts.duration_sec } : {}),
          ...(opts.flap_interval_sec ? { flap_interval_sec: opts.flap_interval_sec } : {}),
        }),
      }
    ),
  recoverScenario: (id: string, scId: string, emit_trap = true) =>
    req<{ device: DeviceDetail; traps_sent: TrapLogEntry[] }>(
      `/api/devices/${id}/scenarios/${scId}/recover`,
      { method: "POST", body: JSON.stringify({ emit_trap }) }
    ),

  selfPoll: (id: string, body: { operation: "GET" | "WALK"; oid: string; version: "v2c" | "v3"; community?: string; username?: string }) =>
    req<SelfPollResponse>(`/api/devices/${id}/poll`, { method: "POST", body: JSON.stringify(body) }),

  pollLogs: (deviceId = "") =>
    req<PollEvent[]>(`/api/devices/logs/polls${deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : ""}`),
  clearPollLogs: () => req("/api/devices/logs/polls", { method: "DELETE" }),

  listDestinations: () => req<TrapDestination[]>("/api/traps/destinations"),
  upsertDestination: (dest: TrapDestination) =>
    req<TrapDestination>("/api/traps/destinations", { method: "PUT", body: JSON.stringify(dest) }),
  deleteDestination: (id: string) => req(`/api/traps/destinations/${id}`, { method: "DELETE" }),
  listTrapTemplates: (deviceId: string) => req<TrapTemplate[]>(`/api/traps/templates/${deviceId}`),
  sendTemplateTrap: (body: {
    device_id: string;
    template_id: string;
    destination_ids?: string[];
    override_varbinds?: TrapVarBind[];
    repeat_count?: number;
    interval_ms?: number;
  }) => req<TrapLogEntry[]>("/api/traps/send", { method: "POST", body: JSON.stringify(body) }),
  sendCustomTrap: (body: {
    device_id: string;
    trap_oid: string;
    varbinds: TrapVarBind[];
    destination_ids?: string[];
    repeat_count?: number;
    interval_ms?: number;
  }) => req<TrapLogEntry[]>("/api/traps/send/custom", { method: "POST", body: JSON.stringify(body) }),
  trapLogs: () => req<TrapLogEntry[]>("/api/traps/logs"),
  clearTrapLogs: () => req("/api/traps/logs", { method: "DELETE" }),
  trapReceiverStatus: () => req<{ running: boolean; port: number; enabled: boolean }>("/api/traps/receiver/status"),

  listProfiles: () => req<ProfileSummary[]>("/api/profiles"),
  getProfileYaml: (id: string) => req<{ id: string; yaml_content: string }>(`/api/profiles/${id}`),
  saveProfileYaml: (id: string, yaml_content: string, reload_devices = false) =>
    req<{ id: string; oid_count: number; reloaded_devices?: string[] }>(`/api/profiles/${id}`, {
      method: "PUT",
      body: JSON.stringify({ yaml_content, reload_devices }),
    }),
  importProfileWalk: (body: {
    profile_id: string;
    content: string;
    format?: "auto" | "snmpwalk" | "snmprec";
    vendor?: string;
    device_type?: string;
    platform?: string;
    default_port?: number;
    overwrite?: boolean;
  }) =>
    req<{
      id: string;
      format: "snmpwalk" | "snmprec";
      vendor: string;
      device_type: string;
      platform: string;
      sys_object_id: string;
      oid_count: number;
      skipped_lines: number;
      warnings: string[];
    }>("/api/profiles/import", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  reloadProfile: (id: string) =>
    req<{ profile_id: string; reloaded_devices: string[] }>(`/api/profiles/${id}/reload`, {
      method: "POST",
    }),
  deleteProfile: (id: string) => req(`/api/profiles/${id}`, { method: "DELETE" }),

  logStatus: () => req<LogStatusResponse>("/api/logs/status"),
  tailLogFile: (file: "snmp_traffic" | "simulator" = "snmp_traffic", lines = 150, agent = "") =>
    req<LogTailResponse>(
      `/api/logs/tail?file=${file}&lines=${lines}${agent ? `&agent=${encodeURIComponent(agent)}` : ""}`
    ),
  downloadLogFile: (file: "snmp_traffic" | "simulator" = "snmp_traffic", maxLines = 5000, agent = "") =>
    reqText(
      `/api/logs/download?file=${file}&max_lines=${maxLines}${agent ? `&agent=${encodeURIComponent(agent)}` : ""}`
    ),

  getSettings: () => req<SettingsSnapshot>("/api/settings"),
  updateRuntimeSettings: (body: RuntimeSettingsUpdate) =>
    req<{ updated: Record<string, unknown>; settings: SettingsSnapshot }>("/api/settings/runtime", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  updateLoggingSettings: (body: LoggingSettingsUpdate) =>
    req<{
      updated: {
        level: string;
        pysnmp_debug: string;
        agent_results: { url: string; ok: boolean; error?: string | null }[];
      };
      settings: SettingsSnapshot;
    }>("/api/settings/logging", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  exportLabConfig: () => req<LabConfigBundle>("/api/settings/export"),
  importLabConfig: (body: {
    devices?: Record<string, unknown>[] | null;
    trap_destinations?: Record<string, unknown>[] | null;
    device_state?: Record<string, unknown> | null;
    settings?: Record<string, unknown> | null;
    replace_existing?: boolean;
  }) =>
    req<{
      summary: {
        imported_devices: number;
        imported_traps: number;
        imported_device_state: boolean;
        imported_settings: boolean;
      };
      settings: SettingsSnapshot;
    }>("/api/settings/import", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  resetConfig: (scope: ConfigResetScope) =>
    req<{
      result: { scope: ConfigResetScope; removed_files: string[] };
      settings: SettingsSnapshot;
    }>("/api/settings/reset", {
      method: "POST",
      body: JSON.stringify({ scope }),
    }),
};

export type WsStatus = "connecting" | "connected" | "reconnecting" | "offline";

export interface WsConnectionHandle {
  close: () => void;
  reconnect: () => void;
}

export function connectWs(
  onMessage: (msg: { type: string; data?: unknown }) => void,
  opts?: {
    onStatusChange?: (status: WsStatus) => void;
    onAuthError?: () => void;
  }
): WsConnectionHandle {
  let closed = false;
  let retryDelayMs = 1000;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const open = (isRetry: boolean) => {
    if (closed) return;
    clearTimer();
    opts?.onStatusChange?.(isRetry ? "reconnecting" : "connecting");

    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const token = getAdminToken();
    // Pass admin token via WebSocket subprotocol instead of URL query string to avoid log/history leaks
    const ws = token
      ? new WebSocket(`${proto}://${window.location.host}/ws`, [`netsim-token.${token}`])
      : new WebSocket(`${proto}://${window.location.host}/ws`);
    socket = ws;

    ws.onopen = () => {
      if (socket !== ws) return;
      retryDelayMs = 1000;
      opts?.onStatusChange?.("connected");
    };

    ws.onmessage = (ev) => {
      if (socket !== ws) return;
      try {
        onMessage(JSON.parse(ev.data));
      } catch {
        // ignore malformed messages
      }
    };

    ws.onclose = (ev) => {
      if (socket !== ws) return;
      socket = null;
      if (closed) {
        opts?.onStatusChange?.("offline");
        return;
      }
      if (ev.code === 4401) {
        opts?.onStatusChange?.("offline");
        opts?.onAuthError?.();
        return;
      }
      opts?.onStatusChange?.("reconnecting");
      timer = setTimeout(() => {
        retryDelayMs = Math.min(retryDelayMs * 2, 15000);
        open(true);
      }, retryDelayMs);
    };

    ws.onerror = () => {
      // onclose will trigger reconnection backoff
    };
  };

  open(false);

  return {
    close: () => {
      closed = true;
      clearTimer();
      if (socket) {
        const old = socket;
        socket = null;
        old.close();
      }
      opts?.onStatusChange?.("offline");
    },
    reconnect: () => {
      if (closed) return;
      clearTimer();
      retryDelayMs = 1000;
      if (socket) {
        const old = socket;
        socket = null;
        old.close();
      }
      open(true);
    },
  };
}
