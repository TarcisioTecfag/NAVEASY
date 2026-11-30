import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildPartition,
  DEFAULT_PROFILE_ID,
  HistoryStore,
  sanitizeDownloadFilename,
  SessionManager,
  type ElectronProxyArg,
  type SessionCookiesLike,
  type SessionLike,
} from '../src/main/sessionManager';

interface StoredCookie {
  url: string;
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: string;
  expirationDate?: number;
}

interface MockSession extends SessionLike {
  partition: string;
  setProxy: ReturnType<typeof vi.fn<(config: ElectronProxyArg) => Promise<void>>>;
  clearStorageData: ReturnType<
    typeof vi.fn<(options?: { storages?: string[] }) => Promise<void>>
  >;
  clearCache: ReturnType<typeof vi.fn<() => Promise<void>>>;
  clearAuthCache: ReturnType<typeof vi.fn<() => Promise<void>>>;
  clearHostResolverCache: ReturnType<typeof vi.fn<() => Promise<void>>>;
  cookies: SessionCookiesLike;
  storedCookies: StoredCookie[];
}

function createMockSessionHarness(options?: {
  onCreateSetProxy?: (partition: string, config: ElectronProxyArg) => Promise<void>;
}) {
  const sessions = new Map<string, MockSession>();
  const factory = vi.fn((partition: string): SessionLike => {
    const existing = sessions.get(partition);
    if (existing) return existing;
    const storedCookies: StoredCookie[] = [];
    const cookies: SessionCookiesLike = {
      get: vi.fn(async (filter) => {
        return storedCookies.filter((c) => {
          if (filter.url && !c.url.startsWith(filter.url) && !filter.url.includes(c.domain)) {
            return false;
          }
          if (filter.name && c.name !== filter.name) return false;
          if (filter.domain && c.domain !== filter.domain) return false;
          return true;
        });
      }),
      set: vi.fn(async (details) => {
        const parsed = new URL(details.url);
        const name = details.name ?? '';
        const idx = storedCookies.findIndex((c) => c.name === name && c.url === details.url);
        const entry: StoredCookie = {
          url: details.url,
          name,
          value: details.value ?? '',
          domain: details.domain ?? parsed.hostname,
          path: details.path ?? '/',
          secure: Boolean(details.secure),
          httpOnly: Boolean(details.httpOnly),
          sameSite: details.sameSite ?? 'unspecified',
          expirationDate: details.expirationDate,
        };
        if (idx >= 0) storedCookies[idx] = entry;
        else storedCookies.push(entry);
      }),
      remove: vi.fn(async (url, name) => {
        const idx = storedCookies.findIndex((c) => c.name === name && c.url === url);
        if (idx >= 0) storedCookies.splice(idx, 1);
      }),
    };
    const ses: MockSession = {
      partition,
      setProxy: vi.fn(async (cfg: ElectronProxyArg) => {
        if (options?.onCreateSetProxy) {
          await options.onCreateSetProxy(partition, cfg);
        }
      }),
      clearStorageData: vi.fn(async () => undefined),
      clearCache: vi.fn(async () => undefined),
      clearAuthCache: vi.fn(async () => undefined),
      clearHostResolverCache: vi.fn(async () => undefined),
      cookies,
      storedCookies,
    };
    sessions.set(partition, ses);
    return ses;
  });
  return { sessions, factory };
}

describe('SessionManager — Isolated Profiles, Partitions, Persistence & Proxy', () => {
  const tempDirs: string[] = [];

  function makeStoragePath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naveasy-sessions-'));
    tempDirs.push(dir);
    return path.join(dir, 'profiles.json');
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('builds real persistent (persist:<id>) vs ephemeral memory-only (temp:<id>) partitions', () => {
    expect(buildPartition('work', 'persist')).toBe('persist:work');
    const ephemeral = buildPartition('incognito-1', 'temp');
    expect(ephemeral).toBe('temp:incognito-1');
    expect(ephemeral.startsWith('persist:')).toBe(false);
  });

  it('initializes with a default persistent profile active', () => {
    const { factory } = createMockSessionHarness();
    const manager = new SessionManager({
      storagePath: makeStoragePath(),
      sessionFactory: factory,
    });

    const active = manager.getActiveProfile();
    expect(active.id).toBe(DEFAULT_PROFILE_ID);
    expect(active.kind).toBe('persist');
    expect(active.partition).toBe('persist:default');
    expect(active.isDefault).toBe(true);
    expect(manager.listProfiles()).toHaveLength(1);
  });

  it('creates persistent and ephemeral profiles with strictly isolated partitions and proxies', async () => {
    const { sessions, factory } = createMockSessionHarness();
    let seq = 0;
    const manager = new SessionManager({
      storagePath: makeStoragePath(),
      sessionFactory: factory,
      idGenerator: () => `prof-${++seq}`,
    });

    const saved = await manager.createProfile({
      name: 'Client A',
      kind: 'persist',
      proxy: {
        mode: 'fixed_servers',
        proxyRules: 'http=127.0.0.1:8080;https=127.0.0.1:8080',
        proxyBypassRules: '<local>',
      },
    });

    const ephemeral = await manager.createProfile({
      name: 'RAM Session',
      kind: 'temp',
    });

    expect(saved.partition).toBe('persist:prof-1');
    expect(ephemeral.partition).toBe('temp:prof-2');
    expect(ephemeral.partition.startsWith('persist:')).toBe(false);
    expect(saved.partition).not.toBe(ephemeral.partition);

    const savedSession = sessions.get(saved.partition);
    const ephemeralSession = sessions.get(ephemeral.partition);
    expect(savedSession).toBeDefined();
    expect(ephemeralSession).toBeDefined();
    expect(savedSession).not.toBe(ephemeralSession);

    expect(savedSession?.setProxy).toHaveBeenCalledWith({
      mode: 'fixed_servers',
      proxyRules: 'http=127.0.0.1:8080;https=127.0.0.1:8080',
      proxyBypassRules: '<local>',
    });
    expect(ephemeralSession?.setProxy).toHaveBeenCalledWith({
      mode: 'direct',
    });

    // Updating proxy on ephemeral profile MUST NOT touch saved profile's session
    savedSession?.setProxy.mockClear();
    await manager.setProfileProxy(ephemeral.id, {
      mode: 'pac_script',
      pacScript: 'http://localhost:9000/proxy.pac',
    });

    expect(ephemeralSession?.setProxy).toHaveBeenLastCalledWith({
      mode: 'pac_script',
      pacScript: 'http://localhost:9000/proxy.pac',
    });
    expect(savedSession?.setProxy).not.toHaveBeenCalled();
  });

  it('persists saved profiles to disk and NEVER persists ephemeral profiles across restarts', async () => {
    const storagePath = makeStoragePath();
    const harness1 = createMockSessionHarness();
    let seq = 0;

    const manager1 = new SessionManager({
      storagePath,
      sessionFactory: harness1.factory,
      idGenerator: () => `p-${++seq}`,
    });

    const saved = await manager1.createProfile({
      name: 'Persistent Dev',
      kind: 'persist',
      proxy: { mode: 'system' },
    });
    const ephemeral = await manager1.createProfile({
      name: 'Throwaway RAM',
      kind: 'temp',
      proxy: { mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:1080' },
    });

    // Inspect raw JSON file written to disk
    const rawDisk = JSON.parse(fs.readFileSync(storagePath, 'utf8')) as Array<{
      id: string;
      kind: string;
      partition: string;
    }>;
    expect(rawDisk.some((p) => p.id === saved.id)).toBe(true);
    expect(rawDisk.some((p) => p.id === ephemeral.id)).toBe(false);
    expect(rawDisk.every((p) => p.kind === 'persist')).toBe(true);
    expect(rawDisk.every((p) => p.partition.startsWith('persist:'))).toBe(true);

    // Simulate restart by instantiating a new SessionManager with the same storagePath
    const harness2 = createMockSessionHarness();
    const manager2 = new SessionManager({
      storagePath,
      sessionFactory: harness2.factory,
    });

    const rehydrated = manager2.listProfiles();
    expect(rehydrated.map((p) => p.id)).toContain(DEFAULT_PROFILE_ID);
    expect(rehydrated.map((p) => p.id)).toContain(saved.id);
    expect(rehydrated.map((p) => p.id)).not.toContain(ephemeral.id);

    const restoredSaved = manager2.getProfile(saved.id);
    expect(restoredSaved?.proxy.mode).toBe('system');
    expect(restoredSaved?.partition).toBe(`persist:${saved.id}`);
  });

  it('refuses to hydrate tampered ephemeral entries from disk', () => {
    const storagePath = makeStoragePath();
    fs.writeFileSync(
      storagePath,
      JSON.stringify([
        {
          id: 'default',
          name: 'Padrão',
          kind: 'persist',
          partition: 'persist:default',
          proxy: { mode: 'direct' },
          isDefault: true,
          createdAt: Date.now(),
        },
        {
          id: 'tampered',
          name: 'Should Not Load',
          kind: 'temp',
          partition: 'temp:tampered',
          proxy: { mode: 'direct' },
          createdAt: Date.now(),
        },
      ]),
      'utf8',
    );

    const { factory } = createMockSessionHarness();
    const manager = new SessionManager({ storagePath, sessionFactory: factory });
    expect(manager.getProfile('tampered')).toBeUndefined();
  });

  it('clearProfileData clears storage, cache, auth cache, and host resolver cache ONLY on the target session', async () => {
    const { sessions, factory } = createMockSessionHarness();
    let seq = 0;
    const manager = new SessionManager({
      storagePath: makeStoragePath(),
      sessionFactory: factory,
      idGenerator: () => `iso-${++seq}`,
    });

    const profA = await manager.createProfile({ name: 'Alpha', kind: 'persist' });
    const profB = await manager.createProfile({ name: 'Beta', kind: 'temp' });

    await manager.clearProfileData(profA.id);

    const sesA = sessions.get(profA.partition);
    const sesB = sessions.get(profB.partition);

    expect(sesA?.clearStorageData).toHaveBeenCalledTimes(1);
    const storageArg = sesA?.clearStorageData.mock.calls[0]?.[0];
    expect(storageArg?.storages).toEqual(
      expect.arrayContaining(['cookies', 'localstorage', 'indexdb', 'serviceworkers']),
    );
    expect(sesA?.clearCache).toHaveBeenCalledTimes(1);
    expect(sesA?.clearAuthCache).toHaveBeenCalledTimes(1);
    expect(sesA?.clearHostResolverCache).toHaveBeenCalledTimes(1);

    // Profile B must remain completely untouched
    expect(sesB?.clearStorageData).not.toHaveBeenCalled();
    expect(sesB?.clearCache).not.toHaveBeenCalled();

    await expect(manager.clearProfileData('does-not-exist')).rejects.toThrow();
  });

  it('guards deleting default profile and safely falls back when deleting active profile', async () => {
    const storagePath = makeStoragePath();
    const { sessions, factory } = createMockSessionHarness();
    let seq = 0;
    const manager = new SessionManager({
      storagePath,
      sessionFactory: factory,
      idGenerator: () => `del-${++seq}`,
    });

    // Guard default profile
    await expect(manager.deleteProfile(DEFAULT_PROFILE_ID)).rejects.toThrow(
      /default/i,
    );

    const custom = await manager.createProfile({ name: 'Disposable', kind: 'persist' });
    manager.switchProfile(custom.id);
    expect(manager.getActiveProfileId()).toBe(custom.id);

    const onChangeSpy = vi.fn();
    const unsubscribe = manager.onChange(onChangeSpy);

    const result = await manager.deleteProfile(custom.id);
    expect(result).toEqual({ deleted: true, activeProfileId: DEFAULT_PROFILE_ID });
    expect(manager.getActiveProfileId()).toBe(DEFAULT_PROFILE_ID);
    expect(manager.getProfile(custom.id)).toBeUndefined();
    expect(onChangeSpy).toHaveBeenCalledTimes(1);

    // Best-effort cleanup invoked before removing
    const deletedSession = sessions.get(custom.partition);
    expect(deletedSession?.clearStorageData).toHaveBeenCalledTimes(1);
    expect(deletedSession?.clearCache).toHaveBeenCalledTimes(1);

    // Verify deletion persisted to disk
    const rawDisk = JSON.parse(fs.readFileSync(storagePath, 'utf8')) as Array<{
      id: string;
    }>;
    expect(rawDisk.some((p) => p.id === custom.id)).toBe(false);

    unsubscribe();
    await expect(manager.deleteProfile('nonexistent')).rejects.toThrow();
  });

  it('ensureSessionReady awaits initial setProxy completion to eliminate startup proxy races', async () => {
    let proxyResolved = false;
    let releaseProxy!: () => void;
    const proxyGate = new Promise<void>((resolve) => {
      releaseProxy = () => {
        proxyResolved = true;
        resolve();
      };
    });

    const storagePath = makeStoragePath();
    fs.writeFileSync(
      storagePath,
      JSON.stringify([
        {
          id: 'default',
          name: 'Padrão',
          kind: 'persist',
          partition: 'persist:default',
          proxy: { mode: 'fixed_servers', proxyRules: 'http=127.0.0.1:8080' },
          isDefault: true,
          createdAt: Date.now(),
        },
      ]),
      'utf8',
    );

    const { factory } = createMockSessionHarness({
      onCreateSetProxy: async () => proxyGate,
    });
    const manager = new SessionManager({ storagePath, sessionFactory: factory });

    let readySettled = false;
    const readyPromise = manager.ensureSessionReady(DEFAULT_PROFILE_ID).then((ses) => {
      readySettled = true;
      return ses;
    });

    await Promise.resolve();
    expect(readySettled).toBe(false);
    expect(proxyResolved).toBe(false);

    releaseProxy();
    await readyPromise;
    expect(readySettled).toBe(true);
    expect(proxyResolved).toBe(true);
  });

  it('isolates listCookies, setCookie, and removeCookie per profile partition and enforces URL allowlist', async () => {
    const { factory } = createMockSessionHarness();
    let seq = 0;
    const manager = new SessionManager({
      storagePath: makeStoragePath(),
      sessionFactory: factory,
      idGenerator: () => `ck-${++seq}`,
    });

    const tempProf = await manager.createProfile({ name: 'Isolated RAM', kind: 'temp' });

    await manager.setCookie(tempProf.id, {
      url: 'https://app.example.com/',
      name: 'auth_token',
      value: 'secret-ram',
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
    });

    const tempCookies = await manager.listCookies(tempProf.id);
    const defaultCookies = await manager.listCookies(DEFAULT_PROFILE_ID);

    expect(tempCookies).toHaveLength(1);
    expect(tempCookies[0]).toMatchObject({
      name: 'auth_token',
      value: 'secret-ram',
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
    });
    // Default partition must NOT see temp profile's cookie
    expect(defaultCookies).toHaveLength(0);

    // Reject disallowed URL schemes on cookie APIs
    await expect(
      manager.setCookie(tempProf.id, {
        url: 'javascript:alert(1)',
        name: 'bad',
        value: '1',
      }),
    ).rejects.toThrow();
    await expect(
      manager.removeCookie(tempProf.id, 'file:///etc/passwd', 'auth_token'),
    ).rejects.toThrow();

    await manager.removeCookie(tempProf.id, 'https://app.example.com/', 'auth_token');
    expect(await manager.listCookies(tempProf.id)).toHaveLength(0);
  });

  it('invokes onSessionCreated exactly once per isolated session', async () => {
    const { factory } = createMockSessionHarness();
    const manager = new SessionManager({
      storagePath: makeStoragePath(),
      sessionFactory: factory,
    });

    const createdPartitions: string[] = [];
    const unsub = manager.onSessionCreated((_ses, profile) => {
      createdPartitions.push(profile.partition);
    });

    await manager.ensureSessionReady(DEFAULT_PROFILE_ID);
    await manager.ensureSessionReady(DEFAULT_PROFILE_ID);
    manager.getSessionForProfile(DEFAULT_PROFILE_ID);

    expect(createdPartitions).toEqual(['persist:default']);
    unsub();
  });
});

describe('HistoryStore & sanitizeDownloadFilename (v2.3)', () => {
  const tempDirs: string[] = [];

  function makeHistoryPath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naveasy-history-'));
    tempDirs.push(dir);
    return path.join(dir, 'naveasy-history.json');
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('persists history for persist: profiles, keeps temp: history strictly in RAM, and isolates per profile', () => {
    const historyPath = makeHistoryPath();
    const isPersist = (pid: string) => pid === 'default' || pid === 'work';
    const store = new HistoryStore(historyPath, isPersist);

    expect(
      store.recordVisit({
        url: 'https://docs.example.com/guide',
        title: 'Docs Guide',
        favicon: 'https://docs.example.com/favicon.ico',
        profileId: 'default',
      }),
    ).toBe(true);

    // Repeat visit deduplicates & increments visitCount
    expect(
      store.recordVisit({
        url: 'https://docs.example.com/guide',
        title: 'Docs Guide Updated',
        profileId: 'default',
      }),
    ).toBe(true);

    // Ephemeral profile visit stays in RAM ONLY
    expect(
      store.recordVisit({
        url: 'https://secret-ephemeral.example.com/admin',
        title: 'Ephemeral Secret',
        profileId: 'temp-ram-1',
      }),
    ).toBe(true);

    // Reject disallowed URL schemes & unsafe favicons
    expect(
      store.recordVisit({
        url: 'file:///etc/passwd',
        title: 'Local File',
        profileId: 'default',
      }),
    ).toBe(false);
    expect(
      store.recordVisit({
        url: 'javascript:alert(1)',
        title: 'XSS',
        profileId: 'default',
      }),
    ).toBe(false);

    // Strict per-profile isolation
    const defaultHist = store.list({ profileId: 'default' });
    const tempHist = store.list({ profileId: 'temp-ram-1' });
    expect(defaultHist).toHaveLength(1);
    expect(defaultHist[0].visitCount).toBe(2);
    expect(defaultHist[0].title).toBe('Docs Guide Updated');
    expect(defaultHist[0].favicon).toBe('https://docs.example.com/favicon.ico');
    expect(tempHist).toHaveLength(1);
    expect(tempHist[0].url).toBe('https://secret-ephemeral.example.com/admin');

    // Disk JSON MUST contain ONLY persistent profile history (ZERO ephemeral records!)
    const rawDisk = JSON.parse(fs.readFileSync(historyPath, 'utf8')) as Array<{
      profileId: string;
      url: string;
    }>;
    expect(rawDisk).toHaveLength(1);
    expect(rawDisk[0].profileId).toBe('default');
    expect(rawDisk.some((e) => e.profileId === 'temp-ram-1')).toBe(false);

    // Tampered ephemeral or unsafe entries on disk must be refused on reload
    fs.writeFileSync(
      historyPath,
      JSON.stringify([
        ...rawDisk,
        {
          id: 'tampered-1',
          url: 'https://tampered.example.com/',
          title: 'Tampered Ephemeral',
          profileId: 'temp-ram-1',
          visitedAt: Date.now(),
          visitCount: 1,
        },
        {
          id: 'tampered-2',
          url: 'javascript:alert(1)',
          title: 'Evil JS',
          profileId: 'default',
          visitedAt: Date.now(),
          visitCount: 1,
        },
      ]),
      'utf8',
    );

    const reloaded = new HistoryStore(historyPath, isPersist);
    expect(reloaded.list({ profileId: 'default' })).toHaveLength(1);
    expect(reloaded.list({ profileId: 'temp-ram-1' })).toHaveLength(0);

    // Remove & clear only target profile
    const itemId = reloaded.list({ profileId: 'default' })[0].id;
    expect(reloaded.remove(itemId)).toEqual({ removed: true, profileId: 'default' });
    expect(reloaded.list({ profileId: 'default' })).toHaveLength(0);
  });

  it('sanitizes download filenames against path traversal and illegal Windows characters', () => {
    expect(sanitizeDownloadFilename('report-2026.pdf')).toBe('report-2026.pdf');
    expect(sanitizeDownloadFilename('../../evil/payload.exe')).toBe('payload.exe');
    expect(sanitizeDownloadFilename('C:\\Windows\\System32\\cmd.exe')).toBe('cmd.exe');
    expect(sanitizeDownloadFilename('bad<>:"|?*file.txt... ')).toBe('bad_______file.txt');
    expect(sanitizeDownloadFilename('..')).toBe('download');
    expect(sanitizeDownloadFilename('')).toBe('download');
  });
});
