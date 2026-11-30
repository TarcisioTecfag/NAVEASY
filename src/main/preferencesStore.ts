import fs from 'node:fs';
import path from 'node:path';
import type { AppPreferences, AppTheme } from '../shared/types';

export const DEFAULT_APP_PREFERENCES: Readonly<AppPreferences> = Object.freeze({
  splashEnabled: true,
  splashSound: true,
  theme: 'dark',
});

function isAppTheme(value: unknown): value is AppTheme {
  return value === 'dark' || value === 'light';
}

export function shouldShowStartupSplash(
  preferences: AppPreferences,
  env: NodeJS.ProcessEnv = process.env,
  argv: string[] = process.argv,
): boolean {
  if (env.NAVEASY_DISABLE_SPLASH === '1' || env.NAVEASY_DISABLE_SPLASH === 'true') {
    return false;
  }
  if (argv.includes('--no-splash')) {
    return false;
  }
  return Boolean(preferences.splashEnabled);
}

export class PreferencesStore {
  private prefs: AppPreferences = { ...DEFAULT_APP_PREFERENCES };
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.prefs = { ...DEFAULT_APP_PREFERENCES };
        this.save();
        return;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        this.prefs = { ...DEFAULT_APP_PREFERENCES };
        return;
      }
      const rec = parsed as Partial<AppPreferences>;
      this.prefs = {
        splashEnabled:
          typeof rec.splashEnabled === 'boolean'
            ? rec.splashEnabled
            : DEFAULT_APP_PREFERENCES.splashEnabled,
        splashSound:
          typeof rec.splashSound === 'boolean'
            ? rec.splashSound
            : DEFAULT_APP_PREFERENCES.splashSound,
        theme: isAppTheme(rec.theme)
          ? rec.theme
          : DEFAULT_APP_PREFERENCES.theme,
      };
    } catch {
      this.prefs = { ...DEFAULT_APP_PREFERENCES };
    }
  }

  private save(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(
        this.filePath,
        JSON.stringify(this.prefs, null, 2),
        'utf8',
      );
    } catch (err) {
      console.error('[NavEasy] Failed to persist preferences:', err);
    }
  }

  get(): AppPreferences {
    return { ...this.prefs };
  }

  update(patch: Partial<AppPreferences>): AppPreferences {
    const next: AppPreferences = {
      splashEnabled:
        typeof patch.splashEnabled === 'boolean'
          ? patch.splashEnabled
          : this.prefs.splashEnabled,
      splashSound:
        typeof patch.splashSound === 'boolean'
          ? patch.splashSound
          : this.prefs.splashSound,
      theme: isAppTheme(patch.theme) ? patch.theme : this.prefs.theme,
    };
    this.prefs = next;
    this.save();
    return { ...this.prefs };
  }
}
