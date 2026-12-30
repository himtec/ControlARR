import { useQuery } from '@tanstack/react-query';
import type { ContainerControl } from '@controlarr/shared';
import { api } from './api';
import { useInstancesOf } from './instances';

export const CONTROL_KEY = ['container-control'] as const;

/** The switch in Settings, and whether a helper exists on this machine or was paired. */
export function useContainerControl() {
  return useQuery({ queryKey: CONTROL_KEY, queryFn: () => api<ContainerControl>('/api/containers/settings'), staleTime: 30_000 });
}

/** The helper to ask, or undefined while container control is off: every container feature then stays hidden. */
export function useAgent() {
  const { list } = useInstancesOf('agent');
  const control = useContainerControl();
  return control.data?.enabled && control.data.loginOk ? list[0] : undefined;
}
