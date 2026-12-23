import type { HealthStatus, StorageProvider } from "./types";

export interface HealthTrackerOptions {
  /** How long a health check result is trusted. Default 30s. */
  ttlMs?: number;
  /** Consecutive operation failures that open the circuit. Default 3. */
  failureThreshold?: number;
  /** How long an open circuit keeps the provider out of routing. Default 60s. */
  cooldownMs?: number;
  /** Health check timeout. Default 5s. */
  timeoutMs?: number;
  now?: () => number;
}

interface State {
  last?: HealthStatus;
  lastAt?: number;
  consecutiveFailures: number;
  openUntil?: number;
}

/**
 * Tracks provider health from two signals:
 *  1. explicit health checks (cached for `ttlMs`),
 *  2. real operation outcomes (a simple circuit breaker).
 */
export class HealthTracker {
  private state = new Map<string, State>();
  private ttlMs: number;
  private failureThreshold: number;
  private cooldownMs: number;
  private timeoutMs: number;
  private now: () => number;

  constructor(opts: HealthTrackerOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 30_000;
    this.failureThreshold = opts.failureThreshold ?? 3;
    this.cooldownMs = opts.cooldownMs ?? 60_000;
    this.timeoutMs = opts.timeoutMs ?? 5_000;
    this.now = opts.now ?? Date.now;
  }

  private s(id: string): State {
    let st = this.state.get(id);
    if (!st) this.state.set(id, (st = { consecutiveFailures: 0 }));
    return st;
  }

  isCircuitOpen(id: string): boolean {
    const st = this.s(id);
    return st.openUntil !== undefined && st.openUntil > this.now();
  }

  reportSuccess(id: string): void {
    const st = this.s(id);
    st.consecutiveFailures = 0;
    st.openUntil = undefined;
  }

  reportFailure(id: string): void {
    const st = this.s(id);
    st.consecutiveFailures += 1;
    if (st.consecutiveFailures >= this.failureThreshold) st.openUntil = this.now() + this.cooldownMs;
  }

  /** Cached health; runs a fresh check when stale. Never throws. */
  async check(provider: StorageProvider, force = false): Promise<HealthStatus> {
    const st = this.s(provider.id);
    if (!force && st.last && st.lastAt !== undefined && this.now() - st.lastAt < this.ttlMs) return st.last;

    const started = this.now();
    let result: HealthStatus;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      result = await Promise.race([
        provider.healthCheck(),
        new Promise<HealthStatus>((resolve) => {
          timer = setTimeout(
            () => resolve({ healthy: false, latencyMs: this.timeoutMs, checkedAt: new Date().toISOString(), message: "health check timed out" }),
            this.timeoutMs,
          );
        }),
      ]);
    } catch (err) {
      result = {
        healthy: false,
        latencyMs: this.now() - started,
        checkedAt: new Date().toISOString(),
        message: err instanceof Error ? err.message : "health check failed",
      };
    } finally {
      clearTimeout(timer);
    }
    st.last = result;
    st.lastAt = this.now();
    // A passing health check does not close an open circuit: a bucket can answer
    // HEAD while writes keep failing. The circuit closes after its cooldown, and
    // the next successful real operation resets the failure count.
    return result;
  }

  snapshot(id: string): { health?: HealthStatus; circuitOpen: boolean; consecutiveFailures: number } {
    const st = this.s(id);
    return { health: st.last, circuitOpen: this.isCircuitOpen(id), consecutiveFailures: st.consecutiveFailures };
  }
}
