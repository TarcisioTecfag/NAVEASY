import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  RemoteComboId,
  RemoteConfigUpdateInput,
  RemoteDisplayInfo,
  RemoteInputEvent,
  RemoteStateSnapshot,
} from '@shared/types';

export type RelayConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'online'
  | 'error';

export interface RemoteViewerSession {
  deviceId: string;
  hostName: string;
  relayUrl: string;
  status: 'connecting' | 'authenticating' | 'connected';
  stream: MediaStream | null;
  displays: RemoteDisplayInfo[];
  activeSourceId: string;
  independentCursor: boolean;
  parallelUrl: string;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  {
    urls: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
    ],
  },
];

function httpToWsBase(httpUrl: string): string {
  const clean = httpUrl.trim().replace(/\/+$/, '');
  if (/^wss?:\/\//i.test(clean)) return clean.replace(/\/ws$/i, '');
  if (/^https:\/\//i.test(clean)) {
    return clean.replace(/^https:\/\//i, 'wss://').replace(/\/ws$/i, '');
  }
  if (/^http:\/\//i.test(clean)) {
    return clean.replace(/^http:\/\//i, 'ws://').replace(/\/ws$/i, '');
  }
  return `wss://${clean.replace(/\/ws$/i, '')}`;
}

async function fetchIceServers(relayHttpUrl: string): Promise<RTCIceServer[]> {
  try {
    const clean = relayHttpUrl.trim().replace(/\/+$/, '');
    const httpBase = clean
      .replace(/^wss:\/\//i, 'https://')
      .replace(/^ws:\/\//i, 'http://')
      .replace(/\/ws$/i, '');
    const res = await fetch(`${httpBase}/ice-config`);
    if (!res.ok) return DEFAULT_ICE_SERVERS;
    const data = (await res.json()) as { iceServers?: RTCIceServer[] };
    if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
      return data.iceServers;
    }
  } catch {
    // fallback to STUN
  }
  return DEFAULT_ICE_SERVERS;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function computeWebCryptoProof(
  password: string,
  salt: string,
  iterations: number,
  nonce: string,
): Promise<string> {
  const enc = new TextEncoder();
  const baseKey = await window.crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await window.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    256,
  );
  const hmacKey = await window.crypto.subtle.importKey(
    'raw',
    derived,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await window.crypto.subtle.sign(
    'HMAC',
    hmacKey,
    enc.encode(nonce),
  );
  return bytesToHex(new Uint8Array(sig));
}

async function captureDesktopDisplayStream(
  sourceId: string,
): Promise<MediaStream> {
  const constraints = {
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: sourceId,
        maxWidth: 1920,
        maxHeight: 1080,
        maxFrameRate: 30,
      },
    },
  } as unknown as MediaStreamConstraints;

  return navigator.mediaDevices.getUserMedia(constraints);
}

interface ActiveHostPeer {
  sessionId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  stream: MediaStream | null;
  activeSourceId: string;
  parallelCanvas: HTMLCanvasElement | null;
  parallelCtx: CanvasRenderingContext2D | null;
  parallelDecoding: boolean;
  lastParallelUrl: string;
}

export function useRemoteAccess(options: {
  initialState?: RemoteStateSnapshot;
  isElectronBridge: boolean;
  onNotice?: (
    kind: 'info' | 'warn' | 'error' | 'success',
    title: string,
    detail?: string,
  ) => void;
}) {
  const { initialState, isElectronBridge, onNotice } = options;

  const [remoteState, setRemoteState] = useState<RemoteStateSnapshot>(
    initialState ?? {
      deviceId: '000000000',
      formattedDeviceId: '000 000 000',
      deviceName: 'NavEasy PC',
      relayUrl: '',
      localRelayUrl: null,
      hostEnabled: false,
      independentCursor: true,
      hasPassword: false,
      activeSessionsCount: 0,
      savedPeers: [],
    },
  );

  const [relayStatus, setRelayStatus] = useState<RelayConnectionStatus>('idle');
  const [relayError, setRelayError] = useState<string | null>(null);
  const [viewerSession, setViewerSession] =
    useState<RemoteViewerSession | null>(null);
  const [viewerError, setViewerError] = useState<string | null>(null);

  // Host refs
  const hostWsRef = useRef<WebSocket | null>(null);
  const hostPeersRef = useRef<Map<string, ActiveHostPeer>>(new Map());
  const reconnectTimerRef = useRef<number | null>(null);
  const independentCursorRef = useRef<boolean>(remoteState.independentCursor);

  useEffect(() => {
    independentCursorRef.current = remoteState.independentCursor;
    // Notify any active connected controller when host toggles independent cursor mode
    for (const peer of hostPeersRef.current.values()) {
      if (peer.dc && peer.dc.readyState === 'open') {
        try {
          peer.dc.send(
            JSON.stringify({
              type: 'cursor-mode',
              independent: remoteState.independentCursor,
            }),
          );
        } catch {}
      }
    }
  }, [remoteState.independentCursor]);

  // Paint incoming Main-process parallel browser JPEG frames onto each watching peer's WebRTC canvas
  useEffect(() => {
    if (!isElectronBridge || !window.naveasy?.onRemoteParallelFrame) return;
    const unsub = window.naveasy.onRemoteParallelFrame((frame) => {
      if (!frame || !frame.jpeg || frame.jpeg.byteLength === 0) return;
      for (const peer of hostPeersRef.current.values()) {
        if (
          peer.activeSourceId !== frame.sourceId ||
          !peer.parallelCanvas ||
          !peer.parallelCtx ||
          peer.parallelDecoding
        ) {
          continue;
        }
        if (
          frame.url &&
          frame.url !== peer.lastParallelUrl &&
          peer.dc &&
          peer.dc.readyState === 'open'
        ) {
          peer.lastParallelUrl = frame.url;
          try {
            peer.dc.send(
              JSON.stringify({
                type: 'parallel-meta',
                sourceId: frame.sourceId,
                url: frame.url,
                title: frame.title || '',
              }),
            );
          } catch {}
        }

        peer.parallelDecoding = true;
        const copy = new Uint8Array(frame.jpeg.byteLength);
        copy.set(frame.jpeg);
        const blob = new Blob([copy.buffer], { type: 'image/jpeg' });
        void createImageBitmap(blob)
          .then((bmp) => {
            if (peer.parallelCanvas && peer.parallelCtx) {
              if (
                peer.parallelCanvas.width !== frame.width ||
                peer.parallelCanvas.height !== frame.height
              ) {
                peer.parallelCanvas.width = frame.width;
                peer.parallelCanvas.height = frame.height;
              }
              peer.parallelCtx.drawImage(
                bmp,
                0,
                0,
                peer.parallelCanvas.width,
                peer.parallelCanvas.height,
              );
            }
            bmp.close();
          })
          .catch(() => {})
          .finally(() => {
            peer.parallelDecoding = false;
          });
      }
    });
    return () => {
      unsub?.();
    };
  }, [isElectronBridge]);

  // Viewer refs
  const viewerWsRef = useRef<WebSocket | null>(null);
  const viewerPcRef = useRef<RTCPeerConnection | null>(null);
  const viewerDcRef = useRef<RTCDataChannel | null>(null);
  const viewerSessionIdRef = useRef<string | null>(null);

  // Sync initial & live state from Main process
  useEffect(() => {
    if (initialState) {
      setRemoteState(initialState);
    }
  }, [initialState]);

  useEffect(() => {
    if (!isElectronBridge || !window.naveasy) return;
    let active = true;
    void window.naveasy
      .remoteGetState()
      .then((snap) => {
        if (active && snap) setRemoteState(snap);
      })
      .catch(() => {});

    const unsub = window.naveasy.onRemoteStateChanged?.((next) => {
      if (active) setRemoteState(next);
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, [isElectronBridge]);

  const teardownHostPeer = useCallback((sessionId: string) => {
    const peer = hostPeersRef.current.get(sessionId);
    if (peer) {
      hostPeersRef.current.delete(sessionId);
      peer.parallelCanvas = null;
      peer.parallelCtx = null;
      try {
        peer.dc?.close();
      } catch {}
      try {
        peer.pc.close();
      } catch {}
      peer.stream?.getTracks().forEach((t) => t.stop());
    }
    void window.naveasy?.remoteStopParallelStream?.(sessionId).catch(() => {});
    void window.naveasy?.remoteEndSession(sessionId).catch(() => {});
  }, []);

  const teardownAllHostPeers = useCallback(() => {
    const ids = Array.from(hostPeersRef.current.keys());
    for (const id of ids) {
      teardownHostPeer(id);
    }
    void window.naveasy?.remoteEndSession().catch(() => {});
  }, [teardownHostPeer]);

  // Background Host WebRTC Agent (runs silently when hostEnabled && hasPassword && relayUrl)
  useEffect(() => {
    const effectiveRelayUrl =
      remoteState.relayUrl || remoteState.localRelayUrl || '';
    const shouldConnect =
      isElectronBridge &&
      remoteState.hostEnabled &&
      remoteState.hasPassword &&
      effectiveRelayUrl.length > 0;

    if (!shouldConnect) {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (hostWsRef.current) {
        try {
          hostWsRef.current.close();
        } catch {}
        hostWsRef.current = null;
      }
      teardownAllHostPeers();
      setRelayStatus('idle');
      setRelayError(null);
      return;
    }

    let cancelled = false;
    let retryDelayMs = 2500;

    const connectHost = () => {
      if (cancelled) return;
      setRelayStatus('connecting');
      setRelayError(null);

      let ws: WebSocket;
      try {
        ws = new WebSocket(`${httpToWsBase(effectiveRelayUrl)}/ws`);
      } catch (err) {
        setRelayStatus('error');
        setRelayError(err instanceof Error ? err.message : String(err));
        return;
      }
      hostWsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) return;
        retryDelayMs = 2500;
        ws.send(
          JSON.stringify({
            type: 'host-register',
            deviceId: remoteState.deviceId,
            hostName: remoteState.deviceName,
          }),
        );
      };

      ws.onmessage = async (ev) => {
        if (cancelled) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        const api = window.naveasy;
        if (!api) return;

        if (msg.type === 'host-registered') {
          setRelayStatus('online');
          setRelayError(null);
          return;
        }

        if (msg.type === 'auth-request' && typeof msg.sessionId === 'string') {
          const sid = msg.sessionId;
          try {
            const challenge = await api.remoteCreateChallenge(sid);
            ws.send(
              JSON.stringify({
                type: 'auth-challenge',
                ...challenge,
              }),
            );
          } catch (err) {
            ws.send(
              JSON.stringify({
                type: 'auth-result',
                sessionId: sid,
                ok: false,
                error: err instanceof Error ? err.message : 'Recusado',
              }),
            );
          }
          return;
        }

        if (
          msg.type === 'auth-response' &&
          typeof msg.sessionId === 'string' &&
          typeof msg.proof === 'string'
        ) {
          const sid = msg.sessionId;
          const verified = await api.remoteVerifyChallenge(sid, msg.proof);
          ws.send(
            JSON.stringify({
              type: 'auth-result',
              sessionId: sid,
              ok: verified.ok,
              ...(verified.error ? { error: verified.error } : {}),
            }),
          );
          if (!verified.ok) return;

          // Authenticated unattended! Immediately capture desktop & start WebRTC offer
          try {
            const displays = await api.remoteListDisplays();
            const primary = displays.find((d) => d.primary) ?? displays[0];
            if (!primary) {
              throw new Error('Nenhum monitor disponível para captura');
            }
            const stream = await captureDesktopDisplayStream(primary.sourceId);
            const iceServers = await fetchIceServers(effectiveRelayUrl);
            const pc = new RTCPeerConnection({ iceServers });

            const peerRecord: ActiveHostPeer = {
              sessionId: sid,
              pc,
              dc: null,
              stream,
              activeSourceId: primary.sourceId,
              parallelCanvas: null,
              parallelCtx: null,
              parallelDecoding: false,
              lastParallelUrl: '',
            };
            hostPeersRef.current.set(sid, peerRecord);

            stream.getTracks().forEach((track) => pc.addTrack(track, stream));

            const dc = pc.createDataChannel('control', { ordered: true });
            peerRecord.dc = dc;

            dc.onopen = () => {
              dc.send(
                JSON.stringify({
                  type: 'displays',
                  displays,
                  activeSourceId: peerRecord.activeSourceId,
                  independentCursor: independentCursorRef.current,
                }),
              );
            };

            dc.onmessage = async (dcEv) => {
              let cmd: Record<string, unknown>;
              try {
                cmd = JSON.parse(String(dcEv.data)) as Record<string, unknown>;
              } catch {
                return;
              }

              if (cmd.t === 'refresh-displays') {
                try {
                  const latestDisplays = await api.remoteListDisplays();
                  dc.send(
                    JSON.stringify({
                      type: 'displays',
                      displays: latestDisplays,
                      activeSourceId: peerRecord.activeSourceId,
                      independentCursor: independentCursorRef.current,
                    }),
                  );
                } catch {}
                return;
              }

              if (cmd.t === 'cursor-mode' && typeof cmd.independent === 'boolean') {
                try {
                  const next = await api.remoteUpdateConfig({
                    independentCursor: cmd.independent,
                  });
                  setRemoteState(next);
                } catch {}
                return;
              }

              if (cmd.t === 'nav' && peerRecord.activeSourceId.startsWith('parallel:')) {
                try {
                  const action =
                    cmd.action === 'back' ||
                    cmd.action === 'forward' ||
                    cmd.action === 'reload'
                      ? ({ type: cmd.action } as const)
                      : typeof cmd.url === 'string'
                        ? ({ type: 'url', url: cmd.url } as const)
                        : null;
                  if (action) {
                    const navRes = await api.remoteParallelNavigate(
                      sid,
                      peerRecord.activeSourceId,
                      action,
                    );
                    if (navRes?.url && dc.readyState === 'open') {
                      peerRecord.lastParallelUrl = navRes.url;
                      dc.send(
                        JSON.stringify({
                          type: 'parallel-meta',
                          sourceId: peerRecord.activeSourceId,
                          url: navRes.url,
                        }),
                      );
                    }
                  }
                } catch {}
                return;
              }

              if (cmd.t === 'display' && typeof cmd.sourceId === 'string') {
                const targetSourceId = cmd.sourceId;
                try {
                  const sender = pc
                    .getSenders()
                    .find((s) => s.track && s.track.kind === 'video');
                  if (!sender) return;

                  if (targetSourceId.startsWith('parallel:')) {
                    const started = await api.remoteStartParallelStream(
                      sid,
                      targetSourceId,
                    );
                    if (!started?.ok) return;
                    const canvas = document.createElement('canvas');
                    canvas.width = started.width || 1280;
                    canvas.height = started.height || 720;
                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                      ctx.fillStyle = '#111317';
                      ctx.fillRect(0, 0, canvas.width, canvas.height);
                    }
                    const nextStream = canvas.captureStream(25);
                    const nextTrack = nextStream.getVideoTracks()[0];
                    if (nextTrack) {
                      peerRecord.parallelCanvas = canvas;
                      peerRecord.parallelCtx = ctx;
                      peerRecord.parallelDecoding = false;
                      peerRecord.activeSourceId = targetSourceId;
                      peerRecord.lastParallelUrl = started.url || '';
                      await sender.replaceTrack(nextTrack);
                      peerRecord.stream?.getTracks().forEach((t) => t.stop());
                      peerRecord.stream = nextStream;
                      const latestDisplays = await api.remoteListDisplays();
                      if (dc.readyState === 'open') {
                        dc.send(
                          JSON.stringify({
                            type: 'displays',
                            displays: latestDisplays,
                            activeSourceId: targetSourceId,
                            independentCursor: independentCursorRef.current,
                          }),
                        );
                        if (started.url) {
                          dc.send(
                            JSON.stringify({
                              type: 'parallel-meta',
                              sourceId: targetSourceId,
                              url: started.url,
                              title: started.title || '',
                            }),
                          );
                        }
                      }
                    }
                    return;
                  }

                  // Switching to physical monitor
                  await api.remoteStopParallelStream(sid).catch(() => {});
                  peerRecord.parallelCanvas = null;
                  peerRecord.parallelCtx = null;
                  peerRecord.parallelDecoding = false;
                  const nextStream = await captureDesktopDisplayStream(
                    targetSourceId,
                  );
                  const nextTrack = nextStream.getVideoTracks()[0];
                  if (nextTrack) {
                    await sender.replaceTrack(nextTrack);
                    peerRecord.stream?.getTracks().forEach((t) => t.stop());
                    peerRecord.stream = nextStream;
                    peerRecord.activeSourceId = targetSourceId;
                    if (dc.readyState === 'open') {
                      const latestDisplays = await api.remoteListDisplays();
                      dc.send(
                        JSON.stringify({
                          type: 'displays',
                          displays: latestDisplays,
                          activeSourceId: targetSourceId,
                          independentCursor: independentCursorRef.current,
                        }),
                      );
                    }
                  }
                } catch {
                  // Keep current display track on capture error
                }
                return;
              }

              if (cmd.t === 'clip-set' && typeof cmd.s === 'string') {
                void api.remoteWriteClipboard(sid, cmd.s).catch(() => {});
                return;
              }

              void api
                .remoteInjectInput(
                  sid,
                  peerRecord.activeSourceId,
                  cmd as unknown as RemoteInputEvent,
                )
                .catch(() => {});
            };

            pc.onicecandidate = (e) => {
              if (e.candidate && ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    type: 'rtc-ice',
                    sessionId: sid,
                    candidate: e.candidate,
                  }),
                );
              }
            };

            pc.onconnectionstatechange = () => {
              if (
                pc.connectionState === 'failed' ||
                pc.connectionState === 'closed' ||
                pc.connectionState === 'disconnected'
              ) {
                teardownHostPeer(sid);
              }
            };

            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            ws.send(
              JSON.stringify({
                type: 'rtc-offer',
                sessionId: sid,
                sdp: pc.localDescription,
              }),
            );
          } catch (err) {
            teardownHostPeer(sid);
            ws.send(
              JSON.stringify({
                type: 'session-end',
                sessionId: sid,
                reason:
                  err instanceof Error
                    ? err.message
                    : 'Falha ao iniciar captura de tela',
              }),
            );
          }
          return;
        }

        if (msg.type === 'rtc-answer' && typeof msg.sessionId === 'string') {
          const peer = hostPeersRef.current.get(msg.sessionId);
          if (peer && msg.sdp) {
            try {
              await peer.pc.setRemoteDescription(
                new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit),
              );
            } catch {}
          }
          return;
        }

        if (msg.type === 'rtc-ice' && typeof msg.sessionId === 'string') {
          const peer = hostPeersRef.current.get(msg.sessionId);
          if (peer && msg.candidate) {
            try {
              await peer.pc.addIceCandidate(
                new RTCIceCandidate(msg.candidate as RTCIceCandidateInit),
              );
            } catch {}
          }
          return;
        }

        if (msg.type === 'session-end' && typeof msg.sessionId === 'string') {
          teardownHostPeer(msg.sessionId);
        }
      };

      ws.onerror = () => {
        if (cancelled) return;
        setRelayStatus('error');
        setRelayError('Não foi possível conectar ao servidor relay.');
      };

      ws.onclose = () => {
        if (cancelled) return;
        if (hostWsRef.current === ws) hostWsRef.current = null;
        setRelayStatus('connecting');
        reconnectTimerRef.current = window.setTimeout(() => {
          retryDelayMs = Math.min(15000, Math.round(retryDelayMs * 1.5));
          connectHost();
        }, retryDelayMs);
      };
    };

    connectHost();

    return () => {
      cancelled = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (hostWsRef.current) {
        try {
          hostWsRef.current.close();
        } catch {}
        hostWsRef.current = null;
      }
      teardownAllHostPeers();
    };
  }, [
    isElectronBridge,
    remoteState.deviceId,
    remoteState.deviceName,
    remoteState.hasPassword,
    remoteState.hostEnabled,
    remoteState.localRelayUrl,
    remoteState.relayUrl,
    teardownAllHostPeers,
    teardownHostPeer,
  ]);

  // Controller Viewer teardown
  const disconnectViewer = useCallback((notifyMessage?: string) => {
    const ws = viewerWsRef.current;
    const sid = viewerSessionIdRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && sid) {
      try {
        ws.send(JSON.stringify({ type: 'session-end', sessionId: sid }));
      } catch {}
    }
    try {
      viewerDcRef.current?.close();
    } catch {}
    try {
      viewerPcRef.current?.close();
    } catch {}
    try {
      ws?.close();
    } catch {}
    viewerDcRef.current = null;
    viewerPcRef.current = null;
    viewerWsRef.current = null;
    viewerSessionIdRef.current = null;
    setViewerSession(null);
    if (notifyMessage) {
      setViewerError(notifyMessage);
    }
  }, []);

  useEffect(() => {
    return () => {
      disconnectViewer();
    };
  }, [disconnectViewer]);

  const sendViewerControl = useCallback((payload: Record<string, unknown>) => {
    const dc = viewerDcRef.current;
    if (dc && dc.readyState === 'open') {
      try {
        dc.send(JSON.stringify(payload));
      } catch {}
    }
  }, []);

  const connectToPeer = useCallback(
    async (params: {
      deviceId: string;
      password: string;
      relayUrl: string;
    }): Promise<boolean> => {
      disconnectViewer();
      setViewerError(null);

      const cleanId = params.deviceId.replace(/[^a-z0-9]/gi, '').toLowerCase();
      const targetRelay = params.relayUrl.trim();
      if (cleanId.length < 6) {
        setViewerError('Informe um ID de computador válido.');
        return false;
      }
      if (!params.password) {
        setViewerError('Informe a senha pessoal do computador remoto.');
        return false;
      }
      if (!targetRelay) {
        setViewerError('Informe a URL do servidor relay.');
        return false;
      }

      setViewerSession({
        deviceId: cleanId,
        hostName: cleanId,
        relayUrl: targetRelay,
        status: 'connecting',
        stream: null,
        displays: [],
        activeSourceId: '',
        independentCursor: true,
        parallelUrl: '',
      });

      const iceServers = await fetchIceServers(targetRelay);
      const ws = new WebSocket(`${httpToWsBase(targetRelay)}/ws`);
      viewerWsRef.current = ws;

      return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (ok: boolean, errMsg?: string) => {
          if (settled) return;
          settled = true;
          if (!ok) {
            disconnectViewer(errMsg || 'Falha na conexão remota.');
          }
          resolve(ok);
        };

        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              type: 'controller-connect',
              deviceId: cleanId,
              controllerLabel: remoteState.deviceName || 'NavEasy',
            }),
          );
        };

        ws.onmessage = async (ev) => {
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          } catch {
            return;
          }

          if (msg.type === 'error') {
            finish(false, String(msg.message || 'Computador indisponível.'));
            return;
          }

          if (msg.type === 'auth-challenge' && typeof msg.sessionId === 'string') {
            viewerSessionIdRef.current = msg.sessionId;
            setViewerSession((prev) =>
              prev
                ? {
                    ...prev,
                    hostName: String(msg.hostName || prev.deviceId),
                    status: 'authenticating',
                  }
                : prev,
            );
            try {
              const proof = await computeWebCryptoProof(
                params.password,
                String(msg.salt || ''),
                Number(msg.iterations || 120000),
                String(msg.nonce || ''),
              );
              ws.send(
                JSON.stringify({
                  type: 'auth-response',
                  sessionId: msg.sessionId,
                  proof,
                }),
              );
            } catch {
              finish(false, 'Erro ao assinar desafio de autenticação.');
            }
            return;
          }

          if (msg.type === 'auth-result') {
            if (!msg.ok) {
              finish(false, String(msg.error || 'Senha incorreta.'));
            }
            return;
          }

          if (msg.type === 'rtc-offer' && msg.sdp) {
            const pc = new RTCPeerConnection({ iceServers });
            viewerPcRef.current = pc;

            pc.onicecandidate = (e) => {
              if (
                e.candidate &&
                ws.readyState === WebSocket.OPEN &&
                viewerSessionIdRef.current
              ) {
                ws.send(
                  JSON.stringify({
                    type: 'rtc-ice',
                    sessionId: viewerSessionIdRef.current,
                    candidate: e.candidate,
                  }),
                );
              }
            };

            pc.ontrack = (e) => {
              const mediaStream = e.streams?.[0];
              if (mediaStream) {
                setViewerSession((prev) =>
                  prev
                    ? { ...prev, status: 'connected', stream: mediaStream }
                    : prev,
                );
                finish(true);
              }
            };

            pc.ondatachannel = (e) => {
              const dc = e.channel;
              viewerDcRef.current = dc;
              dc.onmessage = (dcEv) => {
                try {
                  const data = JSON.parse(String(dcEv.data)) as {
                    type?: string;
                    displays?: RemoteDisplayInfo[];
                    activeSourceId?: string;
                    independentCursor?: boolean;
                    independent?: boolean;
                    url?: string;
                  };
                  if (data.type === 'displays' && Array.isArray(data.displays)) {
                    const activeObj = data.displays.find(
                      (d) => d.sourceId === data.activeSourceId,
                    );
                    setViewerSession((prev) =>
                      prev
                        ? {
                            ...prev,
                            displays: data.displays ?? [],
                            activeSourceId: data.activeSourceId ?? '',
                            ...(typeof data.independentCursor === 'boolean'
                              ? { independentCursor: data.independentCursor }
                              : {}),
                            parallelUrl: activeObj?.url || prev.parallelUrl,
                          }
                        : prev,
                    );
                  } else if (
                    data.type === 'cursor-mode' &&
                    typeof data.independent === 'boolean'
                  ) {
                    setViewerSession((prev) =>
                      prev
                        ? { ...prev, independentCursor: Boolean(data.independent) }
                        : prev,
                    );
                  } else if (
                    data.type === 'parallel-meta' &&
                    typeof data.url === 'string'
                  ) {
                    setViewerSession((prev) =>
                      prev ? { ...prev, parallelUrl: data.url ?? '' } : prev,
                    );
                  }
                } catch {}
              };
            };

            pc.onconnectionstatechange = () => {
              if (
                pc.connectionState === 'failed' ||
                pc.connectionState === 'disconnected'
              ) {
                disconnectViewer('Conexão remota encerrada.');
              }
            };

            await pc.setRemoteDescription(
              new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit),
            );
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            ws.send(
              JSON.stringify({
                type: 'rtc-answer',
                sessionId: viewerSessionIdRef.current,
                sdp: pc.localDescription,
              }),
            );
            return;
          }

          if (msg.type === 'rtc-ice' && msg.candidate && viewerPcRef.current) {
            try {
              await viewerPcRef.current.addIceCandidate(
                new RTCIceCandidate(msg.candidate as RTCIceCandidateInit),
              );
            } catch {}
            return;
          }

          if (msg.type === 'session-end') {
            disconnectViewer(String(msg.reason || 'Sessão encerrada.'));
          }
        };

        ws.onerror = () => finish(false, 'Não foi possível alcançar o servidor relay.');
        ws.onclose = () => {
          if (!settled) finish(false, 'Conexão fechada antes de completar.');
        };
      });
    },
    [disconnectViewer, remoteState.deviceName],
  );

  // Config helpers
  const updateRemoteConfig = useCallback(
    async (patch: RemoteConfigUpdateInput): Promise<RemoteStateSnapshot | null> => {
      const api = window.naveasy;
      if (!api?.remoteUpdateConfig) return null;
      try {
        const next = await api.remoteUpdateConfig(patch);
        setRemoteState(next);
        return next;
      } catch (err) {
        onNotice?.(
          'error',
          'Erro ao configurar Acesso Remoto',
          err instanceof Error ? err.message : String(err),
        );
        return null;
      }
    },
    [onNotice],
  );

  const saveRemotePeer = useCallback(
    async (input: { deviceId: string; label: string; relayUrl?: string }) => {
      const api = window.naveasy;
      if (!api?.remoteSavePeer) return;
      const next = await api.remoteSavePeer(input);
      setRemoteState(next);
    },
    [],
  );

  const removeRemotePeer = useCallback(async (peerId: string) => {
    const api = window.naveasy;
    if (!api?.remoteRemovePeer) return;
    const next = await api.remoteRemovePeer(peerId);
    setRemoteState(next);
  }, []);

  const toggleLocalRelay = useCallback(async () => {
    const api = window.naveasy;
    if (!api) return;
    if (remoteState.localRelayUrl) {
      await api.remoteStopLocalRelay();
    } else {
      const res = await api.remoteStartLocalRelay();
      if (res?.url) {
        onNotice?.(
          'success',
          'Servidor LAN local ativo',
          `Acessível na sua rede em ${res.url}`,
        );
      }
    }
  }, [onNotice, remoteState.localRelayUrl]);

  const kickAllIncomingSessions = useCallback(() => {
    teardownAllHostPeers();
    onNotice?.('info', 'Sessões remotas encerradas', 'Todas as conexões ativas foram desconectadas.');
  }, [onNotice, teardownAllHostPeers]);

  return {
    remoteState,
    relayStatus,
    relayError,
    viewerSession,
    viewerError,
    clearViewerError: () => setViewerError(null),
    updateRemoteConfig,
    saveRemotePeer,
    removeRemotePeer,
    toggleLocalRelay,
    kickAllIncomingSessions,
    connectToPeer,
    disconnectViewer,
    sendViewerControl,
    sendViewerCombo: (combo: RemoteComboId) =>
      sendViewerControl({ t: 'combo', combo }),
  };
}
