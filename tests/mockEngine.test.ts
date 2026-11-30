import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CdpDebuggerLike, FetchRequestPausedParams } from '../src/shared/types';
import { CdpCommandTimeoutError, CdpNetworkManager } from '../src/main/cdpNetwork';
import { compileSafeRegex, MockEngine } from '../src/main/mockEngine';

interface MockDebugger extends CdpDebuggerLike {
  attached: boolean;
  sendCommand: ReturnType<
    typeof vi.fn<(method: string, params?: Record<string, unknown>) => Promise<unknown>>
  >;
  attach: ReturnType<typeof vi.fn<(protocolVersion?: string) => void>>;
  detach: ReturnType<typeof vi.fn<() => void>>;
  emitMessage: (method: string, params: Record<string, unknown>) => void;
}

function createMockDebugger(initialAttached = true): MockDebugger {
  const messageListeners: Array<
    (event: unknown, method: string, params: Record<string, unknown>) => void
  > = [];
  const detachListeners: Array<(event: unknown, reason: string) => void> = [];

  const dbg: MockDebugger = {
    attached: initialAttached,
    isAttached() {
      return dbg.attached;
    },
    attach: vi.fn(() => {
      dbg.attached = true;
    }),
    detach: vi.fn(() => {
      dbg.attached = false;
      for (const listener of detachListeners) {
        listener({}, 'detached');
      }
    }),
    sendCommand: vi.fn(async () => ({})),
    on(event: 'message' | 'detach', listener: (...args: never[]) => void) {
      if (event === 'message') {
        messageListeners.push(
          listener as (
            event: unknown,
            method: string,
            params: Record<string, unknown>,
          ) => void,
        );
      } else if (event === 'detach') {
        detachListeners.push(listener as (event: unknown, reason: string) => void);
      }
      return dbg;
    },
    removeListener(event: string, listener: (...args: unknown[]) => void) {
      if (event === 'message') {
        const idx = messageListeners.indexOf(
          listener as (
            event: unknown,
            method: string,
            params: Record<string, unknown>,
          ) => void,
        );
        if (idx !== -1) messageListeners.splice(idx, 1);
      } else if (event === 'detach') {
        const idx = detachListeners.indexOf(
          listener as (event: unknown, reason: string) => void,
        );
        if (idx !== -1) detachListeners.splice(idx, 1);
      }
      return dbg;
    },
    emitMessage(method: string, params: Record<string, unknown>) {
      for (const listener of messageListeners) {
        listener({}, method, params);
      }
    },
  };

  return dbg;
}

describe('MockEngine — Matching, Regex Safety, Payload Building & CDP Fetch', () => {
  describe('Rule matching (substring, glob, regex, method, disabled, priority)', () => {
    it('matches substring, glob (*), and safe regex rules accurately', () => {
      const engine = new MockEngine();

      const subRule = engine.addRule({
        name: 'Substring Users',
        matchType: 'substring',
        urlPattern: '/api/v1/users',
        method: 'GET',
        statusCode: 200,
        responseBody: '{"source":"substring"}',
      });

      const globRule = engine.addRule({
        name: 'Glob Orders',
        matchType: 'glob',
        urlPattern: 'https://*.example.com/orders/*/status',
        method: 'ALL',
        statusCode: 200,
        responseBody: '{"source":"glob"}',
      });

      const regexRule = engine.addRule({
        name: 'Regex Item ID',
        matchType: 'regex',
        urlPattern: '^https://api\\.example\\.com/items/\\d+$',
        method: 'POST',
        statusCode: 201,
        responseBody: '{"source":"regex"}',
      });

      // Substring (case-insensitive)
      expect(
        engine.matchRequest('https://app.example.com/API/V1/USERS?page=2', 'get')?.id,
      ).toBe(subRule.id);
      // Method filter mismatch
      expect(
        engine.matchRequest('https://app.example.com/api/v1/users', 'POST'),
      ).toBeNull();

      // Glob matching & method ALL
      expect(
        engine.matchRequest('https://shop.example.com/orders/9876/status', 'DELETE')?.id,
      ).toBe(globRule.id);
      expect(
        engine.matchRequest('https://shop.example.com/orders/9876/receipt', 'GET'),
      ).toBeNull();

      // Regex matching & method POST
      expect(
        engine.matchRequest('https://api.example.com/items/42', 'POST')?.id,
      ).toBe(regexRule.id);
      expect(
        engine.matchRequest('https://api.example.com/items/abc', 'POST'),
      ).toBeNull();
      expect(
        engine.matchRequest('https://api.example.com/items/42', 'GET'),
      ).toBeNull();
    });

    it('rejects malformed and unsafe ReDoS regex patterns without crashing', () => {
      const badPatterns = [
        '',
        '([unclosed-group',
        '(a+)+$',
        '([a-z]+)*$',
        '(a|a)+$',
        '(.|a)+$',
        '(foo)\\1+',
        'a'.repeat(257),
      ];

      for (const pattern of badPatterns) {
        const compiled = compileSafeRegex(pattern);
        expect(compiled.ok, `Expected regex "${pattern.slice(0, 32)}" to be rejected`).toBe(
          false,
        );
      }

      const engine = new MockEngine();
      expect(() =>
        engine.addRule({
          name: 'Malformed',
          matchType: 'regex',
          urlPattern: '[invalid',
          method: 'GET',
          statusCode: 200,
          responseBody: '{}',
        }),
      ).toThrow();

      expect(() =>
        engine.addRule({
          name: 'ReDoS',
          matchType: 'regex',
          urlPattern: '(a+)+$',
          method: 'GET',
          statusCode: 200,
          responseBody: '{}',
        }),
      ).toThrow(/ReDoS|nested quantifier/i);
    });

    it('skips disabled rules, enforces priority order, and respects viewport/profile scope', () => {
      const engine = new MockEngine();

      const first = engine.addRule({
        name: 'First Priority',
        matchType: 'substring',
        urlPattern: '/api/data',
        method: 'ALL',
        statusCode: 200,
        responseBody: '{"rank":1}',
      });
      const second = engine.addRule({
        name: 'Second Priority',
        matchType: 'substring',
        urlPattern: '/api/data',
        method: 'ALL',
        statusCode: 200,
        responseBody: '{"rank":2}',
      });
      const scoped = engine.addRule({
        name: 'Scoped Viewport Rule',
        matchType: 'substring',
        urlPattern: '/api/scoped',
        method: 'GET',
        statusCode: 200,
        responseBody: '{"scoped":true}',
        viewportId: 'vp-mobile',
        profileId: 'prof-1',
      });

      // Priority order: first registered enabled rule wins
      expect(engine.matchRequest('https://example.com/api/data', 'GET')?.id).toBe(
        first.id,
      );

      // Disabling first rule lets second rule match
      engine.toggleRule(first.id, false);
      expect(engine.matchRequest('https://example.com/api/data', 'GET')?.id).toBe(
        second.id,
      );

      // Disabling all active rules updates hasActiveRules
      engine.toggleRule(second.id, false);
      engine.toggleRule(scoped.id, false);
      expect(engine.hasActiveRules()).toBe(false);

      // Re-enable scoped rule and test viewport/profile filtering
      engine.toggleRule(scoped.id, true);
      expect(
        engine.matchRequest('https://example.com/api/scoped', 'GET', {
          viewportId: 'vp-desktop',
          profileId: 'prof-1',
        }),
      ).toBeNull();
      expect(
        engine.matchRequest('https://example.com/api/scoped', 'GET', {
          viewportId: 'vp-mobile',
          profileId: 'prof-1',
        })?.id,
      ).toBe(scoped.id);
    });
  });

  describe('Fulfillment payload building', () => {
    it('builds exact CDP Fetch.fulfillRequest payload with merged headers and base64 UTF-8 JSON body', () => {
      const engine = new MockEngine();
      const bodyText = '{"ok":true,"greeting":"Olá NavEasy 🚀"}';
      const rule = engine.addRule({
        name: 'JSON Auto Content-Type',
        matchType: 'substring',
        urlPattern: '/api/hello',
        method: 'GET',
        statusCode: 201,
        responseHeaders: [{ name: 'X-Custom-Mock', value: 'yes' }],
        responseBody: bodyText,
      });

      const payload = engine.buildFulfillPayload('req-100', rule);
      expect(payload.requestId).toBe('req-100');
      expect(payload.responseCode).toBe(201);
      expect(payload.responseHeaders).toEqual([
        { name: 'X-Custom-Mock', value: 'yes' },
        { name: 'Content-Type', value: 'application/json; charset=utf-8' },
      ]);
      expect(payload.body).toBe(Buffer.from(bodyText, 'utf8').toString('base64'));
      expect(Buffer.from(payload.body, 'base64').toString('utf8')).toBe(bodyText);

      // Does not duplicate Content-Type if rule already specifies one (case-insensitive)
      const customCtRule = engine.addRule({
        name: 'Explicit Content-Type',
        matchType: 'substring',
        urlPattern: '/api/custom',
        method: 'GET',
        statusCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'application/vnd.api+json' }],
        responseBody: '{"data":[]}',
      });
      const customPayload = engine.buildFulfillPayload('req-101', customCtRule);
      expect(customPayload.responseHeaders).toEqual([
        { name: 'content-type', value: 'application/vnd.api+json' },
      ]);
    });
  });

  describe('CDP Fetch.requestPaused integration', () => {
    it('fulfills matched HTTPS requests with exact payload, applies delay, and increments hit count', async () => {
      vi.useFakeTimers();
      try {
        const engine = new MockEngine();
        const hitSpy = vi.fn();
        engine.onHit(hitSpy);

        const body = '{"user":"mocked","balance":999}';
        const rule = engine.addRule({
          name: 'HTTPS Profile Mock',
          matchType: 'glob',
          urlPattern: 'https://api.bank.example.com/v2/profile*',
          method: 'GET',
          statusCode: 200,
          delayMs: 120,
          responseHeaders: [{ name: 'X-NavEasy-Mock', value: 'hit' }],
          responseBody: body,
        });

        const dbg = createMockDebugger(true);
        const params: FetchRequestPausedParams = {
          requestId: 'cdp-req-1',
          request: {
            url: 'https://api.bank.example.com/v2/profile?full=1',
            method: 'GET',
          },
        };

        const outcomePromise = engine.handleRequestPaused(dbg, params, {
          viewportId: 'vp-1',
          profileId: 'default',
        });

        // Must wait for delayMs before fulfilling
        expect(dbg.sendCommand).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(120);

        const outcome = await outcomePromise;
        expect(outcome.matched).toBe(true);
        expect(outcome.fulfilled).toBe(true);
        expect(outcome.rule?.id).toBe(rule.id);
        expect(outcome.rule?.hitCount).toBe(1);

        expect(dbg.sendCommand).toHaveBeenCalledTimes(1);
        expect(dbg.sendCommand).toHaveBeenCalledWith('Fetch.fulfillRequest', {
          requestId: 'cdp-req-1',
          responseCode: 200,
          responseHeaders: [
            { name: 'X-NavEasy-Mock', value: 'hit' },
            { name: 'Content-Type', value: 'application/json; charset=utf-8' },
          ],
          body: Buffer.from(body, 'utf8').toString('base64'),
        });

        expect(hitSpy).toHaveBeenCalledTimes(1);
        expect(hitSpy.mock.calls[0]?.[0]).toMatchObject({
          ruleId: rule.id,
          hitCount: 1,
          statusCode: 200,
          viewportId: 'vp-1',
          profileId: 'default',
        });

        engine.clearHits();
        expect(engine.listRules()[0]?.hitCount).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('calls Fetch.continueRequest for unmatched requests', async () => {
      const engine = new MockEngine([
        {
          name: 'Only Billing',
          matchType: 'substring',
          urlPattern: '/api/billing',
          method: 'POST',
          statusCode: 200,
          responseBody: '{}',
        },
      ]);
      const dbg = createMockDebugger(true);

      const outcome = await engine.handleRequestPaused(
        dbg,
        {
          requestId: 'cdp-req-2',
          request: { url: 'https://example.com/api/health', method: 'GET' },
        },
        { viewportId: 'vp-1', profileId: 'default' },
      );

      expect(outcome).toEqual({ matched: false, fulfilled: false });
      expect(dbg.sendCommand).toHaveBeenCalledTimes(1);
      expect(dbg.sendCommand).toHaveBeenCalledWith('Fetch.continueRequest', {
        requestId: 'cdp-req-2',
      });
    });

    it('handles detached debugger and sendCommand errors gracefully without throwing', async () => {
      const engine = new MockEngine([
        {
          name: 'Always Match',
          matchType: 'substring',
          urlPattern: 'example.com',
          method: 'ALL',
          statusCode: 500,
          responseBody: '{"err":true}',
        },
      ]);

      // Case 1: debugger already detached before matched fulfillment
      const detachedDbg = createMockDebugger(false);
      const res1 = await engine.handleRequestPaused(
        detachedDbg,
        {
          requestId: 'req-det-1',
          request: { url: 'https://example.com/a', method: 'GET' },
        },
        { viewportId: 'vp-1', profileId: 'default' },
      );
      expect(res1.matched).toBe(true);
      expect(res1.fulfilled).toBe(false);
      expect(res1.error).toMatch(/detached/i);
      expect(detachedDbg.sendCommand).not.toHaveBeenCalled();

      // Case 2: sendCommand rejects (e.g., debugger detached mid-flight)
      const failingDbg = createMockDebugger(true);
      failingDbg.sendCommand.mockRejectedValueOnce(new Error('Debugger is not attached'));
      const res2 = await engine.handleRequestPaused(
        failingDbg,
        {
          requestId: 'req-det-2',
          request: { url: 'https://example.com/b', method: 'GET' },
        },
        { viewportId: 'vp-1', profileId: 'default' },
      );
      expect(res2.matched).toBe(true);
      expect(res2.fulfilled).toBe(false);
      expect(res2.error).toContain('Debugger is not attached');

      // Case 3: unmatched request when debugger rejects continueRequest
      const failingContinueDbg = createMockDebugger(true);
      failingContinueDbg.sendCommand.mockRejectedValueOnce(new Error('Target closed'));
      const res3 = await engine.handleRequestPaused(
        failingContinueDbg,
        {
          requestId: 'req-det-3',
          request: { url: 'https://other.org/c', method: 'GET' },
        },
        { viewportId: 'vp-1', profileId: 'default' },
      );
      expect(res3.matched).toBe(false);
      expect(res3.fulfilled).toBe(false);
      expect(res3.error).toContain('Target closed');
    });

    it('integrates with CdpNetworkManager to toggle Fetch.enable/disable and guard attach("1.3")', async () => {
      const engine = new MockEngine();
      const cdp = new CdpNetworkManager({ mockEngine: engine });
      const dbg = createMockDebugger(false);

      await cdp.attachViewport('vp-1', 'default', dbg);
      expect(dbg.attach).toHaveBeenCalledTimes(1);
      expect(dbg.attach).toHaveBeenCalledWith('1.3');
      // No active rules -> Fetch.enable should NOT have been called yet
      expect(
        dbg.sendCommand.mock.calls.some(([method]) => method === 'Fetch.enable'),
      ).toBe(false);

      // Adding an active rule enables Fetch interception automatically
      const rule = engine.addRule({
        name: 'Auto Fetch Toggle',
        matchType: 'substring',
        urlPattern: '/api/mocked',
        method: 'GET',
        statusCode: 200,
        responseBody: '{"mocked":true}',
      });
      await cdp.syncFetchInterception();
      expect(
        dbg.sendCommand.mock.calls.some(([method]) => method === 'Fetch.enable'),
      ).toBe(true);

      // Disabling the last active rule disables Fetch interception
      engine.toggleRule(rule.id, false);
      await cdp.syncFetchInterception();
      expect(
        dbg.sendCommand.mock.calls.some(([method]) => method === 'Fetch.disable'),
      ).toBe(true);

      cdp.dispose();
    });

    it('never hangs in attachViewport when Network.enable/Page.enable stall on an uninitialized view and supports ensureDomainsEnabled', async () => {
      const engine = new MockEngine();
      const cdp = new CdpNetworkManager({
        mockEngine: engine,
        domainEnableTimeoutMs: 40,
        commandTimeoutMs: 60,
      });

      let resolveNetworkEnable!: () => void;
      const pendingNetworkEnable = new Promise<void>((resolve) => {
        resolveNetworkEnable = resolve;
      });

      const dbg = createMockDebugger(false);
      dbg.sendCommand.mockImplementation((method: string) => {
        if (method === 'Network.enable') {
          return pendingNetworkEnable;
        }
        if (method === 'Page.enable' || method === 'Emulation.setDeviceMetricsOverride') {
          return new Promise(() => {
            // Never resolves — simulates uninitialized Electron 45 WebContentsView
          });
        }
        return Promise.resolve({});
      });

      const started = Date.now();
      await cdp.attachViewport('vp-cold', 'default', dbg);
      const elapsed = Date.now() - started;

      expect(dbg.attach).toHaveBeenCalledWith('1.3');
      expect(elapsed).toBeLessThan(400);

      // sendCommand also times out cleanly instead of hanging forever
      await expect(
        cdp.sendCommand('vp-cold', 'Emulation.setDeviceMetricsOverride', { width: 390 }),
      ).rejects.toBeInstanceOf(CdpCommandTimeoutError);

      // Once the renderer target becomes ready, queued Network.enable settles cleanly
      resolveNetworkEnable();
      await cdp.ensureDomainsEnabled('vp-cold');

      const networkEnableCalls = dbg.sendCommand.mock.calls.filter(
        ([method]) => method === 'Network.enable',
      );
      expect(networkEnableCalls).toHaveLength(1);

      // Internal about:blank navigations are ignored, while http(s) requests are recorded
      dbg.emitMessage('Network.requestWillBeSent', {
        requestId: 'blank-1',
        request: { url: 'about:blank', method: 'GET', headers: {} },
        type: 'Document',
      });
      dbg.emitMessage('Network.requestWillBeSent', {
        requestId: 'http-1',
        request: { url: 'http://127.0.0.1:8080/api/ping', method: 'GET', headers: {} },
        type: 'Fetch',
      });
      expect(cdp.listEntries('vp-cold').map((e) => e.url)).toEqual([
        'http://127.0.0.1:8080/api/ping',
      ]);

      cdp.dispose();
    });
  });

  describe('v2 MockEngine — Persistence, Auto-CORS / OPTIONS Preflight, Priority & Import/Export', () => {
    const tempDirs: string[] = [];

    function makeStorageFile(): string {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naveasy-mocks-'));
      tempDirs.push(dir);
      return path.join(dir, 'mocks.json');
    }

    afterEach(() => {
      while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir && fs.existsSync(dir)) {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }
    });

    it('persists rules to JSON on disk and safely skips corrupt/ReDoS entries on reload', () => {
      const storagePath = makeStorageFile();
      const engine1 = new MockEngine({ storagePath });

      const added = engine1.addRule({
        name: 'Persisted Auth Mock',
        matchType: 'substring',
        urlPattern: '/api/auth',
        method: 'POST',
        statusCode: 200,
        autoCors: true,
        responseBody: '{"token":"persisted"}',
      });

      expect(fs.existsSync(storagePath)).toBe(true);

      // Inject a corrupt/ReDoS entry alongside the valid persisted rule
      const rawDisk = JSON.parse(fs.readFileSync(storagePath, 'utf8')) as {
        rules: unknown[];
      };
      rawDisk.rules.push({
        id: 'bad-redos',
        name: 'Evil',
        matchType: 'regex',
        urlPattern: '(a+)+$',
        method: 'GET',
        statusCode: 200,
        responseBody: '{}',
      });
      fs.writeFileSync(storagePath, JSON.stringify(rawDisk), 'utf8');

      // Reload into a new MockEngine instance
      const engine2 = new MockEngine({ storagePath });
      const loaded = engine2.listRules();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.id).toBe(added.id);
      expect(loaded[0]?.autoCors).toBe(true);
      expect(loaded[0]?.responseBody).toBe('{"token":"persisted"}');
    });

    it('supports Auto-CORS header injection, Origin reflection, and synthetic 204 OPTIONS preflight', async () => {
      const engine = new MockEngine([
        {
          name: 'Cross-Origin POST Mock',
          matchType: 'substring',
          urlPattern: '/api/orders',
          method: 'POST',
          statusCode: 201,
          autoCors: true,
          responseBody: '{"orderId":77}',
        },
      ]);

      const dbg = createMockDebugger(true);

      // 1. OPTIONS preflight automatically answered with 204 + reflected Origin & requested headers
      const preflightOutcome = await engine.handleRequestPaused(
        dbg,
        {
          requestId: 'preflight-1',
          request: {
            url: 'https://api.partner.example.com/api/orders',
            method: 'OPTIONS',
            headers: {
              Origin: 'https://app.example.com',
              'Access-Control-Request-Method': 'POST',
              'Access-Control-Request-Headers': 'Authorization, X-Trace-Id',
            },
          },
        },
        { viewportId: 'vp-1', profileId: 'default' },
      );

      expect(preflightOutcome.matched).toBe(true);
      expect(preflightOutcome.fulfilled).toBe(true);
      expect(preflightOutcome.statusCode).toBe(204);
      expect(preflightOutcome.responseHeaders).toEqual(
        expect.arrayContaining([
          { name: 'Access-Control-Allow-Origin', value: 'https://app.example.com' },
          { name: 'Access-Control-Allow-Credentials', value: 'true' },
          { name: 'Vary', value: 'Origin' },
          { name: 'Access-Control-Allow-Headers', value: 'Authorization, X-Trace-Id' },
          { name: 'Access-Control-Max-Age', value: '600' },
        ]),
      );

      // 2. Actual POST request receives Auto-CORS headers + raw responseBody in outcome
      const postOutcome = await engine.handleRequestPaused(
        dbg,
        {
          requestId: 'post-1',
          request: {
            url: 'https://api.partner.example.com/api/orders',
            method: 'POST',
            headers: { Origin: 'https://app.example.com' },
          },
        },
        { viewportId: 'vp-1', profileId: 'default' },
      );

      expect(postOutcome.matched).toBe(true);
      expect(postOutcome.fulfilled).toBe(true);
      expect(postOutcome.statusCode).toBe(201);
      expect(postOutcome.responseBody).toBe('{"orderId":77}');
      expect(postOutcome.responseHeaders).toEqual(
        expect.arrayContaining([
          { name: 'Access-Control-Allow-Origin', value: 'https://app.example.com' },
          { name: 'Access-Control-Allow-Credentials', value: 'true' },
          { name: 'Content-Type', value: 'application/json; charset=utf-8' },
        ]),
      );

      // 3. Without Origin header, Auto-CORS uses '*' without credentials
      const noOriginPayload = engine.buildFulfillPayload(
        'req-no-origin',
        engine.listRules()[0]!,
      );
      expect(noOriginPayload.responseHeaders).toEqual(
        expect.arrayContaining([
          { name: 'Access-Control-Allow-Origin', value: '*' },
        ]),
      );
      expect(
        noOriginPayload.responseHeaders.some(
          (h) => h.name.toLowerCase() === 'access-control-allow-credentials',
        ),
      ).toBe(false);
    });

    it('reorders priority via moveRule and safely exports/imports JSON (merge & replace)', () => {
      const engine = new MockEngine();
      const r1 = engine.addRule({
        name: 'Rule A',
        matchType: 'substring',
        urlPattern: '/api/v1',
        method: 'GET',
        statusCode: 200,
        responseBody: '{"a":1}',
      });
      const r2 = engine.addRule({
        name: 'Rule B',
        matchType: 'substring',
        urlPattern: '/api/v1',
        method: 'GET',
        statusCode: 200,
        responseBody: '{"b":2}',
      });

      expect(engine.matchRequest('https://example.com/api/v1', 'GET')?.id).toBe(r1.id);

      // Move Rule B up -> Rule B now takes priority
      engine.moveRule(r2.id, 'up');
      expect(engine.matchRequest('https://example.com/api/v1', 'GET')?.id).toBe(r2.id);

      // Export & import into fresh engine
      const exported = engine.exportRulesJson();
      const target = new MockEngine([
        {
          name: 'Existing',
          matchType: 'substring',
          urlPattern: '/existing',
          method: 'GET',
          statusCode: 200,
          responseBody: '{}',
        },
      ]);

      target.importRulesJson(exported, 'merge');
      expect(target.listRules()).toHaveLength(3);

      target.importRulesJson(exported, 'replace');
      expect(target.listRules()).toHaveLength(2);
      expect(target.listRules()[0]?.name).toBe('Rule B');

      // Atomic validation: invalid import leaves existing rules untouched
      expect(() =>
        target.importRulesJson(
          JSON.stringify([
            {
              name: 'Bad ReDoS',
              matchType: 'regex',
              urlPattern: '(a+)+$',
              method: 'GET',
              statusCode: 200,
              responseBody: '{}',
            },
          ]),
          'replace',
        ),
      ).toThrow();
      expect(target.listRules()).toHaveLength(2);
    });
  });

  describe('v2 CdpNetworkManager — Batching, Throttling, Cache, Console & TLS/API Audit', () => {
    it('coalesces rapid NetworkEntry updates into 50ms batches, applies throttling/cache, and captures unified console logs', async () => {
      vi.useFakeTimers();
      try {
        const engine = new MockEngine();
        const cdp = new CdpNetworkManager({ mockEngine: engine, batchIntervalMs: 50 });
        const batchSpy = vi.fn();
        const consoleSpy = vi.fn();
        cdp.onNetworkBatch(batchSpy);
        cdp.onConsoleEntry(consoleSpy);

        const dbg1 = createMockDebugger(false);
        await cdp.attachViewport('vp-1', 'default', dbg1);

        // Apply global throttling & cache disable
        await cdp.setNetworkConditions('all', 'fast-3g');
        await cdp.setCacheDisabled('all', true);
        expect(cdp.getNetworkCondition('vp-1')).toBe('fast-3g');
        expect(cdp.isCacheDisabled('vp-1')).toBe(true);
        expect(dbg1.sendCommand).toHaveBeenCalledWith(
          'Network.emulateNetworkConditions',
          expect.objectContaining({ offline: false, latency: 150 }),
        );
        expect(dbg1.sendCommand).toHaveBeenCalledWith('Network.setCacheDisabled', {
          cacheDisabled: true,
        });

        // Newly attached viewport inherits global throttling & cache disable
        const dbg2 = createMockDebugger(false);
        await cdp.attachViewport('vp-2', 'default', dbg2);
        expect(dbg2.sendCommand).toHaveBeenCalledWith(
          'Network.emulateNetworkConditions',
          expect.objectContaining({ latency: 150 }),
        );
        expect(dbg2.sendCommand).toHaveBeenCalledWith('Network.setCacheDisabled', {
          cacheDisabled: true,
        });

        // Multiple rapid events on the same request coalesce into 1 batch callback
        dbg1.emitMessage('Network.requestWillBeSent', {
          requestId: 'r-1',
          request: { url: 'https://api.example.com/data', method: 'GET', headers: {} },
          type: 'Fetch',
        });
        dbg1.emitMessage('Network.responseReceived', {
          requestId: 'r-1',
          type: 'Fetch',
          response: {
            url: 'https://api.example.com/data',
            status: 200,
            statusText: 'OK',
            mimeType: 'application/json',
            headers: { 'Content-Type': 'application/json' },
          },
        });

        expect(batchSpy).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(50);
        expect(batchSpy).toHaveBeenCalledTimes(1);
        expect(batchSpy.mock.calls[0]?.[0]).toHaveLength(1);
        expect(batchSpy.mock.calls[0]?.[0]?.[0]?.status).toBe(200);

        // Unified Console capture (Runtime.consoleAPICalled, Runtime.exceptionThrown, Log.entryAdded)
        dbg1.emitMessage('Runtime.consoleAPICalled', {
          type: 'error',
          args: [{ type: 'string', value: 'Boom!' }, { type: 'number', value: 500 }],
          timestamp: 1700000000,
        });
        dbg1.emitMessage('Runtime.exceptionThrown', {
          timestamp: 1700000001,
          exceptionDetails: {
            text: 'Uncaught TypeError',
            url: 'https://app.example.com/app.js',
            lineNumber: 42,
            exception: { description: 'TypeError: x is undefined' },
          },
        });
        dbg1.emitMessage('Log.entryAdded', {
          entry: {
            level: 'warning',
            text: 'Deprecated API used',
            url: 'https://app.example.com/app.js',
            lineNumber: 12,
          },
        });

        const logs = cdp.listConsoleEntries('vp-1');
        expect(logs).toHaveLength(3);
        expect(logs[0]).toMatchObject({ level: 'error', text: 'Boom! 500' });
        expect(logs[1]).toMatchObject({
          level: 'exception',
          text: 'TypeError: x is undefined',
          lineNumber: 43,
        });
        expect(logs[2]).toMatchObject({ level: 'warn', text: 'Deprecated API used' });
        expect(consoleSpy).toHaveBeenCalledTimes(3);

        cdp.clearConsoleEntries('vp-1');
        expect(cdp.listConsoleEntries('vp-1')).toHaveLength(0);

        // Synthetic entry recording (used by Replay)
        const synthetic = cdp.recordSyntheticEntry({
          requestId: 'replay-1',
          viewportId: 'vp-1',
          profileId: 'default',
          url: 'https://api.example.com/replay',
          method: 'POST',
          resourceType: 'Replay',
          status: 202,
          startedAt: Date.now(),
          durationMs: 18,
          requestHeaders: [],
          responseHeaders: [],
          mocked: false,
          jwts: [],
        });
        expect(synthetic.id).toBeTruthy();
        expect(cdp.listEntries('vp-1').some((e) => e.url === 'https://api.example.com/replay')).toBe(true);

        cdp.dispose();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
