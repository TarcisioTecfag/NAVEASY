// Chrome DevTools Protocol (CDP 1.3) Network Capture, Fetch Interception Coordinator,
// 50ms IPC Batching, Throttling/Cache Control, TLS & API Security Audit Runner,
// and Unified Runtime/Log Console Capture (v2).
// Pure TypeScript against CdpDebuggerLike — zero direct Electron imports so it integrates
// cleanly with WebContents.debugger and stays unit-testable in Vitest.

import {
  NETWORK_CONDITION_PRESETS,
  type CdpDebuggerLike,
  type ConsoleEntry,
  type ConsoleLevel,
  type FetchRequestPausedParams,
  type ICdpNetworkManager,
  type IMockEngine,
  type JwtDecodeResult,
  type NetworkConditionPresetId,
  type NetworkEntry,
  type NetworkHeader,
  type SecurityAuditApiResponseInput,
  type SecurityAuditCookieInput,
  type SecurityAuditReport,
  type SecurityAuditSubresourceInput,
  type TlsSecurityDetails,
} from '../shared/types';
import { auditPageSecurity, extractJwtsFromHeaders } from './securityAuditor';

export interface CdpNetworkManagerOptions {
  mockEngine: IMockEngine;
  maxEntries?: number;
  maxConsoleEntries?: number;
  maxBodyBytes?: number;
  /** Interval (ms) for coalesced onNetworkBatch emissions (default: 50ms). */
  batchIntervalMs?: number;
  /** Maximum time (ms) to wait for a CDP sendCommand call before rejecting with timeout. */
  commandTimeoutMs?: number;
  /** Maximum time (ms) to wait for domain enablement during attach or ensureDomainsEnabled. */
  domainEnableTimeoutMs?: number;
}

export class CdpCommandTimeoutError extends Error {
  readonly code = 'CDP_COMMAND_TIMEOUT';
  readonly method: string;
  readonly timeoutMs: number;

  constructor(method: string, timeoutMs: number) {
    super(`CDP command "${method}" timed out after ${timeoutMs}ms`);
    this.name = 'CdpCommandTimeoutError';
    this.method = method;
    this.timeoutMs = timeoutMs;
  }
}

interface PageAuditState {
  url: string;
  mainDocumentRequestId: string | null;
  headers: NetworkHeader[];
  setCookieHeaders: string[];
  subresources: SecurityAuditSubresourceInput[];
  tls: TlsSecurityDetails | null;
  apiResponses: Map<string, SecurityAuditApiResponseInput>;
}

interface PendingMockRecord {
  ruleId: string;
  ruleName: string;
  url: string;
  method: string;
  networkId?: string;
  statusCode?: number;
  responseBody?: string;
  responseHeaders?: NetworkHeader[];
  recordedAt: number;
}

interface AttachedViewportContext {
  viewportId: string;
  profileId: string;
  debuggerClient: CdpDebuggerLike;
  networkEnabled: boolean;
  networkEnableInFlight: Promise<boolean> | null;
  pageEnabled: boolean;
  pageEnableInFlight: Promise<boolean> | null;
  runtimeEnabled: boolean;
  runtimeEnableInFlight: Promise<boolean> | null;
  logEnabled: boolean;
  logEnableInFlight: Promise<boolean> | null;
  fetchEnabled: boolean;
  fetchSyncInFlight: Promise<void> | null;
  networkCondition: NetworkConditionPresetId;
  cacheDisabled: boolean;
  disposed: boolean;
  mainFrameId: string | null;
  activeRequests: Map<string, NetworkEntry>;
  requestStartMonotonic: Map<string, number>;
  pendingMocksByNetworkId: Map<string, PendingMockRecord>;
  pendingMocksByUrl: PendingMockRecord[];
  mockFallbacksByEntryId: Map<
    string,
    { responseBody?: string; responseHeaders?: NetworkHeader[]; statusCode?: number }
  >;
  pageAudit: PageAuditState;
  auditTimer: ReturnType<typeof setTimeout> | null;
  pendingTimers: Set<() => void>;
  onMessage: (
    event: unknown,
    method: string,
    params: Record<string, unknown>,
  ) => void;
  onDetach: (event: unknown, reason: string) => void;
}

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_MAX_CONSOLE_ENTRIES = 500;
const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_BATCH_INTERVAL_MS = 50;
const DEFAULT_COMMAND_TIMEOUT_MS = 2500;
const DEFAULT_DOMAIN_ENABLE_TIMEOUT_MS = 400;
const MAX_SUBRESOURCES_PER_PAGE = 500;
const MAX_API_RESPONSES_PER_PAGE = 200;
const MAX_CONSOLE_TEXT_CHARS = 4096;
const AUDIT_DEBOUNCE_MS = 180;
const MOCK_CORRELATION_TTL_MS = 30_000;

const BINARY_MIME_PREFIXES = ['image/', 'video/', 'audio/', 'font/'];
const BINARY_MIME_EXACT = new Set([
  'application/octet-stream',
  'application/pdf',
  'application/zip',
  'application/gzip',
  'application/x-gzip',
  'application/wasm',
  'application/vnd.ms-fontobject',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  const handle = timer as unknown as { unref?: () => void };
  if (typeof handle.unref === 'function') {
    handle.unref();
  }
}

function recordHeadersToList(raw: unknown): NetworkHeader[] {
  if (!isRecord(raw)) return [];
  const list: NetworkHeader[] = [];
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== 'string') continue;
    const trimmedName = name.trim();
    if (!trimmedName) continue;
    if (trimmedName.toLowerCase() === 'set-cookie') {
      for (const line of value.split(/\r?\n/)) {
        const trimmedLine = line.trim();
        if (trimmedLine) {
          list.push({ name: trimmedName, value: trimmedLine });
        }
      }
    } else {
      list.push({ name: trimmedName, value });
    }
  }
  return list;
}

function mergeHeaders(
  existing: NetworkHeader[],
  incoming: NetworkHeader[],
): NetworkHeader[] {
  if (incoming.length === 0) return existing;
  const result = existing.map((h) => ({ ...h }));
  const nonCookieIndex = new Map<string, number>();

  for (let i = 0; i < result.length; i += 1) {
    const key = result[i].name.toLowerCase();
    if (key !== 'set-cookie') {
      nonCookieIndex.set(key, i);
    }
  }

  for (const h of incoming) {
    const lower = h.name.toLowerCase();
    if (lower === 'set-cookie') {
      const exists = result.some(
        (e) => e.name.toLowerCase() === 'set-cookie' && e.value === h.value,
      );
      if (!exists) {
        result.push({ name: h.name, value: h.value });
      }
      continue;
    }

    const existingIdx = nonCookieIndex.get(lower);
    if (existingIdx !== undefined) {
      result[existingIdx] = { name: h.name, value: h.value };
    } else {
      nonCookieIndex.set(lower, result.length);
      result.push({ name: h.name, value: h.value });
    }
  }

  return result;
}

function mergeJwts(
  existing: JwtDecodeResult[],
  incoming: JwtDecodeResult[],
): JwtDecodeResult[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((j) => j.raw));
  const merged = [...existing];
  for (const jwt of incoming) {
    if (!seen.has(jwt.raw)) {
      seen.add(jwt.raw);
      merged.push(jwt);
    }
  }
  return merged;
}

function shouldSkipBodyPreview(
  mimeType: string | undefined,
  resourceType: string,
  encodedDataLength: number | undefined,
  maxBodyBytes: number,
  mocked: boolean,
): boolean {
  if (mocked) return false;

  const lowerType = resourceType.toLowerCase();
  if (lowerType === 'image' || lowerType === 'media' || lowerType === 'font') {
    return true;
  }

  const lowerMime = (mimeType ?? '').split(';')[0].trim().toLowerCase();
  if (lowerMime) {
    if (BINARY_MIME_EXACT.has(lowerMime)) {
      return true;
    }
    if (BINARY_MIME_PREFIXES.some((prefix) => lowerMime.startsWith(prefix))) {
      return true;
    }
  }

  if (
    typeof encodedDataLength === 'number' &&
    encodedDataLength > maxBodyBytes * 8
  ) {
    return true;
  }

  return false;
}

function truncateBody(
  body: string,
  maxBytes: number,
): { preview: string; truncated: boolean } {
  const byteLen = Buffer.byteLength(body, 'utf8');
  if (byteLen <= maxBytes) {
    return { preview: body, truncated: false };
  }
  const sliced = Buffer.from(body, 'utf8')
    .subarray(0, maxBytes)
    .toString('utf8');
  return { preview: sliced, truncated: true };
}

function cloneEntry(entry: NetworkEntry): NetworkEntry {
  return {
    ...entry,
    requestHeaders: entry.requestHeaders.map((h) => ({ ...h })),
    responseHeaders: entry.responseHeaders.map((h) => ({ ...h })),
    jwts: entry.jwts.map((j) => ({
      ...j,
      claims: { ...j.claims },
      warnings: [...j.warnings],
    })),
  };
}

function cloneConsoleEntry(entry: ConsoleEntry): ConsoleEntry {
  return { ...entry };
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function extractTlsSecurityDetails(raw: unknown): TlsSecurityDetails | null {
  if (!isRecord(raw)) return null;
  const protocol = typeof raw.protocol === 'string' ? raw.protocol : '';
  const cipher = typeof raw.cipher === 'string' ? raw.cipher : '';
  const subjectName = typeof raw.subjectName === 'string' ? raw.subjectName : '';
  const issuer = typeof raw.issuer === 'string' ? raw.issuer : '';
  if (!protocol && !subjectName && !issuer) return null;

  const sanList = Array.isArray(raw.sanList)
    ? raw.sanList.filter((item): item is string => typeof item === 'string')
    : [];

  return {
    protocol: protocol || 'Unknown',
    cipher: cipher || 'Unknown',
    keyExchange:
      typeof raw.keyExchange === 'string' && raw.keyExchange
        ? raw.keyExchange
        : undefined,
    keyExchangeGroup:
      typeof raw.keyExchangeGroup === 'string' && raw.keyExchangeGroup
        ? raw.keyExchangeGroup
        : undefined,
    subjectName: subjectName || 'Unknown',
    issuer: issuer || 'Unknown',
    sanList,
    validFrom: typeof raw.validFrom === 'number' ? raw.validFrom : 0,
    validTo: typeof raw.validTo === 'number' ? raw.validTo : 0,
  };
}

function formatRemoteObject(arg: unknown): string {
  if (!isRecord(arg)) return String(arg);
  if (typeof arg.value === 'string') return arg.value;
  if (
    typeof arg.value === 'number' ||
    typeof arg.value === 'boolean' ||
    arg.value === null
  ) {
    return String(arg.value);
  }
  if (arg.type === 'undefined') return 'undefined';
  if (typeof arg.unserializableValue === 'string') {
    return arg.unserializableValue;
  }
  if (isRecord(arg.preview) && Array.isArray(arg.preview.properties)) {
    const props = arg.preview.properties
      .filter((p): p is Record<string, unknown> => isRecord(p))
      .slice(0, 12)
      .map((p) => {
        const name = typeof p.name === 'string' ? p.name : '';
        const val = typeof p.value === 'string' ? p.value : String(p.type ?? '');
        return name ? `${name}: ${val}` : val;
      });
    const suffix = arg.preview.overflow ? ', ...' : '';
    const isArray = arg.subtype === 'array';
    return isArray
      ? `[${props.join(', ')}${suffix}]`
      : `{${props.join(', ')}${suffix}}`;
  }
  if (typeof arg.description === 'string') {
    return arg.description;
  }
  return typeof arg.type === 'string' ? `[${arg.type}]` : '';
}

function formatCdpStackTrace(rawStack: unknown): {
  url?: string;
  lineNumber?: number;
  stackTrace?: string;
} {
  if (!isRecord(rawStack) || !Array.isArray(rawStack.callFrames)) {
    return {};
  }
  const frames = rawStack.callFrames.filter((f): f is Record<string, unknown> =>
    isRecord(f),
  );
  if (frames.length === 0) return {};

  const first = frames[0];
  const url =
    typeof first.url === 'string' && first.url ? first.url : undefined;
  const lineNumber =
    typeof first.lineNumber === 'number' ? first.lineNumber + 1 : undefined;

  const lines = frames.slice(0, 12).map((frame) => {
    const fn =
      typeof frame.functionName === 'string' && frame.functionName
        ? frame.functionName
        : '(anonymous)';
    const file =
      typeof frame.url === 'string' && frame.url ? frame.url : '<unknown>';
    const ln =
      typeof frame.lineNumber === 'number' ? frame.lineNumber + 1 : 0;
    const col =
      typeof frame.columnNumber === 'number' ? frame.columnNumber + 1 : 0;
    return `at ${fn} (${file}:${ln}:${col})`;
  });

  return {
    url,
    lineNumber,
    stackTrace: lines.join('\n'),
  };
}

function normalizeCdpTimestampMs(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return Date.now();
  }
  // CDP Runtime/Log timestamps may be milliseconds (> 1e12) or seconds
  return raw > 1e12 ? Math.round(raw) : Math.round(raw * 1000);
}

function mapConsoleApiLevel(rawType: unknown): ConsoleLevel {
  const t = typeof rawType === 'string' ? rawType.toLowerCase() : 'log';
  switch (t) {
    case 'error':
    case 'assert':
      return 'error';
    case 'warning':
    case 'warn':
      return 'warn';
    case 'info':
      return 'info';
    case 'debug':
    case 'trace':
    case 'dir':
    case 'table':
      return 'debug';
    default:
      return 'log';
  }
}

function mapLogDomainLevel(rawLevel: unknown): ConsoleLevel {
  const l = typeof rawLevel === 'string' ? rawLevel.toLowerCase() : 'info';
  switch (l) {
    case 'error':
      return 'error';
    case 'warning':
      return 'warn';
    case 'verbose':
      return 'debug';
    case 'info':
      return 'info';
    default:
      return 'log';
  }
}

export class CdpNetworkManager implements ICdpNetworkManager {
  private readonly mockEngine: IMockEngine;
  private readonly maxEntries: number;
  private readonly maxConsoleEntries: number;
  private readonly maxBodyBytes: number;
  private readonly batchIntervalMs: number;
  private readonly commandTimeoutMs: number;
  private readonly domainEnableTimeoutMs: number;

  private readonly viewports = new Map<string, AttachedViewportContext>();
  private readonly entries: NetworkEntry[] = [];
  private readonly consoleEntries: ConsoleEntry[] = [];
  private readonly securityReports = new Map<string, SecurityAuditReport>();

  private globalNetworkCondition: NetworkConditionPresetId = 'online';
  private globalCacheDisabled = false;

  private readonly entryListeners = new Set<(entry: NetworkEntry) => void>();
  private readonly batchListeners = new Set<(entries: NetworkEntry[]) => void>();
  private readonly clearedListeners = new Set<
    (payload: { viewportId?: string }) => void
  >();
  private readonly securityReportListeners = new Set<
    (report: SecurityAuditReport) => void
  >();
  private readonly consoleListeners = new Set<(entry: ConsoleEntry) => void>();
  private readonly consoleClearedListeners = new Set<
    (payload: { viewportId?: string }) => void
  >();

  private readonly pendingBatch = new Map<string, NetworkEntry>();
  private batchTimer: ReturnType<typeof setTimeout> | null = null;

  private entrySeq = 0;
  private consoleSeq = 0;
  private unsubscribeMockRules: (() => void) | null = null;

  constructor(options: CdpNetworkManagerOptions) {
    this.mockEngine = options.mockEngine;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.maxConsoleEntries = Math.max(
      1,
      options.maxConsoleEntries ?? DEFAULT_MAX_CONSOLE_ENTRIES,
    );
    this.maxBodyBytes = Math.max(
      1024,
      options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
    );
    this.batchIntervalMs = Math.max(
      10,
      options.batchIntervalMs ?? DEFAULT_BATCH_INTERVAL_MS,
    );
    this.commandTimeoutMs = Math.max(
      50,
      options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
    );
    this.domainEnableTimeoutMs = Math.max(
      25,
      options.domainEnableTimeoutMs ?? DEFAULT_DOMAIN_ENABLE_TIMEOUT_MS,
    );

    this.unsubscribeMockRules = this.mockEngine.onRulesChanged(() => {
      void this.syncFetchInterception();
    });
  }

  onNetworkEntry(listener: (entry: NetworkEntry) => void): () => void {
    this.entryListeners.add(listener);
    return () => {
      this.entryListeners.delete(listener);
    };
  }

  onNetworkBatch(listener: (entries: NetworkEntry[]) => void): () => void {
    this.batchListeners.add(listener);
    return () => {
      this.batchListeners.delete(listener);
    };
  }

  onNetworkCleared(
    listener: (payload: { viewportId?: string }) => void,
  ): () => void {
    this.clearedListeners.add(listener);
    return () => {
      this.clearedListeners.delete(listener);
    };
  }

  onSecurityReport(
    listener: (report: SecurityAuditReport) => void,
  ): () => void {
    this.securityReportListeners.add(listener);
    return () => {
      this.securityReportListeners.delete(listener);
    };
  }

  onConsoleEntry(listener: (entry: ConsoleEntry) => void): () => void {
    this.consoleListeners.add(listener);
    return () => {
      this.consoleListeners.delete(listener);
    };
  }

  onConsoleCleared(
    listener: (payload: { viewportId?: string }) => void,
  ): () => void {
    this.consoleClearedListeners.add(listener);
    return () => {
      this.consoleClearedListeners.delete(listener);
    };
  }

  private flushBatch(): void {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    if (this.pendingBatch.size === 0 || this.batchListeners.size === 0) {
      this.pendingBatch.clear();
      return;
    }
    const batch = Array.from(this.pendingBatch.values()).map(cloneEntry);
    this.pendingBatch.clear();
    for (const listener of this.batchListeners) {
      try {
        listener(batch);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  private emitEntry(entry: NetworkEntry): void {
    const snapshot = cloneEntry(entry);

    if (this.entryListeners.size > 0) {
      for (const listener of this.entryListeners) {
        try {
          listener(snapshot);
        } catch {
          // Isolate subscriber exceptions
        }
      }
    }

    if (this.batchListeners.size > 0) {
      this.pendingBatch.set(snapshot.id, snapshot);
      if (!this.batchTimer) {
        this.batchTimer = setTimeout(() => {
          this.flushBatch();
        }, this.batchIntervalMs);
        unrefTimer(this.batchTimer);
      }
    }
  }

  private emitCleared(viewportId?: string): void {
    const payload = viewportId ? { viewportId } : {};
    for (const listener of this.clearedListeners) {
      try {
        listener(payload);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  private emitSecurityReport(report: SecurityAuditReport): void {
    for (const listener of this.securityReportListeners) {
      try {
        listener(report);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  private emitConsoleEntry(entry: ConsoleEntry): void {
    const snapshot = cloneConsoleEntry(entry);
    for (const listener of this.consoleListeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  private emitConsoleCleared(viewportId?: string): void {
    const payload = viewportId ? { viewportId } : {};
    for (const listener of this.consoleClearedListeners) {
      try {
        listener(payload);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  private createEmptyPageAudit(): PageAuditState {
    return {
      url: '',
      mainDocumentRequestId: null,
      headers: [],
      setCookieHeaders: [],
      subresources: [],
      tls: null,
      apiResponses: new Map(),
    };
  }

  private cancelPendingTimers(ctx: AttachedViewportContext): void {
    for (const cancel of Array.from(ctx.pendingTimers)) {
      cancel();
    }
    ctx.pendingTimers.clear();
  }

  private raceWithTimeout<T>(
    ctx: AttachedViewportContext,
    promise: Promise<T>,
    timeoutMs: number,
    onTimeout: () => Error | T,
    rejectOnTimeout: boolean,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;

      const cleanup = (): void => {
        clearTimeout(timer);
        ctx.pendingTimers.delete(cancel);
      };

      const cancel = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        if (rejectOnTimeout) {
          reject(
            new Error(`CDP debugger detached for viewport "${ctx.viewportId}"`),
          );
        } else {
          resolve(onTimeout() as T);
        }
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        if (rejectOnTimeout) {
          reject(onTimeout() as Error);
        } else {
          resolve(onTimeout() as T);
        }
      }, timeoutMs);
      unrefTimer(timer);
      ctx.pendingTimers.add(cancel);

      promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        },
      );
    });
  }

  private sendWithTimeout(
    ctx: AttachedViewportContext,
    method: string,
    params: Record<string, unknown> | undefined,
    timeoutMs: number,
  ): Promise<unknown> {
    if (ctx.disposed || !ctx.debuggerClient.isAttached()) {
      return Promise.reject(
        new Error(
          `CDP debugger is not attached for viewport "${ctx.viewportId}"`,
        ),
      );
    }

    let rawPromise: Promise<unknown>;
    try {
      rawPromise = Promise.resolve(
        ctx.debuggerClient.sendCommand(method, params),
      );
    } catch (err) {
      return Promise.reject(err);
    }

    rawPromise.catch(() => {});

    return this.raceWithTimeout(
      ctx,
      rawPromise,
      timeoutMs,
      () => new CdpCommandTimeoutError(method, timeoutMs),
      true,
    );
  }

  private enableDomain(
    ctx: AttachedViewportContext,
    flagKey: 'networkEnabled' | 'pageEnabled' | 'runtimeEnabled' | 'logEnabled',
    inFlightKey:
      | 'networkEnableInFlight'
      | 'pageEnableInFlight'
      | 'runtimeEnableInFlight'
      | 'logEnableInFlight',
    method: string,
    params: Record<string, unknown> | undefined,
    timeoutMs: number,
  ): Promise<boolean> {
    if (ctx.disposed || !ctx.debuggerClient.isAttached()) {
      return Promise.resolve(false);
    }
    if (ctx[flagKey]) {
      return Promise.resolve(true);
    }

    if (!ctx[inFlightKey]) {
      let cmdPromise: Promise<unknown>;
      try {
        cmdPromise = Promise.resolve(
          ctx.debuggerClient.sendCommand(method, params),
        );
      } catch {
        return Promise.resolve(false);
      }

      const tracked = cmdPromise
        .then(() => {
          if (!ctx.disposed) {
            ctx[flagKey] = true;
          }
          if (ctx[inFlightKey] === tracked) {
            ctx[inFlightKey] = null;
          }
          return true;
        })
        .catch(() => {
          if (ctx[inFlightKey] === tracked) {
            ctx[inFlightKey] = null;
          }
          return false;
        });

      ctx[inFlightKey] = tracked;
    }

    return this.raceWithTimeout<boolean>(
      ctx,
      ctx[inFlightKey]!,
      timeoutMs,
      () => false,
      false,
    );
  }

  async attachViewport(
    viewportId: string,
    profileId: string,
    debuggerClient: CdpDebuggerLike,
  ): Promise<void> {
    if (this.viewports.has(viewportId)) {
      this.detachViewport(viewportId);
    }

    // Safely attach CDP 1.3 only if not already attached (shared with ViewportManager Emulation.*)
    if (!debuggerClient.isAttached()) {
      debuggerClient.attach('1.3');
    }

    const ctx: AttachedViewportContext = {
      viewportId,
      profileId,
      debuggerClient,
      networkEnabled: false,
      networkEnableInFlight: null,
      pageEnabled: false,
      pageEnableInFlight: null,
      runtimeEnabled: false,
      runtimeEnableInFlight: null,
      logEnabled: false,
      logEnableInFlight: null,
      fetchEnabled: false,
      fetchSyncInFlight: null,
      networkCondition: this.globalNetworkCondition,
      cacheDisabled: this.globalCacheDisabled,
      disposed: false,
      mainFrameId: null,
      activeRequests: new Map(),
      requestStartMonotonic: new Map(),
      pendingMocksByNetworkId: new Map(),
      pendingMocksByUrl: [],
      mockFallbacksByEntryId: new Map(),
      pageAudit: this.createEmptyPageAudit(),
      auditTimer: null,
      pendingTimers: new Set(),
      onMessage: (_event, method, params) => {
        if (ctx.disposed) return;
        this.handleDebuggerMessage(ctx, method, params ?? {});
      },
      onDetach: () => {
        ctx.networkEnabled = false;
        ctx.networkEnableInFlight = null;
        ctx.pageEnabled = false;
        ctx.pageEnableInFlight = null;
        ctx.runtimeEnabled = false;
        ctx.runtimeEnableInFlight = null;
        ctx.logEnabled = false;
        ctx.logEnableInFlight = null;
        ctx.fetchEnabled = false;
        ctx.fetchSyncInFlight = null;
        if (ctx.auditTimer) {
          clearTimeout(ctx.auditTimer);
          ctx.auditTimer = null;
        }
        this.cancelPendingTimers(ctx);
      },
    };

    this.viewports.set(viewportId, ctx);
    debuggerClient.on('message', ctx.onMessage);
    debuggerClient.on('detach', ctx.onDetach);

    // Enable CDP domains in parallel with bounded timeout so empty WebContentsViews never hang
    await this.ensureDomainsEnabledForContext(ctx);

    // Apply any active global network throttling / cache override to the newly attached viewport
    if (ctx.networkCondition !== 'online') {
      await this.applyNetworkConditionsToViewport(ctx, ctx.networkCondition);
    }
    if (ctx.cacheDisabled) {
      await this.applyCacheDisabledToViewport(ctx, true);
    }
  }

  /**
   * Idempotently ensures Network, Page, Runtime, Log, and Fetch (when mocks are active)
   * domains are enabled for a viewport without hanging if the renderer target is not ready yet.
   */
  async ensureDomainsEnabled(viewportId: string): Promise<void> {
    const ctx = this.viewports.get(viewportId);
    if (!ctx || ctx.disposed) return;
    if (!ctx.debuggerClient.isAttached()) {
      try {
        ctx.debuggerClient.attach('1.3');
      } catch {
        return;
      }
    }
    await this.ensureDomainsEnabledForContext(ctx);
  }

  private async ensureDomainsEnabledForContext(
    ctx: AttachedViewportContext,
  ): Promise<void> {
    if (ctx.disposed || !ctx.debuggerClient.isAttached()) {
      return;
    }
    await Promise.all([
      this.enableDomain(
        ctx,
        'networkEnabled',
        'networkEnableInFlight',
        'Network.enable',
        { maxPostDataSize: 65536 },
        this.domainEnableTimeoutMs,
      ),
      this.enableDomain(
        ctx,
        'pageEnabled',
        'pageEnableInFlight',
        'Page.enable',
        undefined,
        this.domainEnableTimeoutMs,
      ),
      this.enableDomain(
        ctx,
        'runtimeEnabled',
        'runtimeEnableInFlight',
        'Runtime.enable',
        undefined,
        this.domainEnableTimeoutMs,
      ),
      this.enableDomain(
        ctx,
        'logEnabled',
        'logEnableInFlight',
        'Log.enable',
        undefined,
        this.domainEnableTimeoutMs,
      ),
      this.syncFetchForViewport(ctx),
    ]);
  }

  detachViewport(viewportId: string): void {
    const ctx = this.viewports.get(viewportId);
    if (!ctx) return;

    ctx.disposed = true;
    ctx.networkEnabled = false;
    ctx.networkEnableInFlight = null;
    ctx.pageEnabled = false;
    ctx.pageEnableInFlight = null;
    ctx.runtimeEnabled = false;
    ctx.runtimeEnableInFlight = null;
    ctx.logEnabled = false;
    ctx.logEnableInFlight = null;
    ctx.fetchEnabled = false;
    ctx.fetchSyncInFlight = null;

    if (ctx.auditTimer) {
      clearTimeout(ctx.auditTimer);
      ctx.auditTimer = null;
    }
    this.cancelPendingTimers(ctx);

    this.viewports.delete(viewportId);
    this.securityReports.delete(viewportId);

    try {
      ctx.debuggerClient.removeListener?.(
        'message',
        ctx.onMessage as (...args: unknown[]) => void,
      );
      ctx.debuggerClient.removeListener?.(
        'detach',
        ctx.onDetach as (...args: unknown[]) => void,
      );
    } catch {
      // Ignore listener removal errors
    }

    try {
      if (ctx.debuggerClient.isAttached()) {
        ctx.debuggerClient.detach();
      }
    } catch {
      // Ignore detach errors on destroyed webContents
    }
  }

  async sendCommand(
    viewportId: string,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    const ctx = this.viewports.get(viewportId);
    if (!ctx || ctx.disposed || !ctx.debuggerClient.isAttached()) {
      throw new Error(
        `CDP debugger is not attached for viewport "${viewportId}"`,
      );
    }
    return this.sendWithTimeout(ctx, method, params, this.commandTimeoutMs);
  }

  private async safeSendCommand(
    ctx: AttachedViewportContext,
    method: string,
    params?: Record<string, unknown>,
    timeoutMs: number = this.commandTimeoutMs,
  ): Promise<unknown> {
    if (ctx.disposed || !ctx.debuggerClient.isAttached()) {
      return undefined;
    }
    return this.sendWithTimeout(ctx, method, params, timeoutMs);
  }

  async syncFetchInterception(): Promise<void> {
    const tasks: Array<Promise<void>> = [];
    for (const ctx of this.viewports.values()) {
      if (!ctx.disposed) {
        tasks.push(this.syncFetchForViewport(ctx));
      }
    }
    await Promise.all(tasks);
  }

  private syncFetchForViewport(ctx: AttachedViewportContext): Promise<void> {
    const run = async (): Promise<void> => {
      if (ctx.disposed || !ctx.debuggerClient.isAttached()) {
        ctx.fetchEnabled = false;
        return;
      }

      const shouldEnable = this.mockEngine.hasActiveRules();
      if (shouldEnable && !ctx.fetchEnabled) {
        try {
          await this.safeSendCommand(ctx, 'Fetch.enable', {
            patterns: [{ urlPattern: '*', requestStage: 'Request' }],
          });
          if (!ctx.disposed) {
            ctx.fetchEnabled = true;
          }
        } catch {
          ctx.fetchEnabled = false;
        }
      } else if (!shouldEnable && ctx.fetchEnabled) {
        try {
          await this.safeSendCommand(ctx, 'Fetch.disable');
        } catch {
          // Ignore if debugger detached or timed out
        }
        ctx.fetchEnabled = false;
      }
    };

    const previous = ctx.fetchSyncInFlight;
    const next = (previous ? previous.then(run, run) : run()).finally(() => {
      if (ctx.fetchSyncInFlight === next) {
        ctx.fetchSyncInFlight = null;
      }
    });
    ctx.fetchSyncInFlight = next;
    return next;
  }

  // ==========================================================================
  // Network Throttling & Cache Control
  // ==========================================================================

  private async applyNetworkConditionsToViewport(
    ctx: AttachedViewportContext,
    presetId: NetworkConditionPresetId,
  ): Promise<void> {
    const preset = NETWORK_CONDITION_PRESETS[presetId];
    if (!preset || ctx.disposed || !ctx.debuggerClient.isAttached()) return;
    try {
      await this.safeSendCommand(ctx, 'Network.emulateNetworkConditions', {
        offline: preset.offline,
        latency: preset.latency,
        downloadThroughput: preset.downloadThroughput,
        uploadThroughput: preset.uploadThroughput,
      });
    } catch {
      // Ignore if target is detached or timed out
    }
  }

  private async applyCacheDisabledToViewport(
    ctx: AttachedViewportContext,
    disabled: boolean,
  ): Promise<void> {
    if (ctx.disposed || !ctx.debuggerClient.isAttached()) return;
    try {
      await this.safeSendCommand(ctx, 'Network.setCacheDisabled', {
        cacheDisabled: Boolean(disabled),
      });
    } catch {
      // Ignore if target is detached or timed out
    }
  }

  async setNetworkConditions(
    viewportId: string | 'all',
    preset: NetworkConditionPresetId,
  ): Promise<void> {
    if (!NETWORK_CONDITION_PRESETS[preset]) {
      throw new Error(`Invalid network condition preset: "${String(preset)}"`);
    }

    if (viewportId === 'all') {
      this.globalNetworkCondition = preset;
      const tasks: Array<Promise<void>> = [];
      for (const ctx of this.viewports.values()) {
        ctx.networkCondition = preset;
        tasks.push(this.applyNetworkConditionsToViewport(ctx, preset));
      }
      await Promise.all(tasks);
      return;
    }

    const ctx = this.viewports.get(viewportId);
    if (!ctx || ctx.disposed) return;
    ctx.networkCondition = preset;
    await this.applyNetworkConditionsToViewport(ctx, preset);
  }

  async setCacheDisabled(
    viewportId: string | 'all',
    disabled: boolean,
  ): Promise<void> {
    const flag = Boolean(disabled);
    if (viewportId === 'all') {
      this.globalCacheDisabled = flag;
      const tasks: Array<Promise<void>> = [];
      for (const ctx of this.viewports.values()) {
        ctx.cacheDisabled = flag;
        tasks.push(this.applyCacheDisabledToViewport(ctx, flag));
      }
      await Promise.all(tasks);
      return;
    }

    const ctx = this.viewports.get(viewportId);
    if (!ctx || ctx.disposed) return;
    ctx.cacheDisabled = flag;
    await this.applyCacheDisabledToViewport(ctx, flag);
  }

  getNetworkCondition(viewportId?: string): NetworkConditionPresetId {
    if (viewportId) {
      const ctx = this.viewports.get(viewportId);
      if (ctx) return ctx.networkCondition;
    }
    return this.globalNetworkCondition;
  }

  isCacheDisabled(viewportId?: string): boolean {
    if (viewportId) {
      const ctx = this.viewports.get(viewportId);
      if (ctx) return ctx.cacheDisabled;
    }
    return this.globalCacheDisabled;
  }

  // ==========================================================================
  // History, Synthetic Entries, Console & Security Reports
  // ==========================================================================

  listEntries(viewportId?: string): NetworkEntry[] {
    const filtered = viewportId
      ? this.entries.filter((e) => e.viewportId === viewportId)
      : this.entries;
    return filtered.map(cloneEntry);
  }

  clearEntries(viewportId?: string): void {
    if (viewportId) {
      for (let i = this.entries.length - 1; i >= 0; i -= 1) {
        if (this.entries[i].viewportId === viewportId) {
          this.pendingBatch.delete(this.entries[i].id);
          this.entries.splice(i, 1);
        }
      }
      const ctx = this.viewports.get(viewportId);
      if (ctx) {
        ctx.activeRequests.clear();
        ctx.requestStartMonotonic.clear();
        ctx.mockFallbacksByEntryId.clear();
      }
    } else {
      this.entries.length = 0;
      this.pendingBatch.clear();
      if (this.batchTimer) {
        clearTimeout(this.batchTimer);
        this.batchTimer = null;
      }
      for (const ctx of this.viewports.values()) {
        ctx.activeRequests.clear();
        ctx.requestStartMonotonic.clear();
        ctx.mockFallbacksByEntryId.clear();
      }
    }
    this.emitCleared(viewportId);
  }

  recordSyntheticEntry(entryInput: Omit<NetworkEntry, 'id'>): NetworkEntry {
    const reqHeaders = (entryInput.requestHeaders ?? []).map((h) => ({ ...h }));
    const resHeaders = (entryInput.responseHeaders ?? []).map((h) => ({ ...h }));
    const existingJwts = entryInput.jwts ?? [];
    const jwts =
      existingJwts.length > 0
        ? existingJwts
        : mergeJwts(
            extractJwtsFromHeaders(reqHeaders),
            extractJwtsFromHeaders(resHeaders),
          );

    const entry: NetworkEntry = {
      ...entryInput,
      id: `net-${++this.entrySeq}`,
      requestHeaders: reqHeaders,
      responseHeaders: resHeaders,
      jwts,
    };

    this.pushEntry(entry);
    this.emitEntry(entry);
    return cloneEntry(entry);
  }

  listConsoleEntries(viewportId?: string): ConsoleEntry[] {
    const filtered = viewportId
      ? this.consoleEntries.filter((e) => e.viewportId === viewportId)
      : this.consoleEntries;
    return filtered.map(cloneConsoleEntry);
  }

  clearConsoleEntries(viewportId?: string): void {
    if (viewportId) {
      for (let i = this.consoleEntries.length - 1; i >= 0; i -= 1) {
        if (this.consoleEntries[i].viewportId === viewportId) {
          this.consoleEntries.splice(i, 1);
        }
      }
    } else {
      this.consoleEntries.length = 0;
    }
    this.emitConsoleCleared(viewportId);
  }

  getSecurityReport(viewportId: string): SecurityAuditReport | null {
    return this.securityReports.get(viewportId) ?? null;
  }

  clearSecurityReport(viewportId?: string): void {
    if (viewportId) {
      this.securityReports.delete(viewportId);
      const ctx = this.viewports.get(viewportId);
      if (ctx) {
        if (ctx.auditTimer) {
          clearTimeout(ctx.auditTimer);
          ctx.auditTimer = null;
        }
        ctx.pageAudit = this.createEmptyPageAudit();
      }
    } else {
      this.securityReports.clear();
      for (const ctx of this.viewports.values()) {
        if (ctx.auditTimer) {
          clearTimeout(ctx.auditTimer);
          ctx.auditTimer = null;
        }
        ctx.pageAudit = this.createEmptyPageAudit();
      }
    }
  }

  async reauditViewport(
    viewportId: string,
  ): Promise<SecurityAuditReport | null> {
    const ctx = this.viewports.get(viewportId);
    if (!ctx || ctx.disposed) {
      return this.securityReports.get(viewportId) ?? null;
    }
    return this.runSecurityAudit(ctx);
  }

  dispose(): void {
    if (this.unsubscribeMockRules) {
      this.unsubscribeMockRules();
      this.unsubscribeMockRules = null;
    }

    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    this.pendingBatch.clear();

    for (const viewportId of Array.from(this.viewports.keys())) {
      this.detachViewport(viewportId);
    }

    this.entries.length = 0;
    this.consoleEntries.length = 0;
    this.securityReports.clear();
    this.entryListeners.clear();
    this.batchListeners.clear();
    this.clearedListeners.clear();
    this.securityReportListeners.clear();
    this.consoleListeners.clear();
    this.consoleClearedListeners.clear();
  }

  // ==========================================================================
  // CDP Event Handling
  // ==========================================================================

  private handleDebuggerMessage(
    ctx: AttachedViewportContext,
    method: string,
    params: Record<string, unknown>,
  ): void {
    if (
      !ctx.networkEnabled &&
      !ctx.networkEnableInFlight &&
      (method === 'Fetch.requestPaused' || method === 'Page.frameNavigated')
    ) {
      void this.enableDomain(
        ctx,
        'networkEnabled',
        'networkEnableInFlight',
        'Network.enable',
        { maxPostDataSize: 65536 },
        this.domainEnableTimeoutMs,
      );
    }

    switch (method) {
      case 'Fetch.requestPaused':
        void this.handleFetchRequestPaused(ctx, params);
        break;
      case 'Network.requestWillBeSent':
        this.handleRequestWillBeSent(ctx, params);
        break;
      case 'Network.requestWillBeSentExtraInfo':
        this.handleRequestWillBeSentExtraInfo(ctx, params);
        break;
      case 'Network.responseReceived':
        this.handleResponseReceived(ctx, params);
        break;
      case 'Network.responseReceivedExtraInfo':
        this.handleResponseReceivedExtraInfo(ctx, params);
        break;
      case 'Network.loadingFinished':
        void this.handleLoadingFinished(ctx, params);
        break;
      case 'Network.loadingFailed':
        this.handleLoadingFailed(ctx, params);
        break;
      case 'Page.frameNavigated':
        this.handleFrameNavigated(ctx, params);
        break;
      case 'Page.loadEventFired':
        this.scheduleSecurityAudit(ctx, 100);
        break;
      case 'Runtime.consoleAPICalled':
        this.handleConsoleApiCalled(ctx, params);
        break;
      case 'Runtime.exceptionThrown':
        this.handleExceptionThrown(ctx, params);
        break;
      case 'Log.entryAdded':
        this.handleLogEntryAdded(ctx, params);
        break;
      default:
        break;
    }
  }

  private pushEntry(entry: NetworkEntry): void {
    this.entries.push(entry);
    while (this.entries.length > this.maxEntries) {
      const removed = this.entries.shift();
      if (removed) {
        const ctx = this.viewports.get(removed.viewportId);
        ctx?.mockFallbacksByEntryId.delete(removed.id);
      }
    }
  }

  private pushConsoleEntry(entry: ConsoleEntry): void {
    this.consoleEntries.push(entry);
    while (this.consoleEntries.length > this.maxConsoleEntries) {
      this.consoleEntries.shift();
    }
    this.emitConsoleEntry(entry);
  }

  private consumePendingMock(
    ctx: AttachedViewportContext,
    requestId: string,
    method: string,
    url: string,
  ): PendingMockRecord | null {
    const byNetworkId = ctx.pendingMocksByNetworkId.get(requestId);
    if (byNetworkId) {
      ctx.pendingMocksByNetworkId.delete(requestId);
      return byNetworkId;
    }

    const now = Date.now();
    ctx.pendingMocksByUrl = ctx.pendingMocksByUrl.filter(
      (item) => now - item.recordedAt < MOCK_CORRELATION_TTL_MS,
    );

    const idx = ctx.pendingMocksByUrl.findIndex(
      (item) => item.url === url && item.method === method.toUpperCase(),
    );
    if (idx !== -1) {
      const [found] = ctx.pendingMocksByUrl.splice(idx, 1);
      return found;
    }
    return null;
  }

  private applyMockMetadataToEntry(
    ctx: AttachedViewportContext,
    entry: NetworkEntry,
    mock: {
      ruleId: string;
      ruleName: string;
      statusCode?: number;
      responseBody?: string;
      responseHeaders?: NetworkHeader[];
    },
  ): void {
    entry.mocked = true;
    entry.mockRuleId = mock.ruleId;
    entry.mockRuleName = mock.ruleName;

    if (entry.status === undefined && typeof mock.statusCode === 'number') {
      entry.status = mock.statusCode;
    }
    if (mock.responseHeaders && mock.responseHeaders.length > 0) {
      entry.responseHeaders = mergeHeaders(
        entry.responseHeaders,
        mock.responseHeaders,
      );
      entry.jwts = mergeJwts(
        entry.jwts,
        extractJwtsFromHeaders(mock.responseHeaders),
      );
    }
    if (mock.responseBody !== undefined) {
      ctx.mockFallbacksByEntryId.set(entry.id, {
        responseBody: mock.responseBody,
        responseHeaders: mock.responseHeaders,
        statusCode: mock.statusCode,
      });
      if (entry.responseBodyPreview === undefined) {
        const { preview, truncated } = truncateBody(
          mock.responseBody,
          this.maxBodyBytes,
        );
        entry.responseBodyPreview = preview;
        entry.responseBodyTruncated = truncated;
        entry.responseBodyBase64 = false;
      }
    }
  }

  private async handleFetchRequestPaused(
    ctx: AttachedViewportContext,
    params: Record<string, unknown>,
  ): Promise<void> {
    const requestId =
      typeof params.requestId === 'string' ? params.requestId : '';
    const reqObj = isRecord(params.request) ? params.request : null;
    if (!requestId || !reqObj) return;

    const url = typeof reqObj.url === 'string' ? reqObj.url : '';
    const method =
      typeof reqObj.method === 'string' ? reqObj.method.toUpperCase() : 'GET';
    const networkId =
      typeof params.networkId === 'string' ? params.networkId : undefined;

    const fetchParams: FetchRequestPausedParams = {
      requestId,
      request: {
        url,
        method,
        headers: isRecord(reqObj.headers)
          ? (reqObj.headers as Record<string, string>)
          : undefined,
        postData:
          typeof reqObj.postData === 'string' ? reqObj.postData : undefined,
      },
      frameId: typeof params.frameId === 'string' ? params.frameId : undefined,
      resourceType:
        typeof params.resourceType === 'string'
          ? params.resourceType
          : undefined,
    };

    const outcome = await this.mockEngine.handleRequestPaused(
      ctx.debuggerClient,
      fetchParams,
      { viewportId: ctx.viewportId, profileId: ctx.profileId },
    );

    if (ctx.disposed || !outcome.matched || !outcome.rule) {
      return;
    }

    const mockRecord: PendingMockRecord = {
      ruleId: outcome.rule.id,
      ruleName: outcome.rule.name,
      url,
      method,
      networkId,
      statusCode: outcome.statusCode,
      responseBody: outcome.responseBody,
      responseHeaders: outcome.responseHeaders,
      recordedAt: Date.now(),
    };

    let existingEntry = networkId
      ? ctx.activeRequests.get(networkId)
      : undefined;

    if (!existingEntry) {
      for (let i = this.entries.length - 1; i >= 0; i -= 1) {
        const candidate = this.entries[i];
        if (
          candidate.viewportId === ctx.viewportId &&
          candidate.url === url &&
          candidate.method === method &&
          !candidate.mocked
        ) {
          existingEntry = candidate;
          break;
        }
      }
    }

    if (existingEntry) {
      this.applyMockMetadataToEntry(ctx, existingEntry, mockRecord);
      this.emitEntry(existingEntry);
    } else if (networkId) {
      ctx.pendingMocksByNetworkId.set(networkId, mockRecord);
    } else {
      ctx.pendingMocksByUrl.push(mockRecord);
    }
  }

  private handleFrameNavigated(
    ctx: AttachedViewportContext,
    params: Record<string, unknown>,
  ): void {
    const frame = isRecord(params.frame) ? params.frame : null;
    if (!frame) return;
    if (!frame.parentId && typeof frame.id === 'string') {
      ctx.mainFrameId = frame.id;
      if (typeof frame.url === 'string' && isHttpUrl(frame.url)) {
        if (!ctx.pageAudit.url) {
          ctx.pageAudit.url = frame.url;
        }
      }
    }
  }

  private handleRequestWillBeSent(
    ctx: AttachedViewportContext,
    params: Record<string, unknown>,
  ): void {
    const requestId =
      typeof params.requestId === 'string' ? params.requestId : '';
    const reqObj = isRecord(params.request) ? params.request : null;
    if (!requestId || !reqObj) return;

    const url = typeof reqObj.url === 'string' ? reqObj.url : '';
    if (url === 'about:blank') return;

    const method =
      typeof reqObj.method === 'string' ? reqObj.method.toUpperCase() : 'GET';
    const resourceType =
      typeof params.type === 'string' ? params.type : 'Other';
    const frameId =
      typeof params.frameId === 'string' ? params.frameId : undefined;
    const documentURL =
      typeof params.documentURL === 'string' ? params.documentURL : undefined;

    const redirectResponse = isRecord(params.redirectResponse)
      ? params.redirectResponse
      : null;
    const previousEntry = ctx.activeRequests.get(requestId);
    if (redirectResponse && previousEntry) {
      previousEntry.status =
        typeof redirectResponse.status === 'number'
          ? redirectResponse.status
          : previousEntry.status;
      previousEntry.statusText =
        typeof redirectResponse.statusText === 'string'
          ? redirectResponse.statusText
          : previousEntry.statusText;
      const redirHeaders = recordHeadersToList(redirectResponse.headers);
      previousEntry.responseHeaders = mergeHeaders(
        previousEntry.responseHeaders,
        redirHeaders,
      );
      this.emitEntry(previousEntry);
    }

    const requestHeaders = recordHeadersToList(reqObj.headers);
    const jwts = extractJwtsFromHeaders(requestHeaders);

    const startedAt =
      typeof params.wallTime === 'number'
        ? Math.round(params.wallTime * 1000)
        : Date.now();
    if (typeof params.timestamp === 'number') {
      ctx.requestStartMonotonic.set(requestId, params.timestamp);
    }

    const pendingMock = this.consumePendingMock(ctx, requestId, method, url);

    const entry: NetworkEntry = {
      id: `net-${++this.entrySeq}`,
      requestId,
      viewportId: ctx.viewportId,
      profileId: ctx.profileId,
      url,
      method,
      resourceType,
      startedAt,
      requestHeaders,
      responseHeaders: [],
      requestPostData:
        typeof reqObj.postData === 'string'
          ? reqObj.postData.slice(0, this.maxBodyBytes)
          : undefined,
      mocked: false,
      jwts,
    };

    if (pendingMock) {
      this.applyMockMetadataToEntry(ctx, entry, pendingMock);
    }

    ctx.activeRequests.set(requestId, entry);
    this.pushEntry(entry);
    this.emitEntry(entry);

    if (isHttpUrl(url)) {
      const isMainFrameDoc =
        resourceType === 'Document' &&
        (ctx.mainFrameId === null
          ? !documentURL || documentURL === url
          : frameId === ctx.mainFrameId || !frameId);

      if (isMainFrameDoc) {
        if (frameId && ctx.mainFrameId === null) {
          ctx.mainFrameId = frameId;
        }
        ctx.pageAudit = {
          url,
          mainDocumentRequestId: requestId,
          headers: [],
          setCookieHeaders: [],
          subresources: [],
          tls: null,
          apiResponses: new Map(),
        };
      } else if (ctx.pageAudit.subresources.length < MAX_SUBRESOURCES_PER_PAGE) {
        const subType = resourceType === 'Document' ? 'iframe' : resourceType;
        ctx.pageAudit.subresources.push({ url, resourceType: subType });
      }
    }
  }

  private handleRequestWillBeSentExtraInfo(
    ctx: AttachedViewportContext,
    params: Record<string, unknown>,
  ): void {
    const requestId =
      typeof params.requestId === 'string' ? params.requestId : '';
    if (!requestId) return;

    const entry = ctx.activeRequests.get(requestId);
    if (!entry) return;

    const extraHeaders = recordHeadersToList(params.headers);
    if (extraHeaders.length === 0) return;

    entry.requestHeaders = mergeHeaders(entry.requestHeaders, extraHeaders);
    entry.jwts = mergeJwts(entry.jwts, extractJwtsFromHeaders(extraHeaders));
    this.emitEntry(entry);
  }

  private handleResponseReceived(
    ctx: AttachedViewportContext,
    params: Record<string, unknown>,
  ): void {
    const requestId =
      typeof params.requestId === 'string' ? params.requestId : '';
    const response = isRecord(params.response) ? params.response : null;
    if (!requestId || !response) return;

    const entry = ctx.activeRequests.get(requestId);
    const responseHeaders = recordHeadersToList(response.headers);
    const responseUrl =
      typeof response.url === 'string' && response.url.length > 0
        ? response.url
        : entry?.url ?? '';

    if (entry) {
      if (typeof response.status === 'number') {
        entry.status = response.status;
      }
      if (typeof response.statusText === 'string') {
        entry.statusText = response.statusText;
      }
      if (typeof response.mimeType === 'string') {
        entry.mimeType = response.mimeType;
      }
      if (typeof params.type === 'string') {
        entry.resourceType = params.type;
      }
      entry.responseHeaders = mergeHeaders(
        entry.responseHeaders,
        responseHeaders,
      );
      entry.jwts = mergeJwts(
        entry.jwts,
        extractJwtsFromHeaders(responseHeaders),
      );
      this.emitEntry(entry);
    }

    const isMainDoc =
      requestId === ctx.pageAudit.mainDocumentRequestId ||
      (params.type === 'Document' &&
        isHttpUrl(responseUrl) &&
        (ctx.mainFrameId === null || params.frameId === ctx.mainFrameId));

    if (isMainDoc && isHttpUrl(responseUrl)) {
      ctx.pageAudit.url = responseUrl;
      ctx.pageAudit.mainDocumentRequestId = requestId;
      ctx.pageAudit.headers = mergeHeaders(
        ctx.pageAudit.headers,
        responseHeaders,
      );
      for (const h of responseHeaders) {
        if (h.name.toLowerCase() === 'set-cookie') {
          ctx.pageAudit.setCookieHeaders.push(h.value);
        }
      }
      const tls = extractTlsSecurityDetails(response.securityDetails);
      if (tls) {
        ctx.pageAudit.tls = tls;
      }
      this.scheduleSecurityAudit(ctx);
      return;
    }

    // Track XHR/Fetch API responses for API-level CORS & Set-Cookie auditing
    const effectiveType = (
      typeof params.type === 'string'
        ? params.type
        : entry?.resourceType ?? ''
    ).toLowerCase();
    const mimeType =
      typeof response.mimeType === 'string'
        ? response.mimeType.toLowerCase()
        : '';
    const isApiCall =
      effectiveType === 'xhr' ||
      effectiveType === 'fetch' ||
      mimeType.includes('application/json') ||
      mimeType.includes('+json');

    if (
      isApiCall &&
      isHttpUrl(responseUrl) &&
      ctx.pageAudit.apiResponses.size < MAX_API_RESPONSES_PER_PAGE
    ) {
      const existingApi = ctx.pageAudit.apiResponses.get(requestId);
      const setCookies = responseHeaders
        .filter((h) => h.name.toLowerCase() === 'set-cookie')
        .map((h) => h.value);
      const mergedApiHeaders = mergeHeaders(
        Array.isArray(existingApi?.headers) ? existingApi.headers : [],
        responseHeaders,
      );
      ctx.pageAudit.apiResponses.set(requestId, {
        url: responseUrl,
        method: entry?.method ?? existingApi?.method ?? 'GET',
        status:
          typeof response.status === 'number'
            ? response.status
            : existingApi?.status,
        headers: mergedApiHeaders,
        setCookieHeaders: [
          ...(existingApi?.setCookieHeaders ?? []),
          ...setCookies,
        ],
      });
      if (ctx.pageAudit.url) {
        this.scheduleSecurityAudit(ctx);
      }
    }
  }

  private handleResponseReceivedExtraInfo(
    ctx: AttachedViewportContext,
    params: Record<string, unknown>,
  ): void {
    const requestId =
      typeof params.requestId === 'string' ? params.requestId : '';
    if (!requestId) return;

    const extraHeaders = recordHeadersToList(params.headers);
    if (extraHeaders.length === 0) return;

    const entry = ctx.activeRequests.get(requestId);
    if (entry) {
      entry.responseHeaders = mergeHeaders(entry.responseHeaders, extraHeaders);
      entry.jwts = mergeJwts(entry.jwts, extractJwtsFromHeaders(extraHeaders));
      this.emitEntry(entry);
    }

    if (requestId === ctx.pageAudit.mainDocumentRequestId) {
      ctx.pageAudit.headers = mergeHeaders(ctx.pageAudit.headers, extraHeaders);
      for (const h of extraHeaders) {
        if (h.name.toLowerCase() === 'set-cookie') {
          ctx.pageAudit.setCookieHeaders.push(h.value);
        }
      }
      this.scheduleSecurityAudit(ctx);
      return;
    }

    const existingApi = ctx.pageAudit.apiResponses.get(requestId);
    if (existingApi) {
      existingApi.headers = mergeHeaders(
        Array.isArray(existingApi.headers) ? existingApi.headers : [],
        extraHeaders,
      );
      const extraCookies = extraHeaders
        .filter((h) => h.name.toLowerCase() === 'set-cookie')
        .map((h) => h.value);
      if (extraCookies.length > 0) {
        existingApi.setCookieHeaders = [
          ...(existingApi.setCookieHeaders ?? []),
          ...extraCookies,
        ];
      }
      if (ctx.pageAudit.url) {
        this.scheduleSecurityAudit(ctx);
      }
    }
  }

  private async handleLoadingFinished(
    ctx: AttachedViewportContext,
    params: Record<string, unknown>,
  ): Promise<void> {
    const requestId =
      typeof params.requestId === 'string' ? params.requestId : '';
    if (!requestId) return;

    const entry = ctx.activeRequests.get(requestId);
    if (!entry) return;

    const startMonotonic = ctx.requestStartMonotonic.get(requestId);
    if (
      startMonotonic !== undefined &&
      typeof params.timestamp === 'number'
    ) {
      entry.durationMs = Math.max(
        0,
        Math.round((params.timestamp - startMonotonic) * 1000),
      );
    } else {
      entry.durationMs = Math.max(0, Date.now() - entry.startedAt);
    }
    ctx.requestStartMonotonic.delete(requestId);

    if (typeof params.encodedDataLength === 'number') {
      entry.encodedDataLength = params.encodedDataLength;
    }

    const skipBody = shouldSkipBodyPreview(
      entry.mimeType,
      entry.resourceType,
      entry.encodedDataLength,
      this.maxBodyBytes,
      entry.mocked,
    );

    let gotBodyFromCdp = false;
    if (!skipBody && !ctx.disposed && ctx.debuggerClient.isAttached()) {
      try {
        const res = await this.safeSendCommand(ctx, 'Network.getResponseBody', {
          requestId,
        });
        if (isRecord(res) && typeof res.body === 'string' && res.body.length > 0) {
          const base64Encoded = Boolean(res.base64Encoded);
          const { preview, truncated } = truncateBody(
            res.body,
            this.maxBodyBytes,
          );
          entry.responseBodyPreview = preview;
          entry.responseBodyTruncated = truncated;
          entry.responseBodyBase64 = base64Encoded;
          gotBodyFromCdp = true;
        }
      } catch {
        // Expected for 204, 304, redirects, preflight, timeouts, or evicted cache bodies
      }
    }

    // Fallback to fulfilled MockEngine response body/headers when Chromium doesn't retain mock body
    if (!gotBodyFromCdp && entry.mocked) {
      const fallback = ctx.mockFallbacksByEntryId.get(entry.id);
      if (fallback) {
        if (fallback.responseHeaders && fallback.responseHeaders.length > 0) {
          entry.responseHeaders = mergeHeaders(
            entry.responseHeaders,
            fallback.responseHeaders,
          );
        }
        if (fallback.responseBody !== undefined) {
          const { preview, truncated } = truncateBody(
            fallback.responseBody,
            this.maxBodyBytes,
          );
          entry.responseBodyPreview = preview;
          entry.responseBodyTruncated = truncated;
          entry.responseBodyBase64 = false;
        }
      }
    }

    if (!ctx.disposed) {
      this.emitEntry(entry);
      if (requestId === ctx.pageAudit.mainDocumentRequestId) {
        this.scheduleSecurityAudit(ctx);
      }
    }
  }

  private handleLoadingFailed(
    ctx: AttachedViewportContext,
    params: Record<string, unknown>,
  ): void {
    const requestId =
      typeof params.requestId === 'string' ? params.requestId : '';
    if (!requestId) return;

    const entry = ctx.activeRequests.get(requestId);
    if (!entry) return;

    const startMonotonic = ctx.requestStartMonotonic.get(requestId);
    if (
      startMonotonic !== undefined &&
      typeof params.timestamp === 'number'
    ) {
      entry.durationMs = Math.max(
        0,
        Math.round((params.timestamp - startMonotonic) * 1000),
      );
    } else {
      entry.durationMs = Math.max(0, Date.now() - entry.startedAt);
    }
    ctx.requestStartMonotonic.delete(requestId);

    entry.failed = true;
    entry.errorText =
      typeof params.errorText === 'string'
        ? params.errorText
        : 'Network request failed';
    this.emitEntry(entry);
  }

  // ==========================================================================
  // Unified Console Capture (Runtime.* & Log.*)
  // ==========================================================================

  private handleConsoleApiCalled(
    ctx: AttachedViewportContext,
    params: Record<string, unknown>,
  ): void {
    const level = mapConsoleApiLevel(params.type);
    const args = Array.isArray(params.args) ? params.args : [];
    const formattedText = args
      .map(formatRemoteObject)
      .filter((s) => s.length > 0)
      .join(' ')
      .slice(0, MAX_CONSOLE_TEXT_CHARS);

    const { url, lineNumber, stackTrace } = formatCdpStackTrace(
      params.stackTrace,
    );

    this.pushConsoleEntry({
      id: `con-${++this.consoleSeq}`,
      viewportId: ctx.viewportId,
      profileId: ctx.profileId,
      level,
      text: formattedText || `[console.${String(params.type ?? 'log')}]`,
      url,
      lineNumber,
      stackTrace,
      timestamp: normalizeCdpTimestampMs(params.timestamp),
    });
  }

  private handleExceptionThrown(
    ctx: AttachedViewportContext,
    params: Record<string, unknown>,
  ): void {
    const details = isRecord(params.exceptionDetails)
      ? params.exceptionDetails
      : null;
    if (!details) return;

    const exceptionObj = isRecord(details.exception) ? details.exception : null;
    const rawText =
      (exceptionObj && typeof exceptionObj.description === 'string'
        ? exceptionObj.description
        : undefined) ??
      (typeof details.text === 'string' ? details.text : 'Uncaught exception');

    const stack = formatCdpStackTrace(details.stackTrace);
    const url =
      (typeof details.url === 'string' && details.url
        ? details.url
        : undefined) ?? stack.url;
    const lineNumber =
      typeof details.lineNumber === 'number'
        ? details.lineNumber + 1
        : stack.lineNumber;

    this.pushConsoleEntry({
      id: `con-${++this.consoleSeq}`,
      viewportId: ctx.viewportId,
      profileId: ctx.profileId,
      level: 'exception',
      text: rawText.slice(0, MAX_CONSOLE_TEXT_CHARS),
      url,
      lineNumber,
      stackTrace: stack.stackTrace,
      timestamp: normalizeCdpTimestampMs(params.timestamp),
    });
  }

  private handleLogEntryAdded(
    ctx: AttachedViewportContext,
    params: Record<string, unknown>,
  ): void {
    const entry = isRecord(params.entry) ? params.entry : null;
    if (!entry) return;

    const text =
      typeof entry.text === 'string'
        ? entry.text.slice(0, MAX_CONSOLE_TEXT_CHARS)
        : '';
    if (!text) return;

    const stack = formatCdpStackTrace(entry.stackTrace);
    const url =
      (typeof entry.url === 'string' && entry.url ? entry.url : undefined) ??
      stack.url;
    const lineNumber =
      typeof entry.lineNumber === 'number'
        ? entry.lineNumber + 1
        : stack.lineNumber;

    this.pushConsoleEntry({
      id: `con-${++this.consoleSeq}`,
      viewportId: ctx.viewportId,
      profileId: ctx.profileId,
      level: mapLogDomainLevel(entry.level),
      text,
      url,
      lineNumber,
      stackTrace: stack.stackTrace,
      timestamp: normalizeCdpTimestampMs(entry.timestamp),
    });
  }

  // ==========================================================================
  // Automatic Security Audit Runner
  // ==========================================================================

  private scheduleSecurityAudit(
    ctx: AttachedViewportContext,
    delayMs: number = AUDIT_DEBOUNCE_MS,
  ): void {
    if (ctx.disposed || !ctx.pageAudit.url) return;
    if (ctx.auditTimer) {
      clearTimeout(ctx.auditTimer);
    }
    ctx.auditTimer = setTimeout(() => {
      ctx.auditTimer = null;
      if (!ctx.disposed) {
        void this.runSecurityAudit(ctx);
      }
    }, delayMs);
    unrefTimer(ctx.auditTimer);
  }

  private async runSecurityAudit(
    ctx: AttachedViewportContext,
  ): Promise<SecurityAuditReport | null> {
    if (ctx.disposed || !ctx.pageAudit.url) {
      return null;
    }

    const cookies: SecurityAuditCookieInput[] = [];
    if (ctx.debuggerClient.isAttached()) {
      try {
        const res = await this.safeSendCommand(ctx, 'Network.getCookies', {
          urls: [ctx.pageAudit.url],
        });
        if (isRecord(res) && Array.isArray(res.cookies)) {
          for (const rawCookie of res.cookies) {
            if (!isRecord(rawCookie) || typeof rawCookie.name !== 'string') {
              continue;
            }
            cookies.push({
              name: rawCookie.name,
              domain:
                typeof rawCookie.domain === 'string'
                  ? rawCookie.domain
                  : undefined,
              path:
                typeof rawCookie.path === 'string' ? rawCookie.path : undefined,
              httpOnly: Boolean(rawCookie.httpOnly),
              secure: Boolean(rawCookie.secure),
              sameSite:
                typeof rawCookie.sameSite === 'string'
                  ? rawCookie.sameSite
                  : null,
            });
          }
        }
      } catch {
        // Fallback cleanly to Set-Cookie headers if Network.getCookies fails or times out
      }
    }

    if (ctx.disposed) return null;

    const report = auditPageSecurity({
      url: ctx.pageAudit.url,
      viewportId: ctx.viewportId,
      headers: ctx.pageAudit.headers,
      cookies,
      setCookieHeaders: ctx.pageAudit.setCookieHeaders,
      subresources: ctx.pageAudit.subresources,
      tls: ctx.pageAudit.tls,
      apiResponses: Array.from(ctx.pageAudit.apiResponses.values()),
    });

    this.securityReports.set(ctx.viewportId, report);
    this.emitSecurityReport(report);
    return report;
  }
}
