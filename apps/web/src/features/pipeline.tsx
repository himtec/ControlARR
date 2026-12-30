// Feature module: Pipeline view. Registers its route and navigation entry via ./registry.
import { Workflow } from 'lucide-react';
import { registerNav, registerRoutes } from './registry';
import { PipelinePage } from '../pages/pipeline';

registerRoutes({ path: 'pipeline', element: <PipelinePage /> });
registerNav({ to: '/pipeline', label: 'Pipeline', sub: 'Each download from request to watched', icon: Workflow, types: ['sonarr', 'radarr', 'lidarr'] });
