// Feature module: requests (Overseerr/Jellyseerr), subtitles (Bazarr), books (Readarr author pages).
// Tautulli lives on the Now playing page (pages/media.tsx → pages/tautulli.tsx).
import { Captions, Inbox } from 'lucide-react';
import { registerHomeWidget, registerNav, registerRoutes } from './registry';
import { PendingRequestsWidget, RequestsIndex, RequestsPage } from '../pages/requests';
import { SubtitlesIndex, SubtitlesPage } from '../pages/bazarr';
import { AuthorPage } from '../pages/author';

registerRoutes(
  { path: 'requests', element: <RequestsIndex /> },
  { path: 'requests/:iid', element: <RequestsPage /> },
  { path: 'requests/:iid/:tab', element: <RequestsPage /> },
  { path: 'subtitles', element: <SubtitlesIndex /> },
  { path: 'subtitles/:iid', element: <SubtitlesPage /> },
  { path: 'subtitles/:iid/:tab', element: <SubtitlesPage /> },
  { path: 'library/:iid/author/:id', element: <AuthorPage /> },
);

registerNav(
  { to: '/requests', label: 'Requests', sub: 'Approve requests, discover and request titles', icon: Inbox, types: ['overseerr', 'jellyseerr'] },
  { to: '/subtitles', label: 'Subtitles', sub: 'Missing subtitles, providers and history (Bazarr)', icon: Captions, types: ['bazarr'] },
);

registerHomeWidget('pending-requests', PendingRequestsWidget);
