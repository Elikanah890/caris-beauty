'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from './api';
import { useAuthStore } from '@/store/auth-store';
import type { MonitoringAlertsResponse } from './types';

export function useMonitoringAlerts() {
  const user = useAuthStore((state) => state.user);
  const [data, setData] = useState<MonitoringAlertsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user || user.role !== 'owner') return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    setLoading(true);
    setError(null);
    try {
      const result = await apiRequest<MonitoringAlertsResponse>('/monitoring/alerts');
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load alerts');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 60_000);
    const onOnline = () => void load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  return { data, loading, error, refresh: load };
}
