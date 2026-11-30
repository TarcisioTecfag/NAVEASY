import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { RemoteDisplayInfo, RemoteInputEvent } from '../shared/types';

export interface VirtualKeyMapping {
  vk: number;
  extended?: boolean;
}

const CODE_TO_VK: Record<string, VirtualKeyMapping> = {
  Backspace: { vk: 0x08 },
  Tab: { vk: 0x09 },
  Enter: { vk: 0x0d },
  NumpadEnter: { vk: 0x0d, extended: true },
  ShiftLeft: { vk: 0xa0 },
  ShiftRight: { vk: 0xa1, extended: true },
  ControlLeft: { vk: 0xa2 },
  ControlRight: { vk: 0xa3, extended: true },
  AltLeft: { vk: 0xa4 },
  AltRight: { vk: 0xa5, extended: true },
  Pause: { vk: 0x13 },
  CapsLock: { vk: 0x14 },
  Escape: { vk: 0x1b },
  Space: { vk: 0x20 },
  PageUp: { vk: 0x21, extended: true },
  PageDown: { vk: 0x22, extended: true },
  End: { vk: 0x23, extended: true },
  Home: { vk: 0x24, extended: true },
  ArrowLeft: { vk: 0x25, extended: true },
  ArrowUp: { vk: 0x26, extended: true },
  ArrowRight: { vk: 0x27, extended: true },
  ArrowDown: { vk: 0x28, extended: true },
  PrintScreen: { vk: 0x2c, extended: true },
  Insert: { vk: 0x2d, extended: true },
  Delete: { vk: 0x2e, extended: true },
  MetaLeft: { vk: 0x5b, extended: true },
  MetaRight: { vk: 0x5c, extended: true },
  ContextMenu: { vk: 0x5d, extended: true },
  NumLock: { vk: 0x90, extended: true },
  ScrollLock: { vk: 0x91 },
  Semicolon: { vk: 0xba },
  Equal: { vk: 0xbb },
  Comma: { vk: 0xbc },
  Minus: { vk: 0xbd },
  Period: { vk: 0xbe },
  Slash: { vk: 0xbf },
  Backquote: { vk: 0xc0 },
  BracketLeft: { vk: 0xdb },
  Backslash: { vk: 0xdc },
  BracketRight: { vk: 0xdd },
  Quote: { vk: 0xde },
  IntlBackslash: { vk: 0xe2 },
  IntlRo: { vk: 0xc1 },
  NumpadMultiply: { vk: 0x6a },
  NumpadAdd: { vk: 0x6b },
  NumpadSubtract: { vk: 0x6d },
  NumpadDecimal: { vk: 0x6e },
  NumpadDivide: { vk: 0x6f, extended: true },
};

// Letters A-Z
for (let i = 0; i < 26; i += 1) {
  const ch = String.fromCharCode(65 + i);
  CODE_TO_VK[`Key${ch}`] = { vk: 65 + i };
}

// Top-row digits 0-9 & Numpad 0-9
for (let i = 0; i <= 9; i += 1) {
  CODE_TO_VK[`Digit${i}`] = { vk: 0x30 + i };
  CODE_TO_VK[`Numpad${i}`] = { vk: 0x60 + i };
}

// Function keys F1-F12
for (let i = 1; i <= 12; i += 1) {
  CODE_TO_VK[`F${i}`] = { vk: 0x6f + i };
}

/**
 * Maps a DOM KeyboardEvent.code string to a Win32 Virtual-Key code & extended flag.
 */
export function codeToVirtualKey(code: string): VirtualKeyMapping | null {
  if (!code || typeof code !== 'string') return null;
  return CODE_TO_VK[code] ?? null;
}

/**
 * Inline PowerShell + C# Win32 SendInput bridge script.
 * Runs as a single persistent background process per active remote session,
 * executing mouse, wheel, virtual-key, and Unicode text inputs in <1ms with Per-Monitor DPI awareness.
 */
const WIN32_HELPER_PS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class NavEasyWin32Input {
    private const int INPUT_MOUSE = 0;
    private const int INPUT_KEYBOARD = 1;

    private const uint MOUSEEVENTF_MOVE = 0x0001;
    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    private const uint MOUSEEVENTF_WHEEL = 0x0800;
    private const uint MOUSEEVENTF_HWHEEL = 0x1000;
    private const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
    private const uint MOUSEEVENTF_ABSOLUTE = 0x8000;

    private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const uint KEYEVENTF_UNICODE = 0x0004;

    private const int SM_XVIRTUALSCREEN = 76;
    private const int SM_YVIRTUALSCREEN = 77;
    private const int SM_CXVIRTUALSCREEN = 78;
    private const int SM_CYVIRTUALSCREEN = 79;

    private const uint WM_MOUSEWHEEL = 0x020A;
    private const uint WM_MOUSEHWHEEL = 0x020E;

    [StructLayout(LayoutKind.Sequential)]
    struct POINT {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT {
        public int type;
        public InputUnion u;
    }

    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int X, int Y);

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT Point);

    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    private static bool hasSavedHostCursor = false;
    private static int savedHostX = 0;
    private static int savedHostY = 0;
    private static long savedDownTick = 0;
    private static int activeButtonsMask = 0;

    public static void InitDpi() {
        try { SetProcessDpiAwarenessContext((IntPtr)(-4)); } catch {}
    }

    public static void IndependentDown(int physX, int physY, int button) {
        if (activeButtonsMask == 0) {
            POINT pt;
            if (GetCursorPos(out pt)) {
                savedHostX = pt.X;
                savedHostY = pt.Y;
                hasSavedHostCursor = true;
                savedDownTick = DateTime.UtcNow.Ticks / 10000L;
            }
        }
        activeButtonsMask |= (1 << button);
        MoveAbs(physX, physY);
        MouseBtn(button, true);
    }

    public static void IndependentUp(int physX, int physY, int button) {
        MoveAbs(physX, physY);
        MouseBtn(button, false);
        activeButtonsMask &= ~(1 << button);
        if (activeButtonsMask == 0 && hasSavedHostCursor) {
            long elapsed = (DateTime.UtcNow.Ticks / 10000L) - savedDownTick;
            hasSavedHostCursor = false;
            if (elapsed <= 1200) {
                if (!SetCursorPos(savedHostX, savedHostY)) {
                    MoveAbs(savedHostX, savedHostY);
                }
            }
        }
    }

    public static void IndependentWheel(int physX, int physY, int dx, int dy) {
        POINT pt = new POINT { X = physX, Y = physY };
        IntPtr hwnd = WindowFromPoint(pt);
        if (hwnd == IntPtr.Zero) {
            Wheel(dx, dy);
            return;
        }
        IntPtr lParam = (IntPtr)((physY << 16) | (physX & 0xFFFF));
        if (dy != 0) {
            short delta = (short)Math.Max(-3600, Math.Min(3600, -dy));
            IntPtr wParam = (IntPtr)((delta << 16) & unchecked((int)0xFFFF0000));
            PostMessage(hwnd, WM_MOUSEWHEEL, wParam, lParam);
        }
        if (dx != 0) {
            short delta = (short)Math.Max(-3600, Math.Min(3600, dx));
            IntPtr wParam = (IntPtr)((delta << 16) & unchecked((int)0xFFFF0000));
            PostMessage(hwnd, WM_MOUSEHWHEEL, wParam, lParam);
        }
    }

    public static void MoveAbs(int physX, int physY) {
        int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        int vw = Math.Max(1, GetSystemMetrics(SM_CXVIRTUALSCREEN));
        int vh = Math.Max(1, GetSystemMetrics(SM_CYVIRTUALSCREEN));
        int ax = (int)Math.Round(((double)(physX - vx) * 65535.0) / Math.Max(1, vw - 1));
        int ay = (int)Math.Round(((double)(physY - vy) * 65535.0) / Math.Max(1, vh - 1));
        if (ax < 0) ax = 0; if (ax > 65535) ax = 65535;
        if (ay < 0) ay = 0; if (ay > 65535) ay = 65535;
        INPUT[] inp = new INPUT[1];
        inp[0].type = INPUT_MOUSE;
        inp[0].u.mi.dx = ax;
        inp[0].u.mi.dy = ay;
        inp[0].u.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void MouseBtn(int button, bool down) {
        uint flag = 0;
        if (button == 0) flag = down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
        else if (button == 2) flag = down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP;
        else if (button == 1) flag = down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP;
        if (flag == 0) return;
        INPUT[] inp = new INPUT[1];
        inp[0].type = INPUT_MOUSE;
        inp[0].u.mi.dwFlags = flag;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void Wheel(int dx, int dy) {
        if (dy != 0) {
            INPUT[] inp = new INPUT[1];
            inp[0].type = INPUT_MOUSE;
            inp[0].u.mi.dwFlags = MOUSEEVENTF_WHEEL;
            inp[0].u.mi.mouseData = unchecked((uint)(-dy));
            SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
        }
        if (dx != 0) {
            INPUT[] inp = new INPUT[1];
            inp[0].type = INPUT_MOUSE;
            inp[0].u.mi.dwFlags = MOUSEEVENTF_HWHEEL;
            inp[0].u.mi.mouseData = unchecked((uint)(dx));
            SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
        }
    }

    public static void KeyVk(ushort vk, bool down, bool ext) {
        uint flags = 0;
        if (ext) flags |= KEYEVENTF_EXTENDEDKEY;
        if (!down) flags |= KEYEVENTF_KEYUP;
        INPUT[] inp = new INPUT[1];
        inp[0].type = INPUT_KEYBOARD;
        inp[0].u.ki.wVk = vk;
        inp[0].u.ki.dwFlags = flags;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void TypeUnicode(string text) {
        if (string.IsNullOrEmpty(text)) return;
        foreach (char ch in text) {
            INPUT[] inp = new INPUT[2];
            inp[0].type = INPUT_KEYBOARD;
            inp[0].u.ki.wScan = (ushort)ch;
            inp[0].u.ki.dwFlags = KEYEVENTF_UNICODE;
            inp[1].type = INPUT_KEYBOARD;
            inp[1].u.ki.wScan = (ushort)ch;
            inp[1].u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
            SendInput(2, inp, Marshal.SizeOf(typeof(INPUT)));
        }
    }
}
"@
[NavEasyWin32Input]::InitDpi()
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()

while (($line = [Console]::In.ReadLine()) -ne $null) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $parts = $line.Split('|', 6)
    $cmd = $parts[0]
    switch ($cmd) {
        "M" { [NavEasyWin32Input]::MoveAbs([int]$parts[1], [int]$parts[2]) }
        "D" { [NavEasyWin32Input]::MouseBtn([int]$parts[1], $true) }
        "U" { [NavEasyWin32Input]::MouseBtn([int]$parts[1], $false) }
        "ID" { [NavEasyWin32Input]::IndependentDown([int]$parts[1], [int]$parts[2], [int]$parts[3]) }
        "IU" { [NavEasyWin32Input]::IndependentUp([int]$parts[1], [int]$parts[2], [int]$parts[3]) }
        "IW" { [NavEasyWin32Input]::IndependentWheel([int]$parts[1], [int]$parts[2], [int]$parts[3], [int]$parts[4]) }
        "W" { [NavEasyWin32Input]::Wheel([int]$parts[1], [int]$parts[2]) }
        "KD" { [NavEasyWin32Input]::KeyVk([uint16]$parts[1], $true, ($parts[2] -eq "1")) }
        "KU" { [NavEasyWin32Input]::KeyVk([uint16]$parts[1], $false, ($parts[2] -eq "1")) }
        "T" {
            $bytes = [System.Convert]::FromBase64String($parts[1])
            $txt = [System.Text.Encoding]::UTF8.GetString($bytes)
            [NavEasyWin32Input]::TypeUnicode($txt)
        }
    }
}
`;

export interface Win32InjectOptions {
  independentCursor?: boolean;
  onGhostMove?: (physX: number, physY: number) => void;
  onGhostClick?: () => void;
}

export interface DesktopPointerState {
  lastPhysX: number;
  lastPhysY: number;
  heldButtons: Set<number>;
}

/**
 * Pure planner for desktop mouse commands so Independent Cursor ("2nd pointer")
 * vs Direct Cursor behavior can be deterministically unit-tested.
 */
export function planDesktopPointerCommands(
  event: Extract<RemoteInputEvent, { t: 'mm' | 'md' | 'mu' | 'wh' }>,
  display: RemoteDisplayInfo,
  state: DesktopPointerState,
  independentCursor: boolean,
): {
  commands: string[];
  ghostMove?: { x: number; y: number };
  ghostClick?: boolean;
} {
  const physXFromNorm = (nx: number) => {
    const clamped = Math.max(0, Math.min(1, nx));
    return Math.round(
      display.physX + clamped * Math.max(1, display.physWidth - 1),
    );
  };
  const physYFromNorm = (ny: number) => {
    const clamped = Math.max(0, Math.min(1, ny));
    return Math.round(
      display.physY + clamped * Math.max(1, display.physHeight - 1),
    );
  };

  if (event.t === 'mm') {
    const px = physXFromNorm(event.x);
    const py = physYFromNorm(event.y);
    state.lastPhysX = px;
    state.lastPhysY = py;
    if (independentCursor) {
      // Hovering moves ONLY the floating Cobalt pointer; dragging still moves Win32 cursor smoothly
      const commands = state.heldButtons.size > 0 ? [`M|${px}|${py}`] : [];
      return { commands, ghostMove: { x: px, y: py } };
    }
    return { commands: [`M|${px}|${py}`] };
  }

  if (event.t === 'md') {
    const px =
      typeof event.x === 'number' ? physXFromNorm(event.x) : state.lastPhysX;
    const py =
      typeof event.y === 'number' ? physYFromNorm(event.y) : state.lastPhysY;
    state.lastPhysX = px;
    state.lastPhysY = py;
    state.heldButtons.add(event.b);
    if (independentCursor) {
      return {
        commands: [`ID|${px}|${py}|${event.b}`],
        ghostMove: { x: px, y: py },
        ghostClick: true,
      };
    }
    const commands: string[] = [];
    if (typeof event.x === 'number' && typeof event.y === 'number') {
      commands.push(`M|${px}|${py}`);
    }
    commands.push(`D|${event.b}`);
    return { commands };
  }

  if (event.t === 'mu') {
    const px =
      typeof event.x === 'number' ? physXFromNorm(event.x) : state.lastPhysX;
    const py =
      typeof event.y === 'number' ? physYFromNorm(event.y) : state.lastPhysY;
    state.lastPhysX = px;
    state.lastPhysY = py;
    state.heldButtons.delete(event.b);
    if (independentCursor) {
      return {
        commands: [`IU|${px}|${py}|${event.b}`],
        ghostMove: { x: px, y: py },
      };
    }
    const commands: string[] = [];
    if (typeof event.x === 'number' && typeof event.y === 'number') {
      commands.push(`M|${px}|${py}`);
    }
    commands.push(`U|${event.b}`);
    return { commands };
  }

  // Wheel
  const dx = Math.max(-1200, Math.min(1200, Math.round(event.dx)));
  const dy = Math.max(-1200, Math.min(1200, Math.round(event.dy)));
  if (independentCursor) {
    return {
      commands: [`IW|${state.lastPhysX}|${state.lastPhysY}|${dx}|${dy}`],
    };
  }
  return { commands: [`W|${dx}|${dy}`] };
}

export class Win32InputController {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private pendingLines: string[] = [];
  private pointerState: DesktopPointerState = {
    lastPhysX: 0,
    lastPhysY: 0,
    heldButtons: new Set<number>(),
  };

  ensureStarted(): boolean {
    if (process.platform !== 'win32') return false;
    if (this.proc && !this.proc.killed) return true;

    const encoded = Buffer.from(WIN32_HELPER_PS_SCRIPT, 'utf16le').toString('base64');
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-EncodedCommand',
        encoded,
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    this.proc = child;
    this.ready = false;

    child.stdout.on('data', (chunk: Buffer) => {
      if (!this.ready && chunk.toString('utf8').includes('READY')) {
        this.ready = true;
        const queued = this.pendingLines.splice(0, 64);
        for (const line of queued) {
          this.writeRaw(line);
        }
      }
    });

    child.on('exit', () => {
      if (this.proc === child) {
        this.proc = null;
        this.ready = false;
        this.pendingLines = [];
      }
    });

    child.on('error', () => {
      if (this.proc === child) {
        this.proc = null;
        this.ready = false;
        this.pendingLines = [];
      }
    });

    return true;
  }

  private writeRaw(line: string): void {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) return;
    if (!this.ready) {
      if (this.pendingLines.length < 64) {
        this.pendingLines.push(line);
      }
      return;
    }
    try {
      this.proc.stdin.write(`${line}\n`);
    } catch {
      // Ignore broken pipe
    }
  }

  inject(
    event: RemoteInputEvent,
    display: RemoteDisplayInfo,
    options?: Win32InjectOptions,
  ): boolean {
    if (!this.ensureStarted()) return false;

    const independentCursor = options?.independentCursor ?? false;

    if (
      event.t === 'mm' ||
      event.t === 'md' ||
      event.t === 'mu' ||
      event.t === 'wh'
    ) {
      const plan = planDesktopPointerCommands(
        event,
        display,
        this.pointerState,
        independentCursor,
      );
      if (plan.ghostMove) {
        options?.onGhostMove?.(plan.ghostMove.x, plan.ghostMove.y);
      }
      if (plan.ghostClick) {
        options?.onGhostClick?.();
      }
      for (const cmd of plan.commands) {
        this.writeRaw(cmd);
      }
      return true;
    }

    switch (event.t) {

      case 'kd':
      case 'ku': {
        const mapped = codeToVirtualKey(event.code);
        if (!mapped) {
          // Fallback for dead keys / accented single printable characters on keydown
          if (
            event.t === 'kd' &&
            typeof event.key === 'string' &&
            event.key.length === 1
          ) {
            const b64 = Buffer.from(event.key, 'utf8').toString('base64');
            this.writeRaw(`T|${b64}`);
            return true;
          }
          return false;
        }
        const cmd = event.t === 'kd' ? 'KD' : 'KU';
        this.writeRaw(`${cmd}|${mapped.vk}|${mapped.extended ? '1' : '0'}`);
        return true;
      }

      case 'txt': {
        if (!event.s) return false;
        const safeText = event.s.slice(0, 512);
        const b64 = Buffer.from(safeText, 'utf8').toString('base64');
        this.writeRaw(`T|${b64}`);
        return true;
      }

      case 'combo': {
        switch (event.combo) {
          case 'win':
            this.writeRaw('KD|91|1');
            this.writeRaw('KU|91|1');
            return true;
          case 'ctrl+c':
            this.writeRaw('KD|162|0');
            this.writeRaw('KD|67|0');
            this.writeRaw('KU|67|0');
            this.writeRaw('KU|162|0');
            return true;
          case 'ctrl+v':
            this.writeRaw('KD|162|0');
            this.writeRaw('KD|86|0');
            this.writeRaw('KU|86|0');
            this.writeRaw('KU|162|0');
            return true;
          case 'alt+tab':
            this.writeRaw('KD|164|0');
            this.writeRaw('KD|9|0');
            this.writeRaw('KU|9|0');
            this.writeRaw('KU|164|0');
            return true;
          case 'esc':
            this.writeRaw('KD|27|0');
            this.writeRaw('KU|27|0');
            return true;
          case 'del':
            this.writeRaw('KD|46|1');
            this.writeRaw('KU|46|1');
            return true;
          default:
            return false;
        }
      }

      default:
        return false;
    }
  }

  dispose(): void {
    if (this.proc) {
      try {
        this.proc.stdin.end();
      } catch {}
      try {
        this.proc.kill();
      } catch {}
      this.proc = null;
    }
    this.ready = false;
    this.pendingLines = [];
    this.pointerState.heldButtons.clear();
  }
}
