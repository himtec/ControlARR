import { createBrowserRouter, Navigate } from 'react-router';
import { featureRoutes } from './features';
import { Shell } from './components/shell';
import { HomePage } from './pages/home';
import { LibraryIndex, LibraryPage } from './pages/library';
import { SeriesPage } from './pages/series';
import { MoviePage } from './pages/movie';
import { AddMediaPage } from './pages/add-media';
import { DownloadsPage } from './pages/downloads';
import { VpnPage } from './pages/vpn';
import { SettingsPage } from './pages/settings';
import { ActivityPage } from './pages/activity';
import { Keyboard } from './components/keyboard';
import { CommandPalette } from './components/palette';
import { ArtistPage } from './pages/artist';
import { IndexersPage } from './pages/indexers';
import { MediaPage } from './pages/media';
import { ContainersPage } from './pages/containers';
import { HealthPage } from './pages/health';
import { CalendarPage } from './pages/calendar';
import { MorePage } from './pages/more';
import { HomelabPage } from './pages/homelab';
import { AdvisorPage } from './pages/advisor';

export const router = createBrowserRouter([
  {
    element: (
      <>
        <Keyboard />
        <CommandPalette />
        <Shell />
      </>
    ),
    children: [
      { index: true, element: <HomePage /> },
      { path: 'library', element: <LibraryIndex /> },
      { path: 'library/:iid', element: <LibraryPage /> },
      { path: 'library/:iid/add', element: <AddMediaPage /> },
      { path: 'library/:iid/series/:id', element: <SeriesPage /> },
      { path: 'library/:iid/movie/:id', element: <MoviePage /> },
      { path: 'library/:iid/artist/:id', element: <ArtistPage /> },
      { path: 'library/:iid/:tab', element: <LibraryPage /> },
      { path: 'downloads', element: <DownloadsPage /> },
      { path: 'downloads/:iid', element: <DownloadsPage /> },
      { path: 'vpn', element: <VpnPage /> },
      { path: 'vpn/:iid', element: <VpnPage /> },
      { path: 'settings', element: <SettingsPage /> },
      { path: 'activity', element: <ActivityPage /> },
      { path: 'more', element: <MorePage /> },
      { path: 'calendar', element: <CalendarPage /> },
      { path: 'indexers', element: <IndexersPage /> },
      { path: 'indexers/:iid', element: <IndexersPage /> },
      { path: 'indexers/:iid/:tab', element: <IndexersPage /> },
      { path: 'media', element: <MediaPage /> },
      { path: 'containers', element: <ContainersPage /> },
      { path: 'health', element: <HealthPage /> },
      { path: 'homelab', element: <HomelabPage /> },
      { path: 'advisor', element: <AdvisorPage /> },
      ...featureRoutes,
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);
