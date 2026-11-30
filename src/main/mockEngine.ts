// Pure TypeScript CDP Fetch Mock Engine (v2: JSON persistence, Auto-CORS/OPTIONS preflight,
// priority reordering, JSON import/export, and response body/header outcome metadata).
// ZERO Electron imports so all matching, payload building, delay, persistence, and CDP
// fulfillment logic can be unit-tested directly in Vitest/Node.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CdpDebuggerLike,
  CreateMockRuleInput,
  FetchRequestPausedParams,
  IMockEngine,
  MockEngineOptions,
  MockFulfillPayload,
  MockHitEvent,
  MockHttpMethod,
  MockMatchOutcome,
  MockMatchType,
  MockRequestContext,
  MockRule,
  MockRulePersistenceAdapter,
  NetworkHeader,
} from '../shared/types';

const MAX_PATTERN_LENGTH = 512;
const MAX_REGEX_PATTERN_LENGTH = 256;
const MAX_REGEX_QUANTIFIERS = 16;
const MAX_REGEX_GROUP_DEPTH = 4;
const MAX_URL_TEST_LENGTH = 4096;
const MAX_DELAY_MS = 30_000;
const MAX_IMPORT_JSON_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_RULES = 500;
const MAX_RESPONSE_BODY_CHARS = 2 * 1024 * 1024;

const VALID_METHODS = new Set<MockHttpMethod>([
  'ALL',
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);

const VALID_MATCH_TYPES = new Set<MockMatchType>(['substring', 'glob', 'regex']);

const DEFAULT_CORS_METHODS = 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS';
const DEFAULT_CORS_HEADERS =
  'Content-Type, Authorization, X-Requested-With, Accept, Origin';

interface InternalMockRule {
  rule: MockRule;
  compiledMatcher: ((url: string) => boolean) | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Statically inspects a regex pattern to reject malformed syntax and common
 * catastrophic backtracking (ReDoS) constructs before compiling.
 */
export function compileSafeRegex(
  pattern: string,
): { ok: true; regex: RegExp } | { ok: false; error: string } {
  if (typeof pattern !== 'string' || pattern.trim().length === 0) {
    return { ok: false, error: 'Regex pattern cannot be empty' };
  }
  const trimmed = pattern.trim();
  if (trimmed.length > MAX_REGEX_PATTERN_LENGTH) {
    return {
      ok: false,
      error: `Regex pattern exceeds maximum length (${MAX_REGEX_PATTERN_LENGTH} chars)`,
    };
  }

  // Reject backreferences (\1 - \9), which can cause NP-complete backtracking
  if (/(?:^|[^\\])(?:\\\\)*\\[1-9]/.test(trimmed)) {
    return {
      ok: false,
      error: 'Regex backreferences are disallowed for ReDoS safety',
    };
  }

  // Scan structure: track character classes, group depth, and nested quantifiers
  let inCharClass = false;
  let escaped = false;
  let quantifierCount = 0;
  const groupHasQuantifier: boolean[] = [];

  const isQuantifierStart = (idx: number): boolean => {
    const ch = trimmed[idx];
    if (ch === '+' || ch === '*') return true;
    if (ch === '{') {
      const rest = trimmed.slice(idx);
      return /^\{\d+(?:,\d*)?\}/.test(rest);
    }
    return false;
  };

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
      }
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      continue;
    }
    if (ch === '(') {
      groupHasQuantifier.push(false);
      if (groupHasQuantifier.length > MAX_REGEX_GROUP_DEPTH) {
        return {
          ok: false,
          error: `Regex group nesting exceeds maximum depth (${MAX_REGEX_GROUP_DEPTH})`,
        };
      }
      continue;
    }
    if (ch === ')') {
      const hadInnerQuantifier = groupHasQuantifier.pop() ?? false;
      const nextIdx = i + 1;
      if (nextIdx < trimmed.length && isQuantifierStart(nextIdx)) {
        if (hadInnerQuantifier) {
          return {
            ok: false,
            error:
              'Unsafe nested quantifier detected in regex pattern (potential ReDoS)',
          };
        }
        if (groupHasQuantifier.length > 0) {
          groupHasQuantifier[groupHasQuantifier.length - 1] = true;
        }
      } else if (hadInnerQuantifier && groupHasQuantifier.length > 0) {
        groupHasQuantifier[groupHasQuantifier.length - 1] = true;
      }
      continue;
    }

    if (ch === '+' || ch === '*') {
      quantifierCount += 1;
      if (i > 0 && (trimmed[i - 1] === '+' || trimmed[i - 1] === '*')) {
        return {
          ok: false,
          error: 'Invalid adjacent quantifiers in regex pattern',
        };
      }
      if (groupHasQuantifier.length > 0) {
        groupHasQuantifier[groupHasQuantifier.length - 1] = true;
      }
    } else if (ch === '{') {
      const m = /^\{\d+(?:,(\d*))?\}/.exec(trimmed.slice(i));
      if (m) {
        quantifierCount += 1;
        if (groupHasQuantifier.length > 0) {
          groupHasQuantifier[groupHasQuantifier.length - 1] = true;
        }
      }
    }

    if (quantifierCount > MAX_REGEX_QUANTIFIERS) {
      return {
        ok: false,
        error: `Regex contains too many quantifiers (max ${MAX_REGEX_QUANTIFIERS})`,
      };
    }
  }

  // Reject repeated alternations with overlapping wildcards e.g. `(.|a)+` or `(a|a)+`
  if (/\([^)]*\|[^)]*\)\s*(?:[+*]|\{\d+,\d*\})/.test(trimmed)) {
    const altGroupRe = /\(([^()]*\|[^()]*)\)\s*(?:[+*]|\{\d+,\d*\})/g;
    let match: RegExpExecArray | null;
    while ((match = altGroupRe.exec(trimmed)) !== null) {
      const branches = match[1].split('|').map((b) => b.trim());
      const uniqueBranches = new Set(branches);
      const hasDuplicate = uniqueBranches.size < branches.length;
      const hasWildcardBranch = branches.some(
        (b) =>
          b === '.' || b === '.*' || b === '.+' || b === '\\w' || b === '\\S',
      );
      if (hasDuplicate || hasWildcardBranch) {
        return {
          ok: false,
          error:
            'Unsafe overlapping alternation inside quantified group (potential ReDoS)',
        };
      }
    }
  }

  try {
    const regex = new RegExp(trimmed, 'i');
    return { ok: true, regex };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Invalid regular expression';
    return { ok: false, error: `Invalid regular expression: ${msg}` };
  }
}

/**
 * Converts a URL glob pattern (`*` matches any chars, `?` matches a single char)
 * into a safe anchored RegExp.
 */
export function globToRegex(pattern: string): RegExp {
  const collapsed = pattern.trim().replace(/\*+/g, '*');
  const escaped = collapsed.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexStr = `^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`;
  return new RegExp(regexStr, 'i');
}

function buildUrlMatcher(
  matchType: MockMatchType,
  urlPattern: string,
):
  | { ok: true; matcher: (url: string) => boolean }
  | { ok: false; error: string } {
  const trimmed = urlPattern.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PATTERN_LENGTH) {
    return {
      ok: false,
      error: `urlPattern must be between 1 and ${MAX_PATTERN_LENGTH} characters`,
    };
  }

  if (matchType === 'substring') {
    const needle = trimmed.toLowerCase();
    return {
      ok: true,
      matcher: (url: string) => url.toLowerCase().includes(needle),
    };
  }

  if (matchType === 'glob') {
    const regex = globToRegex(trimmed);
    return {
      ok: true,
      matcher: (url: string) => regex.test(url.slice(0, MAX_URL_TEST_LENGTH)),
    };
  }

  if (matchType === 'regex') {
    const compiled = compileSafeRegex(trimmed);
    if (!compiled.ok) {
      return compiled;
    }
    const { regex } = compiled;
    return {
      ok: true,
      matcher: (url: string) => {
        try {
          return regex.test(url.slice(0, MAX_URL_TEST_LENGTH));
        } catch {
          return false;
        }
      },
    };
  }

  return { ok: false, error: `Unsupported matchType: ${String(matchType)}` };
}

function isLikelyJson(body: string): boolean {
  const trimmed = body.trim();
  if (trimmed.length === 0) return false;
  const firstChar = trimmed[0];
  if (
    firstChar !== '{' &&
    firstChar !== '[' &&
    firstChar !== '"' &&
    firstChar !== '-' &&
    !(firstChar >= '0' && firstChar <= '9') &&
    trimmed !== 'true' &&
    trimmed !== 'false' &&
    trimmed !== 'null'
  ) {
    return false;
  }
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function clampDelay(delayMs: number | undefined): number {
  if (typeof delayMs !== 'number' || !Number.isFinite(delayMs)) {
    return 0;
  }
  return Math.max(0, Math.min(MAX_DELAY_MS, Math.round(delayMs)));
}

function normalizeStatusCode(statusCode: number): number {
  if (!Number.isFinite(statusCode) || !Number.isInteger(statusCode)) {
    throw new Error('Mock statusCode must be an integer between 100 and 599');
  }
  if (statusCode < 100 || statusCode > 599) {
    throw new Error('Mock statusCode must be between 100 and 599');
  }
  return statusCode;
}

function normalizeHeaders(headers?: NetworkHeader[]): NetworkHeader[] {
  if (!Array.isArray(headers)) return [];
  return headers
    .filter(
      (h): h is NetworkHeader =>
        typeof h?.name === 'string' &&
        typeof h?.value === 'string' &&
        h.name.trim().length > 0,
    )
    .map((h) => ({ name: h.name.trim(), value: h.value }));
}

function getRequestHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  targetName: string,
): string | undefined {
  if (!headers) return undefined;
  const lower = targetName.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && typeof v === 'string') {
      return v.trim();
    }
  }
  return undefined;
}

function buildAutoCorsHeaders(
  existingHeaders: NetworkHeader[],
  requestHeaders?: Record<string, string>,
  isPreflight = false,
): NetworkHeader[] {
  const result = existingHeaders.map((h) => ({ ...h }));
  const hasHeader = (name: string): boolean => {
    const lower = name.toLowerCase();
    return result.some((h) => h.name.toLowerCase() === lower);
  };

  const reqOrigin = getRequestHeaderCaseInsensitive(requestHeaders, 'origin');
  const reqHeaders = getRequestHeaderCaseInsensitive(
    requestHeaders,
    'access-control-request-headers',
  );
  const reflectOrigin =
    Boolean(reqOrigin) && reqOrigin!.toLowerCase() !== 'null';

  if (!hasHeader('access-control-allow-origin')) {
    result.push({
      name: 'Access-Control-Allow-Origin',
      value: reflectOrigin ? reqOrigin! : '*',
    });
  }

  if (reflectOrigin && !hasHeader('access-control-allow-credentials')) {
    result.push({
      name: 'Access-Control-Allow-Credentials',
      value: 'true',
    });
  }

  if (reflectOrigin && !hasHeader('vary')) {
    result.push({
      name: 'Vary',
      value: 'Origin',
    });
  }

  if (!hasHeader('access-control-allow-methods')) {
    result.push({
      name: 'Access-Control-Allow-Methods',
      value: DEFAULT_CORS_METHODS,
    });
  }

  if (!hasHeader('access-control-allow-headers')) {
    result.push({
      name: 'Access-Control-Allow-Headers',
      value: reqHeaders || DEFAULT_CORS_HEADERS,
    });
  }

  if (isPreflight && !hasHeader('access-control-max-age')) {
    result.push({
      name: 'Access-Control-Max-Age',
      value: '600',
    });
  }

  return result;
}

function cloneRule(rule: MockRule): MockRule {
  return {
    ...rule,
    responseHeaders: rule.responseHeaders.map((h) => ({ ...h })),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function createFilePersistenceAdapter(
  storagePath: string,
): MockRulePersistenceAdapter {
  return {
    load(): MockRule[] {
      try {
        if (!fs.existsSync(storagePath)) {
          return [];
        }
        const raw = fs.readFileSync(storagePath, 'utf8');
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          return parsed as MockRule[];
        }
        if (isRecord(parsed) && Array.isArray(parsed.rules)) {
          return parsed.rules as MockRule[];
        }
        return [];
      } catch {
        return [];
      }
    },
    save(rules: MockRule[]): void {
      try {
        fs.mkdirSync(path.dirname(storagePath), { recursive: true });
        fs.writeFileSync(
          storagePath,
          JSON.stringify({ version: 1, rules }, null, 2),
          'utf8',
        );
      } catch {
        // Ignore persistence write failures (e.g. read-only filesystem)
      }
    },
  };
}

function buildInternalRuleFromRaw(
  raw: CreateMockRuleInput & {
    id?: string;
    hitCount?: number;
    createdAt?: number;
    updatedAt?: number;
  },
  usedIds: Set<string>,
): InternalMockRule {
  if (!VALID_MATCH_TYPES.has(raw.matchType)) {
    throw new Error(`Invalid mock matchType: ${String(raw.matchType)}`);
  }

  const method = String(raw.method ?? 'ALL')
    .toUpperCase()
    .trim() as MockHttpMethod;
  if (!VALID_METHODS.has(method)) {
    throw new Error(`Invalid mock HTTP method: ${String(raw.method)}`);
  }

  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > 128) {
    throw new Error('Mock rule name must be between 1 and 128 characters');
  }

  const urlPattern =
    typeof raw.urlPattern === 'string' ? raw.urlPattern.trim() : '';
  const compiled = buildUrlMatcher(raw.matchType, urlPattern);
  if (!compiled.ok) {
    throw new Error(compiled.error);
  }

  const statusCode = normalizeStatusCode(raw.statusCode);
  const delayMs = clampDelay(raw.delayMs);
  const responseHeaders = normalizeHeaders(raw.responseHeaders);
  const responseBody =
    typeof raw.responseBody === 'string' ? raw.responseBody : '';
  if (responseBody.length > MAX_RESPONSE_BODY_CHARS) {
    throw new Error('Mock responseBody exceeds maximum allowed size (2 MB)');
  }

  const now = Date.now();
  let id =
    typeof raw.id === 'string' &&
    /^[a-zA-Z0-9._:-]{1,128}$/.test(raw.id.trim()) &&
    !usedIds.has(raw.id.trim())
      ? raw.id.trim()
      : `mock-${crypto.randomBytes(4).toString('hex')}`;
  while (usedIds.has(id)) {
    id = `mock-${crypto.randomBytes(4).toString('hex')}`;
  }
  usedIds.add(id);

  const rule: MockRule = {
    id,
    name,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    matchType: raw.matchType,
    urlPattern,
    method,
    statusCode,
    delayMs,
    responseHeaders,
    responseBody,
    autoCors: Boolean(raw.autoCors),
    viewportId: raw.viewportId?.trim() || undefined,
    profileId: raw.profileId?.trim() || undefined,
    hitCount:
      typeof raw.hitCount === 'number' &&
      Number.isInteger(raw.hitCount) &&
      raw.hitCount >= 0
        ? raw.hitCount
        : 0,
    createdAt:
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
        ? raw.createdAt
        : now,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : now,
  };

  return { rule, compiledMatcher: compiled.matcher };
}

export class MockEngine implements IMockEngine {
  private readonly entries: InternalMockRule[] = [];
  private readonly persistence: MockRulePersistenceAdapter | null;
  private readonly hitListeners = new Set<(hit: MockHitEvent) => void>();
  private readonly rulesChangedListeners = new Set<
    (rules: MockRule[]) => void
  >();

  constructor(initialRulesOrOptions?: CreateMockRuleInput[] | MockEngineOptions) {
    let options: MockEngineOptions;
    if (Array.isArray(initialRulesOrOptions)) {
      options = { initialRules: initialRulesOrOptions };
    } else {
      options = initialRulesOrOptions ?? {};
    }

    this.persistence =
      options.persistence ??
      (options.storagePath
        ? createFilePersistenceAdapter(options.storagePath)
        : null);

    // Load persisted rules safely (ignoring any corrupt or ReDoS-unsafe stored entries)
    if (this.persistence) {
      const loaded = this.persistence.load();
      if (Array.isArray(loaded)) {
        const usedIds = new Set<string>();
        for (const item of loaded) {
          if (!isRecord(item)) continue;
          try {
            const internal = buildInternalRuleFromRaw(
              item as unknown as MockRule,
              usedIds,
            );
            this.entries.push(internal);
          } catch {
            // Skip invalid/corrupted persisted entry safely
          }
        }
      }
    }

    if (
      this.entries.length === 0 &&
      Array.isArray(options.initialRules) &&
      options.initialRules.length > 0
    ) {
      for (const input of options.initialRules) {
        this.addRule(input);
      }
    }
  }

  private persistRules(): void {
    if (!this.persistence) return;
    try {
      this.persistence.save(this.listRules());
    } catch {
      // Never throw on persistence failures
    }
  }

  onHit(listener: (hit: MockHitEvent) => void): () => void {
    this.hitListeners.add(listener);
    return () => {
      this.hitListeners.delete(listener);
    };
  }

  onRulesChanged(listener: (rules: MockRule[]) => void): () => void {
    this.rulesChangedListeners.add(listener);
    return () => {
      this.rulesChangedListeners.delete(listener);
    };
  }

  private emitHit(hit: MockHitEvent): void {
    for (const listener of this.hitListeners) {
      try {
        listener(hit);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  private emitRulesChanged(): void {
    const snapshot = this.listRules();
    for (const listener of this.rulesChangedListeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  listRules(): MockRule[] {
    return this.entries.map((entry) => cloneRule(entry.rule));
  }

  hasActiveRules(): boolean {
    return this.entries.some((entry) => entry.rule.enabled);
  }

  addRule(input: CreateMockRuleInput): MockRule {
    const usedIds = new Set(this.entries.map((e) => e.rule.id));
    const internal = buildInternalRuleFromRaw(input, usedIds);
    this.entries.push(internal);
    this.persistRules();
    this.emitRulesChanged();
    return cloneRule(internal.rule);
  }

  updateRule(id: string, patch: Partial<CreateMockRuleInput>): MockRule {
    const internal = this.entries.find((e) => e.rule.id === id);
    if (!internal) {
      throw new Error(`Mock rule "${id}" not found`);
    }

    const current = internal.rule;
    const nextMatchType = patch.matchType ?? current.matchType;
    if (!VALID_MATCH_TYPES.has(nextMatchType)) {
      throw new Error(`Invalid mock matchType: ${String(nextMatchType)}`);
    }

    const nextUrlPattern =
      patch.urlPattern !== undefined
        ? patch.urlPattern.trim()
        : current.urlPattern;

    let nextMatcher = internal.compiledMatcher;
    if (patch.matchType !== undefined || patch.urlPattern !== undefined) {
      const compiled = buildUrlMatcher(nextMatchType, nextUrlPattern);
      if (!compiled.ok) {
        throw new Error(compiled.error);
      }
      nextMatcher = compiled.matcher;
    }

    const nextMethod =
      patch.method !== undefined
        ? (String(patch.method).toUpperCase().trim() as MockHttpMethod)
        : current.method;
    if (!VALID_METHODS.has(nextMethod)) {
      throw new Error(`Invalid mock HTTP method: ${String(patch.method)}`);
    }

    const nextName =
      patch.name !== undefined ? patch.name.trim() : current.name;
    if (!nextName) {
      throw new Error('Mock rule name cannot be empty');
    }

    const nextStatusCode =
      patch.statusCode !== undefined
        ? normalizeStatusCode(patch.statusCode)
        : current.statusCode;

    const nextDelayMs =
      patch.delayMs !== undefined ? clampDelay(patch.delayMs) : current.delayMs;

    const nextHeaders =
      patch.responseHeaders !== undefined
        ? normalizeHeaders(patch.responseHeaders)
        : current.responseHeaders;

    const nextBody =
      patch.responseBody !== undefined
        ? patch.responseBody
        : current.responseBody;
    if (nextBody.length > MAX_RESPONSE_BODY_CHARS) {
      throw new Error('Mock responseBody exceeds maximum allowed size (2 MB)');
    }

    const nextAutoCors =
      patch.autoCors !== undefined
        ? Boolean(patch.autoCors)
        : Boolean(current.autoCors);

    const nextViewportId =
      'viewportId' in patch
        ? patch.viewportId?.trim() || undefined
        : current.viewportId;

    const nextProfileId =
      'profileId' in patch
        ? patch.profileId?.trim() || undefined
        : current.profileId;

    internal.rule = {
      ...current,
      name: nextName,
      enabled:
        patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
      matchType: nextMatchType,
      urlPattern: nextUrlPattern,
      method: nextMethod,
      statusCode: nextStatusCode,
      delayMs: nextDelayMs,
      responseHeaders: nextHeaders,
      responseBody: nextBody,
      autoCors: nextAutoCors,
      viewportId: nextViewportId,
      profileId: nextProfileId,
      updatedAt: Date.now(),
    };
    internal.compiledMatcher = nextMatcher;

    this.persistRules();
    this.emitRulesChanged();
    return cloneRule(internal.rule);
  }

  removeRule(id: string): boolean {
    const idx = this.entries.findIndex((e) => e.rule.id === id);
    if (idx === -1) {
      return false;
    }
    this.entries.splice(idx, 1);
    this.persistRules();
    this.emitRulesChanged();
    return true;
  }

  toggleRule(id: string, enabled: boolean): MockRule {
    const internal = this.entries.find((e) => e.rule.id === id);
    if (!internal) {
      throw new Error(`Mock rule "${id}" not found`);
    }
    internal.rule.enabled = Boolean(enabled);
    internal.rule.updatedAt = Date.now();
    this.persistRules();
    this.emitRulesChanged();
    return cloneRule(internal.rule);
  }

  moveRule(id: string, direction: 'up' | 'down'): MockRule[] {
    const idx = this.entries.findIndex((e) => e.rule.id === id);
    if (idx === -1) {
      throw new Error(`Mock rule "${id}" not found`);
    }
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx >= 0 && targetIdx < this.entries.length) {
      const [moved] = this.entries.splice(idx, 1);
      this.entries.splice(targetIdx, 0, moved);
      this.persistRules();
      this.emitRulesChanged();
    }
    return this.listRules();
  }

  exportRulesJson(): string {
    return JSON.stringify(
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        rules: this.listRules(),
      },
      null,
      2,
    );
  }

  importRulesJson(rawJson: string, mode: 'merge' | 'replace'): MockRule[] {
    if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
      throw new Error('Import JSON cannot be empty');
    }
    if (rawJson.length > MAX_IMPORT_JSON_BYTES) {
      throw new Error('Import JSON exceeds maximum allowed size (5 MB)');
    }
    if (mode !== 'merge' && mode !== 'replace') {
      throw new Error('Import mode must be "merge" or "replace"');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      throw new Error('Invalid JSON syntax in mock rules import');
    }

    let rawList: unknown;
    if (Array.isArray(parsed)) {
      rawList = parsed;
    } else if (isRecord(parsed) && Array.isArray(parsed.rules)) {
      rawList = parsed.rules;
    } else {
      throw new Error(
        'Mock rules JSON must be an array or an object with a "rules" array',
      );
    }

    if ((rawList as unknown[]).length > MAX_IMPORT_RULES) {
      throw new Error(
        `Cannot import more than ${MAX_IMPORT_RULES} mock rules at once`,
      );
    }

    const usedIds =
      mode === 'merge'
        ? new Set(this.entries.map((e) => e.rule.id))
        : new Set<string>();
    const validated: InternalMockRule[] = [];

    for (let i = 0; i < (rawList as unknown[]).length; i += 1) {
      const item = (rawList as unknown[])[i];
      if (!isRecord(item)) {
        throw new Error(`Mock rule at index ${i} must be an object`);
      }
      try {
        const internal = buildInternalRuleFromRaw(
          item as unknown as CreateMockRuleInput & { id?: string },
          usedIds,
        );
        internal.rule.hitCount = 0;
        validated.push(internal);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid mock rule at index ${i}: ${msg}`);
      }
    }

    if (mode === 'replace') {
      this.entries.length = 0;
    }
    this.entries.push(...validated);

    this.persistRules();
    this.emitRulesChanged();
    return this.listRules();
  }

  clearHits(): void {
    let changed = false;
    for (const internal of this.entries) {
      if (internal.rule.hitCount !== 0) {
        internal.rule.hitCount = 0;
        changed = true;
      }
    }
    if (changed) {
      this.emitRulesChanged();
    }
  }

  matchRequest(
    url: string,
    method: string,
    context?: Partial<MockRequestContext>,
  ): MockRule | null {
    if (typeof url !== 'string' || url.length === 0) {
      return null;
    }
    const normalizedMethod = String(method ?? 'GET').toUpperCase().trim();

    for (const internal of this.entries) {
      const { rule, compiledMatcher } = internal;
      if (!rule.enabled || !compiledMatcher) {
        continue;
      }
      if (rule.method !== 'ALL' && rule.method !== normalizedMethod) {
        continue;
      }
      if (rule.viewportId && rule.viewportId !== context?.viewportId) {
        continue;
      }
      if (rule.profileId && rule.profileId !== context?.profileId) {
        continue;
      }
      if (compiledMatcher(url)) {
        return cloneRule(rule);
      }
    }

    return null;
  }

  private findAutoCorsPreflightRule(
    url: string,
    requestedMethod: string | undefined,
    context?: Partial<MockRequestContext>,
  ): MockRule | null {
    if (typeof url !== 'string' || url.length === 0) {
      return null;
    }
    const normalizedReqMethod = requestedMethod?.toUpperCase().trim();

    for (const internal of this.entries) {
      const { rule, compiledMatcher } = internal;
      if (!rule.enabled || !rule.autoCors || !compiledMatcher) {
        continue;
      }
      if (rule.viewportId && rule.viewportId !== context?.viewportId) {
        continue;
      }
      if (rule.profileId && rule.profileId !== context?.profileId) {
        continue;
      }
      if (
        normalizedReqMethod &&
        rule.method !== 'ALL' &&
        rule.method !== normalizedReqMethod
      ) {
        continue;
      }
      if (compiledMatcher(url)) {
        return cloneRule(rule);
      }
    }

    return null;
  }

  buildFulfillPayload(
    requestId: string,
    rule: MockRule,
    requestHeaders?: Record<string, string>,
  ): MockFulfillPayload {
    let responseHeaders = normalizeHeaders(rule.responseHeaders);
    const hasContentType = responseHeaders.some(
      (h) => h.name.toLowerCase() === 'content-type',
    );

    if (!hasContentType && isLikelyJson(rule.responseBody)) {
      responseHeaders.push({
        name: 'Content-Type',
        value: 'application/json; charset=utf-8',
      });
    }

    if (rule.autoCors) {
      responseHeaders = buildAutoCorsHeaders(
        responseHeaders,
        requestHeaders,
        false,
      );
    }

    const body = Buffer.from(rule.responseBody ?? '', 'utf8').toString('base64');

    return {
      requestId,
      responseCode: normalizeStatusCode(rule.statusCode),
      responseHeaders,
      body,
    };
  }

  async handleRequestPaused(
    debuggerClient: CdpDebuggerLike,
    params: FetchRequestPausedParams,
    context: MockRequestContext,
  ): Promise<MockMatchOutcome> {
    const requestId = params.requestId;
    const url = params.request?.url ?? '';
    const method = String(params.request?.method ?? 'GET').toUpperCase();
    const requestHeaders = params.request?.headers;

    // Auto-CORS OPTIONS preflight support for mocked cross-origin routes
    if (method === 'OPTIONS') {
      const directMatch = this.matchRequest(url, 'OPTIONS', context);
      const acrm = getRequestHeaderCaseInsensitive(
        requestHeaders,
        'access-control-request-method',
      );
      const hasOrigin = Boolean(
        getRequestHeaderCaseInsensitive(requestHeaders, 'origin'),
      );

      // Handle synthetic 204 preflight when:
      // 1) An explicit non-OPTIONS mock rule with autoCors matches the target method/URL, OR
      // 2) An `ALL` rule with autoCors matches an actual browser CORS preflight (Origin / ACRM present)
      const isPreflightForAllRule =
        directMatch !== null &&
        directMatch.method === 'ALL' &&
        Boolean(directMatch.autoCors) &&
        (Boolean(acrm) || hasOrigin);
      const preflightRule = isPreflightForAllRule
        ? directMatch
        : directMatch === null
          ? this.findAutoCorsPreflightRule(url, acrm, context)
          : null;

      if (preflightRule) {
        if (!debuggerClient.isAttached()) {
          return {
            matched: true,
            rule: preflightRule,
            fulfilled: false,
            error: 'Debugger detached before CORS preflight could be fulfilled',
          };
        }

        const preflightHeaders = buildAutoCorsHeaders([], requestHeaders, true);
        const payload: MockFulfillPayload = {
          requestId,
          responseCode: 204,
          responseHeaders: preflightHeaders,
          body: '',
        };

        try {
          await debuggerClient.sendCommand(
            'Fetch.fulfillRequest',
            payload as unknown as Record<string, unknown>,
          );
          return {
            matched: true,
            rule: preflightRule,
            fulfilled: true,
            statusCode: 204,
            responseBody: '',
            responseHeaders: preflightHeaders,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            matched: true,
            rule: preflightRule,
            fulfilled: false,
            error: message,
          };
        }
      }
    }

    const matchedRule = this.matchRequest(url, method, context);

    if (!matchedRule) {
      if (!debuggerClient.isAttached()) {
        return {
          matched: false,
          fulfilled: false,
          error: 'Debugger is detached',
        };
      }
      try {
        await debuggerClient.sendCommand('Fetch.continueRequest', { requestId });
        return { matched: false, fulfilled: false };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { matched: false, fulfilled: false, error: message };
      }
    }

    const delayMs = clampDelay(matchedRule.delayMs);
    if (delayMs > 0) {
      await sleep(delayMs);
    }

    if (!debuggerClient.isAttached()) {
      return {
        matched: true,
        rule: matchedRule,
        fulfilled: false,
        error: 'Debugger detached before mock fulfillment could complete',
      };
    }

    const payload = this.buildFulfillPayload(
      requestId,
      matchedRule,
      requestHeaders,
    );

    try {
      await debuggerClient.sendCommand(
        'Fetch.fulfillRequest',
        payload as unknown as Record<string, unknown>,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        matched: true,
        rule: matchedRule,
        fulfilled: false,
        error: message,
      };
    }

    // Record hit on the live rule if still present
    let hitCount = matchedRule.hitCount + 1;
    let updatedRuleSnapshot = { ...matchedRule, hitCount };
    const liveEntry = this.entries.find((e) => e.rule.id === matchedRule.id);
    if (liveEntry) {
      liveEntry.rule.hitCount += 1;
      hitCount = liveEntry.rule.hitCount;
      updatedRuleSnapshot = cloneRule(liveEntry.rule);
    }

    this.emitHit({
      ruleId: matchedRule.id,
      ruleName: matchedRule.name,
      url,
      method,
      statusCode: payload.responseCode,
      viewportId: context.viewportId,
      profileId: context.profileId,
      hitCount,
      timestamp: Date.now(),
    });
    this.emitRulesChanged();

    return {
      matched: true,
      rule: updatedRuleSnapshot,
      fulfilled: true,
      statusCode: payload.responseCode,
      responseBody: matchedRule.responseBody,
      responseHeaders: payload.responseHeaders.map((h) => ({ ...h })),
    };
  }
}
