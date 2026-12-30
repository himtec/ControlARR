// Importing a feature module registers it (see ./registry.ts). One line per feature.
import './downloads';
import './requests';
import './infra';
import './pipeline';
import './containers';

export * from './registry';
