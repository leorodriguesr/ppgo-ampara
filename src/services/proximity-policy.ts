import { geofenceConfig } from "@/config/geofence";
import { evaluateGeofence } from "@/services/evaluate-geofence";
import type { GeofenceEvaluationInput } from "@/types/geofence";

export type GeofenceState = GeofenceEvaluationInput["currentState"];

export type DeviceSignal =
  | "ok"
  | "no_signal"
  | "stale_gps"
  | "no_background"
  | "unpaired";

export type OperationsZone = "violation" | "watch" | "clear";

/** Metas de consulta. O sistema operacional pode atrasar a tarefa. */
export const monitoringIntervals = {
  farSeconds: 20,
  watchSeconds: 10,
  violationSeconds: 5,
  failedSeconds: 20,
} as const;

/** Sem rota, o policial continua neste ritmo. A vítima longe usa farSeconds. */
export const officerIdleSeconds = 20;

/** Enquanto há rota ativa, o painel usa o intervalo que já existe na violação. */
export function refreshMsWhilePursuit(hasActivePursuit: boolean, idleMs: number) {
  if (hasActivePursuit) return monitoringIntervals.violationSeconds * 1000;
  return idleMs;
}

/** Janela única: aceitar a posição e considerá-la atual no painel. */
export const FRESH_FIX_MS = 2 * 60 * 1000;
const POOR_ACCURACY_METERS = 500;
const SILENT_FLOOR_MS = 90_000;
/** Ida e volta maior que isso não serve para acusar o relógio. */
export const MAX_TRUSTED_OFFSET_UNCERTAINTY_MS = 15_000;
/** Desvio medido há mais tempo que isso deixa de valer. */
export const MAX_CLOCK_OFFSET_AGE_MS = 5 * 60 * 1000;

export type VictimFixProblem = "poor_accuracy" | "old_fix" | "future_fix";

export function victimFixProblem(input: {
  accuracyMeters?: number | null;
  recordedAt?: Date | null;
  now: Date;
}): VictimFixProblem | null {
  if (
    input.accuracyMeters != null &&
    input.accuracyMeters > POOR_ACCURACY_METERS
  ) {
    return "poor_accuracy";
  }
  if (!input.recordedAt) return null;
  const age = input.now.getTime() - input.recordedAt.getTime();
  if (age > FRESH_FIX_MS) return "old_fix";
  if (age < -FRESH_FIX_MS) return "future_fix";
  return null;
}

export function isVictimFixStale(input: {
  accuracyMeters?: number | null;
  recordedAt?: Date | null;
  now: Date;
}) {
  return victimFixProblem(input) != null;
}

/** Fora da lista válida não encerra violação já aberta. */
export function stateAfterAbsence(current: GeofenceState): GeofenceState {
  if (current === "VIOLATING" || current === "PENDING_SAFE") return current;
  return "SAFE";
}

export function intervalAfterAbsence(current: GeofenceState) {
  if (current === "VIOLATING" || current === "PENDING_SAFE") {
    return monitoringIntervals.violationSeconds;
  }
  return monitoringIntervals.farSeconds;
}

export function intervalAfterFailure() {
  return monitoringIntervals.failedSeconds;
}

export function intervalAfterFix(
  state: GeofenceState,
  distanceMeters: number,
  watchRadiusMeters: number,
) {
  if (
    state === "VIOLATING" ||
    state === "PENDING_VIOLATION" ||
    state === "PENDING_SAFE"
  ) {
    return monitoringIntervals.violationSeconds;
  }
  if (distanceMeters <= watchRadiusMeters) return monitoringIntervals.watchSeconds;
  return monitoringIntervals.farSeconds;
}

export function shouldPersistVictimFix(
  distanceMeters: number,
  watchRadiusMeters: number,
  violating: boolean,
) {
  return violating || distanceMeters <= watchRadiusMeters;
}

export function shouldAuditProximityCheck(
  previous: GeofenceState,
  next: GeofenceState,
) {
  return previous !== next;
}

export function decideFoundGeofence(input: {
  radiusMeters: number;
  watchRadiusMeters: number;
  distanceMeters: number;
  currentState: GeofenceState;
  pendingCount: number;
}) {
  const evaluation = evaluateGeofence({
    radiusMeters: input.radiusMeters,
    distanceMeters: input.distanceMeters,
    hysteresisMeters: geofenceConfig.hysteresisMeters,
    currentState: input.currentState,
    pendingCount: input.pendingCount,
    requiredConsecutiveHits: geofenceConfig.requiredConsecutiveHits,
  });

  return {
    ...evaluation,
    persistFix: shouldPersistVictimFix(
      input.distanceMeters,
      input.watchRadiusMeters,
      evaluation.nextState === "VIOLATING",
    ),
    nextCheckSeconds: intervalAfterFix(
      evaluation.nextState,
      input.distanceMeters,
      input.watchRadiusMeters,
    ),
    auditProximity: shouldAuditProximityCheck(
      input.currentState,
      evaluation.nextState,
    ),
  };
}

export function expectedIntervalSeconds(zone: OperationsZone) {
  if (zone === "violation") return monitoringIntervals.violationSeconds;
  if (zone === "watch") return monitoringIntervals.watchSeconds;
  return monitoringIntervals.farSeconds;
}

export function assessDeviceSignal(input: {
  now: Date;
  lastContactAt: Date | null;
  lastGpsAt: Date | null;
  gpsOffAt?: Date | null;
  expectedSeconds: number;
  backgroundEnabled: boolean | null;
}): DeviceSignal {
  const limit = Math.max(input.expectedSeconds * 2 * 1000, SILENT_FLOOR_MS);
  const contactAge = input.lastContactAt
    ? input.now.getTime() - input.lastContactAt.getTime()
    : Number.POSITIVE_INFINITY;

  if (contactAge > limit) return "no_signal";
  if (input.backgroundEnabled === false) return "no_background";
  if (input.gpsOffAt) return "stale_gps";

  const gpsAge = input.lastGpsAt
    ? input.now.getTime() - input.lastGpsAt.getTime()
    : Number.POSITIVE_INFINITY;
  if (gpsAge > FRESH_FIX_MS) return "stale_gps";
  return "ok";
}

/**
 * Sinal mostrado no acompanhamento.
 * Sem aparelho ativo o último contato não vira falta de comunicação.
 */
export function signalOnBoard(input: {
  hasActiveDevice: boolean;
  now: Date;
  lastContactAt: Date | null;
  lastGpsAt: Date | null;
  gpsOffAt?: Date | null;
  expectedSeconds: number;
  backgroundEnabled: boolean | null;
}): DeviceSignal {
  if (!input.hasActiveDevice) return "unpaired";
  return assessDeviceSignal(input);
}

/** A lista de sem sinal só reúne aparelho ainda pareado e fora do acompanhamento. */
export function listedAsSilent(signal: DeviceSignal) {
  return signal !== "ok" && signal !== "unpaired";
}

/** Distância só é atual com sinal em dia e consulta do preso confirmada. */
export function distanceIsCurrent(input: {
  signal: DeviceSignal;
  lookupStatus: "UNKNOWN" | "OK" | "OUT_OF_WINDOW" | "FAILED";
}) {
  return input.signal === "ok" && input.lookupStatus === "OK";
}

export type DeviceLink =
  | "paired"
  | "unpaired"
  | "no_signal"
  | "no_position"
  | "no_background";

export type AlertBlock = "unpaired" | "no_signal" | "no_position";

/** Situação do aparelho numa medida já ativa. */
export function deviceLinkForActiveOrder(input: {
  hasActiveDevice: boolean;
  now: Date;
  lastContactAt: Date | null;
  lastGpsAt: Date | null;
  gpsOffAt?: Date | null;
  expectedSeconds: number;
  backgroundEnabled: boolean | null;
}): DeviceLink {
  if (!input.hasActiveDevice) return "unpaired";
  const signal = assessDeviceSignal(input);
  if (signal === "no_signal") return "no_signal";
  if (signal === "stale_gps") return "no_position";
  if (signal === "no_background") return "no_background";
  return "paired";
}

/**
 * Alerta novo só com aparelho pareado, contato recente e GPS recente.
 * Permissão de segundo plano não entra: a posição atual é o que vale.
 */
export function alertBlockReason(input: {
  hasActiveDevice: boolean;
  now: Date;
  lastContactAt: Date | null;
  lastGpsAt: Date | null;
  gpsOffAt?: Date | null;
  expectedSeconds: number;
}): AlertBlock | null {
  if (!input.hasActiveDevice) return "unpaired";
  const signal = assessDeviceSignal({
    ...input,
    backgroundEnabled: null,
  });
  if (signal === "no_signal") return "no_signal";
  if (signal === "stale_gps") return "no_position";
  return null;
}

export function alertBlockMessage(block: AlertBlock) {
  if (block === "unpaired") {
    return "Não há aparelho pareado. O alerta não é gerado.";
  }
  if (block === "no_signal") {
    return "O aparelho está sem sinal. A última posição não gera alerta.";
  }
  return "O aparelho está sem posição atual. A última coordenada não gera alerta.";
}

/** Atenção exige distância e aparelho em dia. Sem sinal fica só nessa lista. */
export function zoneOnBoard(
  zone: OperationsZone,
  signal: DeviceSignal,
): OperationsZone {
  if (zone === "watch" && signal !== "ok") return "clear";
  return zone;
}

export function zoneFromLookup(input: {
  lookupStatus: "UNKNOWN" | "OK" | "OUT_OF_WINDOW" | "FAILED";
  geofenceState: GeofenceState;
  distanceMeters: number | null;
  radiusMeters: number;
  watchRadiusMeters: number;
}): OperationsZone {
  if (
    input.lookupStatus === "OUT_OF_WINDOW" &&
    input.geofenceState !== "VIOLATING" &&
    input.geofenceState !== "PENDING_SAFE"
  ) {
    return "clear";
  }
  if (
    input.geofenceState === "VIOLATING" ||
    (input.distanceMeters != null && input.distanceMeters <= input.radiusMeters)
  ) {
    return "violation";
  }
  if (
    input.distanceMeters != null &&
    input.distanceMeters <= input.watchRadiusMeters
  ) {
    return "watch";
  }
  return "clear";
}

export type LocationGapReason = "STALE" | "TRANSMISSION_DELAY" | "CLOCK_SKEW";

/** De onde veio fixAgeMs. Sem este valor a idade não prova nada. */
export type FixAgeBasis = "monotonic" | "wall";

export type ClockSample = {
  offsetMs: number;
  uncertaintyMs: number;
  observedAt: Date;
};

/** Desvio do horário civil: servidor menos aparelho, descontada metade da ida e volta. */
export function roundTripClockOffset(input: {
  serverTimeMs: number;
  deviceTimeMs: number;
  rttMs: number;
  extraUncertaintyMs?: number;
}): { offsetMs: number; uncertaintyMs: number } | null {
  const extra = input.extraUncertaintyMs ?? 0;
  if (
    !Number.isFinite(input.serverTimeMs) ||
    !Number.isFinite(input.deviceTimeMs) ||
    !Number.isFinite(input.rttMs) ||
    input.rttMs < 0 ||
    !Number.isFinite(extra) ||
    extra < 0
  ) {
    return null;
  }

  return {
    offsetMs: input.serverTimeMs - input.deviceTimeMs - input.rttMs / 2,
    uncertaintyMs: input.rttMs / 2 + extra,
  };
}

export function clockSampleFromEcho(input: {
  echoServerTime?: Date | null;
  echoDeviceTime?: Date | null;
  rttMs?: number | null;
  extraUncertaintyMs?: number | null;
  observedAt: Date;
}): ClockSample | null {
  if (!input.echoServerTime || !input.echoDeviceTime || input.rttMs == null) {
    return null;
  }
  const estimate = roundTripClockOffset({
    serverTimeMs: input.echoServerTime.getTime(),
    deviceTimeMs: input.echoDeviceTime.getTime(),
    rttMs: input.rttMs,
    extraUncertaintyMs: input.extraUncertaintyMs ?? 0,
  });
  if (!estimate) return null;
  const sample = { ...estimate, observedAt: input.observedAt };
  return isTrustedClockSample(sample, input.observedAt) ? sample : null;
}

export function isTrustedClockSample(sample: ClockSample, now: Date) {
  if (
    !Number.isFinite(sample.offsetMs) ||
    !Number.isFinite(sample.uncertaintyMs) ||
    sample.uncertaintyMs < 0 ||
    sample.uncertaintyMs > MAX_TRUSTED_OFFSET_UNCERTAINTY_MS
  ) {
    return false;
  }
  const age = now.getTime() - sample.observedAt.getTime();
  return age >= -5_000 && age <= MAX_CLOCK_OFFSET_AGE_MS;
}

/**
 * Motivo de uma coordenada já recusada pela janela de dois minutos.
 * A posição continua recusada. O relógio só é indicado quando a captura
 * parece nova no aparelho e há uma amostra confiável do desvio.
 * Idade sem base ou negativa não entra nessa conclusão.
 */
export function classifyLocationGap(input: {
  now: Date;
  recordedAt: Date;
  deviceTime?: Date | null;
  fixAgeMs?: number | null;
  fixAgeUncertaintyMs?: number | null;
  fixAgeBasis?: FixAgeBasis | null;
  clock?: ClockSample | null;
}): LocationGapReason {
  const fixAge = input.fixAgeMs;
  const fixUncertainty = input.fixAgeUncertaintyMs ?? 0;
  const finiteAge =
    fixAge != null &&
    Number.isFinite(fixAge) &&
    Number.isFinite(fixUncertainty) &&
    fixUncertainty >= 0;

  if (
    input.fixAgeBasis === "wall" &&
    finiteAge &&
    fixAge - fixUncertainty > FRESH_FIX_MS
  ) {
    return "TRANSMISSION_DELAY";
  }

  const hasMonotonic =
    input.fixAgeBasis === "monotonic" && finiteAge && fixAge >= 0;

  if (hasMonotonic && fixAge - fixUncertainty > FRESH_FIX_MS) {
    return "TRANSMISSION_DELAY";
  }

  const freshOnDevice = hasMonotonic && fixAge + fixUncertainty <= FRESH_FIX_MS;
  const freshOnWallClock =
    input.fixAgeBasis === "wall" &&
    finiteAge &&
    fixAge >= 0 &&
    fixAge + fixUncertainty <= FRESH_FIX_MS;
  const clock =
    input.clock && isTrustedClockSample(input.clock, input.now)
      ? input.clock
      : null;
  const civilAgrees =
    (freshOnDevice || freshOnWallClock) &&
    input.deviceTime != null &&
    Math.abs(
      input.deviceTime.getTime() - (input.recordedAt.getTime() + fixAge),
    ) <=
      FRESH_FIX_MS + fixUncertainty;
  const clockIsSkewed =
    clock != null &&
    Math.abs(clock.offsetMs) - clock.uncertaintyMs > FRESH_FIX_MS;

  if ((freshOnDevice || freshOnWallClock) && civilAgrees && clockIsSkewed) {
    return "CLOCK_SKEW";
  }

  if (
    freshOnDevice &&
    civilAgrees &&
    clock &&
    Math.abs(clock.offsetMs) + clock.uncertaintyMs <= FRESH_FIX_MS
  ) {
    return "TRANSMISSION_DELAY";
  }

  return "STALE";
}

export function isNewerFix(recordedAt: Date, lastGpsAt: Date | null) {
  return lastGpsAt == null || recordedAt.getTime() > lastGpsAt.getTime();
}

export type GeofenceCommitPlan =
  | {
      kind: "contact";
      problem: VictimFixProblem;
      /** null mantém o motivo já gravado. */
      gap: LocationGapReason | null;
    }
  | { kind: "superseded" }
  | {
      kind: "apply";
      evaluation: ReturnType<typeof decideFoundGeofence>;
    };

/**
 * Decisão depois de reler a medida bloqueada.
 * Quem perde a corrida não recebe avaliação: não abre, não resolve, não troca a distância.
 */
export function planGeofenceCommit(input: {
  locked: {
    geofenceState: GeofenceState;
    pendingCount: number;
    lastGpsAt: Date | null;
    radiusMeters: number;
    watchRadiusMeters: number;
  };
  recordedAt: Date;
  now: Date;
  accuracyMeters?: number | null;
  distanceMeters: number;
  deviceTime?: Date | null;
  fixAgeMs?: number | null;
  fixAgeUncertaintyMs?: number | null;
  fixAgeBasis?: FixAgeBasis | null;
  clock?: ClockSample | null;
}): GeofenceCommitPlan {
  const problem = victimFixProblem({
    accuracyMeters: input.accuracyMeters,
    recordedAt: input.recordedAt,
    now: input.now,
  });

  if (
    problem &&
    input.locked.lastGpsAt &&
    !isNewerFix(input.recordedAt, input.locked.lastGpsAt)
  ) {
    return { kind: "superseded" };
  }
  if (problem === "poor_accuracy") {
    return { kind: "contact", problem, gap: null };
  }
  if (problem) {
    return {
      kind: "contact",
      problem,
      gap: classifyLocationGap({
        now: input.now,
        recordedAt: input.recordedAt,
        deviceTime: input.deviceTime,
        fixAgeMs: input.fixAgeMs,
        fixAgeUncertaintyMs: input.fixAgeUncertaintyMs,
        fixAgeBasis: input.fixAgeBasis,
        clock: input.clock,
      }),
    };
  }
  if (!isNewerFix(input.recordedAt, input.locked.lastGpsAt)) {
    return { kind: "superseded" };
  }

  return {
    kind: "apply",
    evaluation: decideFoundGeofence({
      radiusMeters: input.locked.radiusMeters,
      watchRadiusMeters: input.locked.watchRadiusMeters,
      distanceMeters: input.distanceMeters,
      currentState: input.locked.geofenceState,
      pendingCount: input.locked.pendingCount,
    }),
  };
}
