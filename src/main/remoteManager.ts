import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  RemoteChallengePayload,
  RemoteConfigUpdateInput,
  RemoteSavedPeer,
  RemoteStateSnapshot,
} from '../shared/types';

export const PBKDF2_ITERATIONS = 120_000;
const CHALLENGE_TTL_MS = 30_000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 60_000;
const MAX_SAVED_PEERS = 24;

interface PersistedRemoteConfig {
  deviceId: string;
  deviceName: string;
  relayUrl: string;
  hostEnabled: boolean;
  independentCursor: boolean;
  passwordSalt: string | null;
  passwordKeyHex: string | null;
  savedPeers: RemoteSavedPeer[];
}

interface PendingChallenge {
  nonce: string;
  expiresAt: number;
}

export function generateNumericDeviceId(): string {
  // 9 readable numeric digits (100000000..999999999)
  const n = crypto.randomInt(100_000_000, 1_000_000_000);
  return String(n);
}

export function formatDeviceId(deviceId: string): string {
  const clean = deviceId.replace(/[^a-z0-9]/gi, '');
  if (clean.length === 9) {
    return `${clean.slice(0, 3)} ${clean.slice(3, 6)} ${clean.slice(6, 9)}`;
  }
  return clean;
}

export function derivePasswordKeyHex(
  password: string,
  salt: string,
  iterations = PBKDF2_ITERATIONS,
): string {
  return crypto
    .pbkdf2Sync(password, salt, iterations, 32, 'sha256')
    .toString('hex');
}

export function computeChallengeHmacHex(
  keyHex: string,
  nonce: string,
): string {
  const keyBuf = Buffer.from(keyHex, 'hex');
  return crypto.createHmac('sha256', keyBuf).update(nonce, 'utf8').digest('hex');
}

export function normalizeRelayHttpUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^wss?:\/\//i.test(trimmed)) {
    return trimmed
      .replace(/^wss:\/\//i, 'https://')
      .replace(/^ws:\/\//i, 'http://')
      .replace(/\/ws$/i, '');
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/ws$/i, '');
  }
  return `https://${trimmed}`.replace(/\/ws$/i, '');
}

export class RemoteManager {
  private readonly storagePath: string;
  private config: PersistedRemoteConfig;
  private readonly pendingChallenges = new Map<string, PendingChallenge>();
  private readonly authenticatedSessions = new Set<string>();
  private failedTimestamps: number[] = [];
  private localRelayUrl: string | null = null;
  private readonly listeners = new Set<(state: RemoteStateSnapshot) => void>();

  constructor(options: {
    storagePath: string;
    defaultRelayUrl?: string;
    defaultDeviceName?: string;
  }) {
    this.storagePath = options.storagePath;
    this.config = {
      deviceId: generateNumericDeviceId(),
      deviceName: (options.defaultDeviceName || os.hostname() || 'Meu PC').slice(
        0,
        48,
      ),
      relayUrl: options.defaultRelayUrl ?? '',
      hostEnabled: false,
      independentCursor: true,
      passwordSalt: null,
      passwordKeyHex: null,
      savedPeers: [],
    };
    this.load();
  }

  onChange(listener: (state: RemoteStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getPublicState();
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.storagePath)) {
        this.save();
        return;
      }
      const raw = fs.readFileSync(this.storagePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') {
        this.save();
        return;
      }
      const rec = parsed as Partial<PersistedRemoteConfig>;
      if (typeof rec.deviceId === 'string' && /^[a-z0-9]{6,20}$/i.test(rec.deviceId)) {
        this.config.deviceId = rec.deviceId.toLowerCase();
      }
      if (typeof rec.deviceName === 'string' && rec.deviceName.trim()) {
        this.config.deviceName = rec.deviceName.trim().slice(0, 48);
      }
      if (typeof rec.relayUrl === 'string') {
        const cleanRelay = normalizeRelayHttpUrl(rec.relayUrl);
        if (cleanRelay) {
          this.config.relayUrl = cleanRelay;
        }
      }
      if (typeof rec.hostEnabled === 'boolean') {
        this.config.hostEnabled = rec.hostEnabled;
      }
      if (typeof rec.independentCursor === 'boolean') {
        this.config.independentCursor = rec.independentCursor;
      }
      if (
        typeof rec.passwordSalt === 'string' &&
        rec.passwordSalt.length >= 16 &&
        typeof rec.passwordKeyHex === 'string' &&
        /^[a-f0-9]{64}$/i.test(rec.passwordKeyHex)
      ) {
        this.config.passwordSalt = rec.passwordSalt;
        this.config.passwordKeyHex = rec.passwordKeyHex;
      }
      if (Array.isArray(rec.savedPeers)) {
        this.config.savedPeers = rec.savedPeers
          .filter(
            (p): p is RemoteSavedPeer =>
              Boolean(p) &&
              typeof p === 'object' &&
              typeof p.id === 'string' &&
              typeof p.deviceId === 'string' &&
              typeof p.label === 'string',
          )
          .slice(0, MAX_SAVED_PEERS)
          .map((p) => ({
            id: p.id,
            deviceId: p.deviceId.replace(/[^a-z0-9]/gi, '').toLowerCase(),
            label: p.label.slice(0, 48),
            ...(typeof p.relayUrl === 'string' && p.relayUrl
              ? { relayUrl: normalizeRelayHttpUrl(p.relayUrl) }
              : {}),
            createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
          }));
      }
    } catch {
      this.save();
    }
  }

  private save(): void {
    try {
      const dir = path.dirname(this.storagePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(
        this.storagePath,
        JSON.stringify(this.config, null, 2),
        'utf8',
      );
    } catch (err) {
      console.error('[NavEasy Remote] Failed to persist remote config:', err);
    }
  }

  setLocalRelayUrl(url: string | null): void {
    this.localRelayUrl = url;
    this.emit();
  }

  getPublicState(): RemoteStateSnapshot {
    return {
      deviceId: this.config.deviceId,
      formattedDeviceId: formatDeviceId(this.config.deviceId),
      deviceName: this.config.deviceName,
      relayUrl: this.config.relayUrl,
      localRelayUrl: this.localRelayUrl,
      hostEnabled: this.config.hostEnabled,
      independentCursor: this.config.independentCursor,
      hasPassword: Boolean(
        this.config.passwordSalt && this.config.passwordKeyHex,
      ),
      activeSessionsCount: this.authenticatedSessions.size,
      savedPeers: this.config.savedPeers.map((p) => ({ ...p })),
    };
  }

  updateConfig(patch: RemoteConfigUpdateInput): RemoteStateSnapshot {
    if (typeof patch.deviceName === 'string' && patch.deviceName.trim()) {
      this.config.deviceName = patch.deviceName.trim().slice(0, 48);
    }
    if (typeof patch.relayUrl === 'string') {
      this.config.relayUrl = normalizeRelayHttpUrl(patch.relayUrl);
    }
    if (typeof patch.password === 'string' && patch.password.length > 0) {
      if (patch.password.length < 6) {
        throw new Error('A senha pessoal deve ter pelo menos 6 caracteres');
      }
      const salt = crypto.randomBytes(16).toString('hex');
      const keyHex = derivePasswordKeyHex(patch.password, salt);
      this.config.passwordSalt = salt;
      this.config.passwordKeyHex = keyHex;
      this.failedTimestamps = [];
    }
    if (typeof patch.hostEnabled === 'boolean') {
      if (
        patch.hostEnabled &&
        (!this.config.passwordSalt || !this.config.passwordKeyHex)
      ) {
        throw new Error(
          'Defina uma senha pessoal antes de ativar o Acesso Remoto',
        );
      }
      this.config.hostEnabled = patch.hostEnabled;
      if (!patch.hostEnabled) {
        this.authenticatedSessions.clear();
        this.pendingChallenges.clear();
      }
    }
    if (typeof patch.independentCursor === 'boolean') {
      this.config.independentCursor = patch.independentCursor;
    }
    if (patch.regenerateDeviceId) {
      this.config.deviceId = generateNumericDeviceId();
      this.authenticatedSessions.clear();
      this.pendingChallenges.clear();
    }

    this.save();
    this.emit();
    return this.getPublicState();
  }

  savePeer(input: {
    deviceId: string;
    label: string;
    relayUrl?: string;
  }): RemoteStateSnapshot {
    const cleanId = input.deviceId.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const existingIdx = this.config.savedPeers.findIndex(
      (p) => p.deviceId === cleanId,
    );
    const peer: RemoteSavedPeer = {
      id:
        existingIdx >= 0
          ? this.config.savedPeers[existingIdx].id
          : `peer-${crypto.randomBytes(4).toString('hex')}`,
      deviceId: cleanId,
      label: input.label.trim().slice(0, 48) || formatDeviceId(cleanId),
      ...(input.relayUrl ? { relayUrl: normalizeRelayHttpUrl(input.relayUrl) } : {}),
      createdAt: Date.now(),
    };

    if (existingIdx >= 0) {
      this.config.savedPeers[existingIdx] = peer;
    } else {
      this.config.savedPeers.unshift(peer);
      if (this.config.savedPeers.length > MAX_SAVED_PEERS) {
        this.config.savedPeers.length = MAX_SAVED_PEERS;
      }
    }
    this.save();
    this.emit();
    return this.getPublicState();
  }

  removePeer(peerId: string): RemoteStateSnapshot {
    this.config.savedPeers = this.config.savedPeers.filter(
      (p) => p.id !== peerId,
    );
    this.save();
    this.emit();
    return this.getPublicState();
  }

  private pruneRateLimit(now: number): void {
    this.failedTimestamps = this.failedTimestamps.filter(
      (ts) => now - ts < LOCKOUT_WINDOW_MS,
    );
  }

  createChallenge(sessionId: string): RemoteChallengePayload {
    const now = Date.now();
    this.pruneRateLimit(now);

    if (!this.config.hostEnabled) {
      throw new Error('Acesso remoto está desativado neste PC.');
    }
    if (!this.config.passwordSalt || !this.config.passwordKeyHex) {
      throw new Error('Senha pessoal não configurada neste PC.');
    }
    if (this.failedTimestamps.length >= MAX_FAILED_ATTEMPTS) {
      throw new Error(
        'Muitas tentativas incorretas. Aguarde 1 minuto antes de tentar novamente.',
      );
    }

    // Prune expired pending challenges
    for (const [sid, ch] of this.pendingChallenges.entries()) {
      if (ch.expiresAt <= now) this.pendingChallenges.delete(sid);
    }

    const nonce = crypto.randomBytes(24).toString('hex');
    this.pendingChallenges.set(sessionId, {
      nonce,
      expiresAt: now + CHALLENGE_TTL_MS,
    });

    return {
      sessionId,
      salt: this.config.passwordSalt,
      iterations: PBKDF2_ITERATIONS,
      nonce,
      hostName: this.config.deviceName,
    };
  }

  verifyChallenge(
    sessionId: string,
    proofHex: string,
  ): { ok: boolean; error?: string } {
    const now = Date.now();
    this.pruneRateLimit(now);

    if (!this.config.hostEnabled || !this.config.passwordKeyHex) {
      return { ok: false, error: 'Acesso remoto indisponível neste PC.' };
    }
    if (this.failedTimestamps.length >= MAX_FAILED_ATTEMPTS) {
      return {
        ok: false,
        error: 'Muitas tentativas incorretas. Aguarde 1 minuto.',
      };
    }

    const pending = this.pendingChallenges.get(sessionId);
    // Single-use nonce: always consume immediately to prevent replay attacks!
    this.pendingChallenges.delete(sessionId);

    if (!pending || pending.expiresAt <= now) {
      return { ok: false, error: 'Desafio de autenticação expirado.' };
    }

    if (typeof proofHex !== 'string' || !/^[a-f0-9]{64}$/i.test(proofHex)) {
      this.failedTimestamps.push(now);
      return { ok: false, error: 'Senha incorreta.' };
    }

    const expectedHex = computeChallengeHmacHex(
      this.config.passwordKeyHex,
      pending.nonce,
    );
    const a = Buffer.from(expectedHex, 'hex');
    const b = Buffer.from(proofHex.toLowerCase(), 'hex');

    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      this.failedTimestamps.push(now);
      return { ok: false, error: 'Senha incorreta.' };
    }

    this.failedTimestamps = [];
    this.authenticatedSessions.add(sessionId);
    this.emit();
    return { ok: true };
  }

  isIndependentCursorEnabled(): boolean {
    return this.config.independentCursor;
  }

  isSessionAuthorized(sessionId: string): boolean {
    return (
      this.config.hostEnabled && this.authenticatedSessions.has(sessionId)
    );
  }

  hasAnyAuthorizedSession(): boolean {
    return this.config.hostEnabled && this.authenticatedSessions.size > 0;
  }

  endSession(sessionId: string): void {
    const removed = this.authenticatedSessions.delete(sessionId);
    this.pendingChallenges.delete(sessionId);
    if (removed) {
      this.emit();
    }
  }

  endAllSessions(): void {
    const had = this.authenticatedSessions.size > 0;
    this.authenticatedSessions.clear();
    this.pendingChallenges.clear();
    if (had) {
      this.emit();
    }
  }
}
