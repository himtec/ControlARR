/**
 * Web feature registry. Feature modules (src/features/<name>.tsx) register routes, navigation
 * entries and Home widgets here, so they never need to edit the shell, router or Home page.
 */
import type { ComponentType } from 'react';
import type { RouteObject } from 'react-router';
import type { LucideIcon } from 'lucide-react';
import type { InstanceType } from '@controlarr/shared';

export interface FeatureNavItem {
  to: string;
  label: string;
  /** One-line description shown on the More page. */
  sub: string;
  icon: LucideIcon;
  /** Only show when at least one of these service types is configured (omit = always). */
  types?: InstanceType[];
}

export const featureRoutes: RouteObject[] = [];
export const featureNav: FeatureNavItem[] = [];
/** Rendered at the end of Home, in registration order. Return null when not applicable. */
export const featureHomeWidgets: Array<{ id: string; component: ComponentType }> = [];

export const registerRoutes = (...r: RouteObject[]) => void featureRoutes.push(...r);
export const registerNav = (...n: FeatureNavItem[]) => void featureNav.push(...n);
export const registerHomeWidget = (id: string, component: ComponentType) => void featureHomeWidgets.push({ id, component });
