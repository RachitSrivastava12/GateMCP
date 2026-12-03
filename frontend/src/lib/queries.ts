import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { StatsRange } from './types';

export const queryKeys = {
  stats: (range: StatsRange) => ['stats', range] as const,
  agents: ['agents'] as const,
  servers: ['servers'] as const,
  serverTools: (id: string) => ['servers', id, 'tools'] as const,
  policies: ['policies'] as const,
  approvals: ['approvals'] as const,
  approval: (id: string) => ['approvals', 'detail', id] as const,
  audit: ['audit'] as const,
  me: ['me'] as const,
};

export function useAgents() {
  return useQuery({
    queryKey: queryKeys.agents,
    queryFn: ({ signal }) => api.listAgents(signal).then((r) => r.agents),
  });
}

export function useServers() {
  return useQuery({
    queryKey: queryKeys.servers,
    queryFn: ({ signal }) => api.listServers(signal).then((r) => r.servers),
  });
}

export function useStats(range: StatsRange, refetchInterval: number | false = 30_000) {
  return useQuery({
    queryKey: queryKeys.stats(range),
    queryFn: ({ signal }) => api.stats(range, signal).then((r) => r.stats),
    // Agents change the numbers outside this dashboard: refetch on every mount.
    staleTime: 0,
    refetchInterval,
  });
}

export function useServerTools(id: string | null) {
  return useQuery({
    queryKey: queryKeys.serverTools(id ?? ''),
    queryFn: ({ signal }) => api.serverTools(id ?? '', signal),
    enabled: id !== null,
    staleTime: 30_000,
    retry: false,
  });
}
