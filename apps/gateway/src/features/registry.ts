/**
 * Feature registry. Each feature module (src/features/<name>.ts) registers its routes,
 * connection tests, health pings and demo seed here, so features never edit shared files.
 */
import type { FastifyInstance } from 'fastify';
import type { InstanceType, TestResult } from '@controlarr/shared';
import type { AppConfig } from '../config';
import type { Instance, Store } from '../store';
import type { Upstream } from '../upstream';
import type { Monitor } from '../monitor';
import type { OverviewService } from '../overview';
import type { Notifier } from '../notifier';
import type { AdvisorService } from '../advisor';
import type { AuthService } from '../auth';

export interface FeatureDeps {
  app: FastifyInstance;
  config: AppConfig;
  store: Store;
  up: Upstream;
  monitor: Monitor;
  overview: OverviewService;
  notifier: Notifier;
  advisor: AdvisorService;
  auth: AuthService;
  /** Look up an instance or throw a 404. */
  need: (id: string) => Instance;
}

export interface Adapter {
  /** Settings → Test. */
  test?: (up: Upstream, inst: Instance) => Promise<TestResult>;
  /** Cheapest call proving the service is up (used for reachability alerts). */
  ping?: (up: Upstream, inst: Instance) => Promise<unknown>;
}

export type Feature = (d: FeatureDeps) => void | Promise<void>;
export type DemoSeed = (store: Store, host: string) => void;

export const ADAPTERS: Partial<Record<InstanceType, Adapter>> = {};
export const FEATURES: Feature[] = [];
export const DEMO_SEEDS: DemoSeed[] = [];
/** Background jobs started with the monitor (e.g. weekly digest). Return a stop function. */
export const JOBS: Array<(d: FeatureDeps) => () => void> = [];

export const registerAdapter = (type: InstanceType, a: Adapter) => void (ADAPTERS[type] = a);
export const registerFeature = (f: Feature) => void FEATURES.push(f);
export const registerDemoSeed = (s: DemoSeed) => void DEMO_SEEDS.push(s);
export const registerJob = (j: (d: FeatureDeps) => () => void) => void JOBS.push(j);
