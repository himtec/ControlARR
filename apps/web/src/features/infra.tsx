// Feature module: infra. Registers routes, nav and widgets via ./registry.
// Jackett lives in the Indexers page and DNS / Glances / TrueNAS in the Homelab page (pages owned by this feature).
import { Activity, Boxes, Rss } from 'lucide-react';
import { registerHomeWidget, registerNav, registerRoutes } from './registry';
import { AutobrrPage } from '../pages/autobrr';
import { PortainerPage } from '../pages/portainer';
import { UptimePage } from '../pages/uptime';
import { InfraHomeWidget } from '../pages/infra-sections';

registerRoutes(
  { path: 'autobrr', element: <AutobrrPage /> },
  { path: 'autobrr/:iid', element: <AutobrrPage /> },
  { path: 'portainer', element: <PortainerPage /> },
  { path: 'uptime', element: <UptimePage /> },
);

registerNav(
  { to: '/uptime', label: 'Uptime', sub: 'Uptime Kuma monitors, response times, certificate expiry', icon: Activity, types: ['uptimekuma'] },
  { to: '/portainer', label: 'Portainer', sub: 'Docker containers on every host: start, stop, restart; stacks', icon: Boxes, types: ['portainer'] },
  { to: '/autobrr', label: 'Autobrr', sub: 'IRC announce filters, recent releases, IRC health', icon: Rss, types: ['autobrr'] },
);

registerHomeWidget('infra', InfraHomeWidget);
