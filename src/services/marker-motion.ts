import { haversineDistanceMeters } from "@/lib/geo";

export const MARKER_MOTION = {
  /** Abaixo disso o GPS só tremula. O marcador assume o ponto. */
  minMeters: 8,
  /** Sem amostra nova não se desenha o caminho. */
  maxGapMs: 90_000,
  /** Acima disso o salto é erro de GPS, não deslocamento. */
  maxSpeedMps: 45,
  /** Ponto atrasado ainda desliza, mas só o bastante para alcançar o fato. */
  minDurationMs: 350,
  lateDurationCapMs: 800,
} as const;

export type MarkerFix = {
  latitude: number;
  longitude: number;
  recordedAt: number;
};

export type MarkerGlide = {
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
  startedAt: number;
  durationMs: number;
};

export type MarkerMotion = {
  accepted: MarkerFix | null;
  glide: MarkerGlide | null;
};

export function parkedMarkerMotion(fix: MarkerFix): MarkerMotion {
  return { accepted: fix, glide: null };
}

function finiteFix(fix: MarkerFix) {
  return (
    Number.isFinite(fix.latitude) &&
    Number.isFinite(fix.longitude) &&
    Number.isFinite(fix.recordedAt)
  );
}

/**
 * Decide o próximo quadro a partir de duas coordenadas recebidas.
 * O deslize termina na coordenada nova e não passa dela.
 */
export function planMarkerMove(input: {
  previous: MarkerFix | null;
  next: MarkerFix;
  displayed: { latitude: number; longitude: number };
  now: number;
  startedAt: number;
  expectedIntervalMs: number;
  /** O marcador percorre o intervalo inteiro, mesmo se a amostra chegou atrasada. */
  continuous?: boolean;
}):
  | { kind: "ignore" }
  | { kind: "snap"; motion: MarkerMotion }
  | { kind: "glide"; motion: MarkerMotion } {
  const { next, previous } = input;
  if (!finiteFix(next)) return { kind: "ignore" };
  if (previous && next.recordedAt <= previous.recordedAt) return { kind: "ignore" };
  if (!previous) return { kind: "snap", motion: parkedMarkerMotion(next) };

  const gapMs = next.recordedAt - previous.recordedAt;
  const receivedMeters = haversineDistanceMeters(
    previous.latitude,
    previous.longitude,
    next.latitude,
    next.longitude,
  );
  const speedMps = gapMs > 0 ? receivedMeters / (gapMs / 1000) : Number.POSITIVE_INFINITY;
  const hole =
    gapMs <= 0 ||
    gapMs >= MARKER_MOTION.maxGapMs ||
    gapMs > input.expectedIntervalMs * 1.5;
  if (hole || speedMps > MARKER_MOTION.maxSpeedMps) {
    return { kind: "snap", motion: parkedMarkerMotion(next) };
  }

  const displayedMeters = haversineDistanceMeters(
    input.displayed.latitude,
    input.displayed.longitude,
    next.latitude,
    next.longitude,
  );
  if (receivedMeters < MARKER_MOTION.minMeters && displayedMeters < MARKER_MOTION.minMeters) {
    return { kind: "snap", motion: parkedMarkerMotion(next) };
  }

  const lateness = Math.max(0, input.now - next.recordedAt);
  let durationMs = input.continuous
    ? input.expectedIntervalMs
    : gapMs - lateness;
  if (!input.continuous && durationMs < MARKER_MOTION.minDurationMs) {
    durationMs = Math.min(gapMs, MARKER_MOTION.lateDurationCapMs);
  }
  if (!input.continuous) {
    durationMs = Math.min(Math.max(durationMs, 0), gapMs);
  }
  if (durationMs < 16) return { kind: "snap", motion: parkedMarkerMotion(next) };

  return {
    kind: "glide",
    motion: {
      accepted: next,
      glide: {
        fromLat: input.displayed.latitude,
        fromLng: input.displayed.longitude,
        toLat: next.latitude,
        toLng: next.longitude,
        startedAt: input.startedAt,
        durationMs,
      },
    },
  };
}

/** Posição do quadro. Depois da duração, fica na coordenada recebida. */
export function glidePosition(glide: MarkerGlide, now: number) {
  const t =
    glide.durationMs <= 0
      ? 1
      : Math.min(1, Math.max(0, (now - glide.startedAt) / glide.durationMs));
  return {
    latitude: glide.fromLat + (glide.toLat - glide.fromLat) * t,
    longitude: glide.fromLng + (glide.toLng - glide.fromLng) * t,
    done: t >= 1,
  };
}
