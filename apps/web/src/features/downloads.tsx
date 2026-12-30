// Feature module: downloads. Registers routes, nav and widgets via ./registry.
// The Downloads tab itself (/downloads/:iid) is in the core router; it now covers every client.
import { ListChecks } from 'lucide-react';
import { DOWNLOADER_TYPES } from '@controlarr/shared';
import { registerNav, registerRoutes } from './registry';
import { UnifiedQueuePage } from '../pages/queue-all';

registerRoutes({ path: 'queue', element: <UnifiedQueuePage /> });

registerNav({
  to: '/queue',
  label: 'Queue · all apps',
  sub: 'Every download joined to Sonarr, Radarr and Lidarr, with why-stuck hints',
  icon: ListChecks,
  types: [...DOWNLOADER_TYPES],
});
