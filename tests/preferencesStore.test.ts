import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_PREFERENCES,
  PreferencesStore,
  shouldShowStartupSplash,
} from '../src/main/preferencesStore';

const tempDirs: string[] = [];

function createTempPrefsPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naveasy-prefs-test-'));
  tempDirs.push(dir);
  return path.join(dir, 'naveasy-preferences.json');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('PreferencesStore & Startup Splash Policy', () => {
  it('initializes with defaults and persists updates cleanly across restarts', () => {
    const filePath = createTempPrefsPath();
    const store1 = new PreferencesStore(filePath);
    expect(store1.get()).toEqual(DEFAULT_APP_PREFERENCES);
    expect(fs.existsSync(filePath)).toBe(true);

    const updated = store1.update({ splashSound: false, theme: 'light' });
    expect(updated).toEqual({
      splashEnabled: true,
      splashSound: false,
      theme: 'light',
    });

    const store2 = new PreferencesStore(filePath);
    expect(store2.get()).toEqual({
      splashEnabled: true,
      splashSound: false,
      theme: 'light',
    });

    store2.update({ splashEnabled: false, theme: 'dark' });
    const store3 = new PreferencesStore(filePath);
    expect(store3.get()).toEqual({
      splashEnabled: false,
      splashSound: false,
      theme: 'dark',
    });
  });

  it('recovers gracefully from malformed or partial JSON files', () => {
    const filePath = createTempPrefsPath();
    fs.writeFileSync(filePath, '{not valid json', 'utf8');
    const store1 = new PreferencesStore(filePath);
    expect(store1.get()).toEqual(DEFAULT_APP_PREFERENCES);

    fs.writeFileSync(
      filePath,
      JSON.stringify({
        splashEnabled: false,
        splashSound: 'loud',
        theme: 'neon-rainbow',
      }),
      'utf8',
    );
    const store2 = new PreferencesStore(filePath);
    expect(store2.get()).toEqual({
      splashEnabled: false,
      splashSound: DEFAULT_APP_PREFERENCES.splashSound,
      theme: DEFAULT_APP_PREFERENCES.theme,
    });
  });

  it('respects preferences, env override, and --no-splash flag in shouldShowStartupSplash', () => {
    expect(
      shouldShowStartupSplash(
        { splashEnabled: true, splashSound: true, theme: 'dark' },
        {},
        [],
      ),
    ).toBe(true);
    expect(
      shouldShowStartupSplash(
        { splashEnabled: false, splashSound: true, theme: 'light' },
        {},
        [],
      ),
    ).toBe(false);
    expect(
      shouldShowStartupSplash(
        { splashEnabled: true, splashSound: true, theme: 'dark' },
        { NAVEASY_DISABLE_SPLASH: '1' },
        [],
      ),
    ).toBe(false);
    expect(
      shouldShowStartupSplash(
        { splashEnabled: true, splashSound: true, theme: 'light' },
        { NAVEASY_DISABLE_SPLASH: 'true' },
        [],
      ),
    ).toBe(false);
    expect(
      shouldShowStartupSplash(
        { splashEnabled: true, splashSound: true, theme: 'dark' },
        {},
        ['electron', '.', '--no-splash'],
      ),
    ).toBe(false);
  });
});
