import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Theme = 'dark' | 'amoled' | 'light' | 'system';
export type Cvd = 'redgreen' | 'tritan' | 'contrast';
export type HomeWidget = 'vpn' | 'downloads' | 'advisor' | 'playing' | 'upnext' | 'recent' | 'health';

export const HOME_WIDGETS: Record<HomeWidget, string> = {
  vpn: 'VPN status',
  downloads: 'Downloads & speed',
  advisor: 'Advisor suggestions',
  playing: 'Now playing (Plex / Jellyfin / Audiobookshelf)',
  upnext: 'Up next',
  recent: 'Recently imported',
  health: 'Health & disk',
};

export interface AddDefaults {
  qualityProfileId?: number;
  metadataProfileId?: number;
  rootFolderPath?: string;
  monitor?: string;
  seasonFolder?: boolean;
  seriesType?: string;
  minimumAvailability?: string;
  searchNow?: boolean;
}

interface Settings {
  theme: Theme;
  cvd: Cvd;
  libraryView: 'grid' | 'list';
  posterSize: 'sm' | 'md' | 'lg';
  homeWidgets: Array<{ id: HomeWidget; visible: boolean }>;
  eventsSeenAt: number;
  addDefaults: Record<string, AddDefaults>;
  confirmDeletes: boolean;
  set: (patch: Partial<Omit<Settings, 'set'>>) => void;
}

export const useSettings = create<Settings>()(
  persist(
    (set) => ({
      theme: 'dark',
      cvd: 'redgreen',
      libraryView: 'grid',
      posterSize: 'md',
      homeWidgets: (Object.keys(HOME_WIDGETS) as HomeWidget[]).map((id) => ({ id, visible: true })),
      eventsSeenAt: 0,
      addDefaults: {},
      confirmDeletes: true,
      set: (patch) => set(patch),
    }),
    {
      name: 'controlarr-settings',
      version: 3,
      // v2 adds the "Now playing" widget; keep the user's order and append new widgets.
      migrate: (old, version) => {
        const s = old as Settings;
        if (version < 3 && s?.homeWidgets) {
          const have = new Set(s.homeWidgets.map((w) => w.id));
          for (const id of Object.keys(HOME_WIDGETS) as HomeWidget[]) if (!have.has(id)) s.homeWidgets.splice(2, 0, { id, visible: true });
        }
        return s;
      },
    },
  ),
);

export function applyTheme(theme: Theme, cvd: Cvd) {
  const resolved = theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : theme;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.cvd = cvd;
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', resolved === 'light' ? '#f4f5f9' : resolved === 'amoled' ? '#000000' : '#0b0d12');
}
