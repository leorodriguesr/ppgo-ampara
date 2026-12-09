import { haversineDistanceMeters } from "@/lib/geo";

export const SUPPORT_CURRENT_MS = 90_000;

export function supportPositionIsStale(
  recordedAt: string | Date | undefined,
  now: number,
) {
  if (!recordedAt) return false;
  const at = new Date(recordedAt).getTime();
  if (!Number.isFinite(at)) return false;
  return now - at > SUPPORT_CURRENT_MS;
}

export function supportStoredLabel(
  title: string,
  recordedAt: string | Date | undefined,
) {
  if (!recordedAt) return title;
  const at = new Date(recordedAt);
  if (!Number.isFinite(at.getTime())) return title;
  const time = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
  return `${title} · ${time}`;
}

export function supportRecordedLabel(
  title: string,
  recordedAt: string | Date | undefined,
  now: number,
) {
  if (!recordedAt) return title;
  const at = new Date(recordedAt);
  if (!Number.isFinite(at.getTime())) return title;
  const time = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
  return supportPositionIsStale(recordedAt, now)
    ? `${title} · posição desatualizada às ${time}`
    : `${title} · ${time}`;
}

export function supportInmateDrawing(pointCount: number) {
  return {
    line: pointCount >= 2,
    marker: pointCount >= 1,
  };
}

type TrailPoint = {
  latitude: number;
  longitude: number;
  recordedAt?: string;
};

function timedTrail(points: TrailPoint[]) {
  return points.filter((point) => Number.isFinite(Date.parse(point.recordedAt ?? "")));
}

/** Posição do policial no horário do percurso. */
export function positionAlongTrail(points: TrailPoint[], at: number | null) {
  if (points.length === 0) return null;
  if (at == null) return points[points.length - 1];
  const timed = timedTrail(points);
  if (timed.length === 0) return points[points.length - 1];
  const first = Date.parse(timed[0].recordedAt ?? "");
  if (at < first) return null;
  const last = timed[timed.length - 1];
  const lastAt = Date.parse(last.recordedAt ?? "");
  if (at >= lastAt) return last;
  let index = 0;
  while (
    index < timed.length - 1 &&
    Date.parse(timed[index + 1].recordedAt ?? "") < at
  ) {
    index += 1;
  }
  const from = timed[index];
  const to = timed[index + 1];
  const start = Date.parse(from.recordedAt ?? "");
  const end = Date.parse(to.recordedAt ?? "");
  const span = end - start;
  const t = span <= 0 ? 1 : (at - start) / span;
  return {
    latitude: from.latitude + (to.latitude - from.latitude) * t,
    longitude: from.longitude + (to.longitude - from.longitude) * t,
    recordedAt: from.recordedAt,
  };
}

function lastRecordedAt(points: TrailPoint[]) {
  const timed = timedTrail(points);
  const last = timed[timed.length - 1];
  if (!last) return null;
  const at = Date.parse(last.recordedAt ?? "");
  return Number.isFinite(at) ? at : null;
}

/**
 * Sem rota aberta, a viatura não fica parada no último GPS.
 * Com rota iniciada, esse ponto permanece enquanto a rota durar.
 */
export function poseOnShift(points: TrailPoint[], at: number | null, routeOpen: boolean) {
  if (!routeOpen && at != null) {
    const last = lastRecordedAt(points);
    if (last != null && at > last) return null;
  }
  return positionAlongTrail(points, at);
}

export function shiftEndedBefore(points: TrailPoint[], at: number | null) {
  if (at == null) return false;
  const last = lastRecordedAt(points);
  return last != null && at > last;
}

const OFFICER_GAP_MS = 2 * 60 * 1000;

function pointTime(point: { recordedAt?: string }) {
  const at = Date.parse(point.recordedAt ?? "");
  return Number.isFinite(at) ? at : null;
}

export function violationEpisodes(track: Array<{ recordedAt?: string; zone: string }>) {
  const episodes: Array<{ start: number; end: number }> = [];
  let start: number | null = null;
  let end: number | null = null;
  for (const point of track) {
    const at = pointTime(point);
    if (at == null) continue;
    if (point.zone === "VIOLATION") {
      if (start == null) start = at;
      end = at;
      continue;
    }
    if (start != null && end != null) episodes.push({ start, end });
    start = null;
    end = null;
  }
  if (start != null && end != null) episodes.push({ start, end });
  return episodes;
}

function approachStart(
  track: Array<{ recordedAt?: string }>,
  episodeStart: number,
) {
  let previous: number | null = null;
  for (const point of track) {
    const time = pointTime(point);
    if (time == null) continue;
    if (time >= episodeStart) break;
    previous = time;
  }
  return previous;
}

function episodeCovers(
  track: Array<{ recordedAt?: string; zone: string }>,
  episode: { start: number; end: number },
  at: number,
) {
  if (at >= episode.start && at <= episode.end) return true;
  const approach = approachStart(track, episode.start);
  return approach != null && at >= approach && at < episode.start;
}

/** O aviso deixa a viatura visível até o fim da violação, mesmo com um GPS só. */
export function officerVisibleAt(
  track: Array<{ recordedAt?: string; zone: string }>,
  officerPoints: TrailPoint[],
  at: number | null,
) {
  if (at == null) return false;
  const times = timedTrail(officerPoints)
    .map(pointTime)
    .filter((value): value is number => value != null);
  for (let index = 0; index < times.length; index += 1) {
    const current = times[index];
    const next = times[index + 1];
    if (at < current) continue;
    if (at <= current) return true;
    if (next != null && at <= next && next - current <= OFFICER_GAP_MS) return true;
  }
  for (const episode of violationEpisodes(track)) {
    const inside = times.some((time) => time >= episode.start && time <= episode.end);
    if (inside && episodeCovers(track, episode, at)) return true;
  }
  return false;
}

export function visibleOfficerPose(
  officerPoints: TrailPoint[],
  track: Array<{ recordedAt?: string; zone: string }>,
  at: number | null,
  routeOpen: boolean,
) {
  if (at == null) return positionAlongTrail(officerPoints, null);
  if (!routeOpen && !officerVisibleAt(track, officerPoints, at)) return null;
  const episode = violationEpisodes(track).find((item) => episodeCovers(track, item, at));
  if (episode) {
    const samples = timedTrail(officerPoints).filter((point) => {
      const time = pointTime(point);
      return time != null && time >= episode.start && time <= episode.end;
    });
    const past = samples.filter((point) => {
      const time = pointTime(point);
      return time != null && time <= at;
    });
    const held = past.at(-1) ?? samples[0];
    if (held) return held;
  }
  return poseOnShift(officerPoints, at, routeOpen);
}

/** O trecho da medida cruza o período em que a viatura foi gravada. */
export function segmentOverlapsShift(
  points: TrailPoint[],
  fromAt: number | null,
  toAt: number | null,
) {
  const firstTimed = timedTrail(points)[0];
  const last = lastRecordedAt(points);
  if (!firstTimed || last == null) return false;
  const first = Date.parse(firstTimed.recordedAt ?? "");
  if (!Number.isFinite(first)) return false;
  if (fromAt == null) return true;
  const end = toAt ?? fromAt;
  return end >= first && fromAt <= last;
}

function routeChain(points: TrailPoint[]) {
  const timed = timedTrail(points);
  const source = timed.length > 0 ? timed : points;
  const chain: TrailPoint[] = [];
  for (const point of source) {
    const previous = chain[chain.length - 1];
    if (
      previous &&
      previous.latitude === point.latitude &&
      previous.longitude === point.longitude
    ) {
      continue;
    }
    chain.push(point);
  }
  const legs: number[] = [];
  let total = 0;
  for (let index = 1; index < chain.length; index += 1) {
    const distance = haversineDistanceMeters(
      chain[index - 1].latitude,
      chain[index - 1].longitude,
      chain[index].latitude,
      chain[index].longitude,
    );
    legs.push(distance);
    total += distance;
  }
  return { chain, legs, total };
}

/**
 * No play, a viatura percorre o GPS gravado. A fração 0 é a saída e a 1 é a chegada.
 * O avanço é pelo caminho, não por uma reta entre as pontas.
 */
export function trailAlongRoute(points: TrailPoint[], fraction: number) {
  if (points.length === 0) return [];
  const { chain, legs, total } = routeChain(points);
  if (chain.length === 0) return [];
  const clamped = Math.min(1, Math.max(0, fraction));
  if (chain.length === 1 || total <= 0) {
    return [chain[clamped >= 1 ? chain.length - 1 : 0]];
  }
  if (clamped === 1) return chain;
  const target = total * clamped;
  const walked: TrailPoint[] = [chain[0]];
  let consumed = 0;
  for (let index = 0; index < legs.length; index += 1) {
    const distance = legs[index];
    const next = chain[index + 1];
    if (consumed + distance >= target - 1e-6) {
      const from = chain[index];
      const span = distance <= 0 ? 1 : (target - consumed) / distance;
      const pose: TrailPoint = {
        latitude: from.latitude + (next.latitude - from.latitude) * span,
        longitude: from.longitude + (next.longitude - from.longitude) * span,
        recordedAt: span < 1 ? from.recordedAt : next.recordedAt,
      };
      const last = walked[walked.length - 1];
      if (
        !last ||
        last.latitude !== pose.latitude ||
        last.longitude !== pose.longitude
      ) {
        walked.push(pose);
      }
      return walked;
    }
    consumed += distance;
    walked.push(next);
  }
  return chain;
}

function appendTrail(trail: TrailPoint[], point: TrailPoint | null) {
  if (!point) return trail;
  const last = trail[trail.length - 1];
  if (
    last &&
    last.latitude === point.latitude &&
    last.longitude === point.longitude
  ) {
    return trail;
  }
  trail.push(point);
  return trail;
}

/**
 * Trecho do play no horário da medida. O rastro é o GPS gravado até aqui,
 * e o avanço dentro do trecho segue esse caminho.
 */
export function playbackTrailAt(
  points: TrailPoint[],
  fromAt: number | null,
  toAt: number | null,
  t: number,
) {
  const clamped = Math.min(1, Math.max(0, t));
  if (fromAt == null || toAt == null || toAt <= fromAt) {
    return trailUntil(points, fromAt);
  }
  const start = positionAlongTrail(points, fromAt);
  const end = positionAlongTrail(points, toAt);
  if (!start && !end) return [];
  if (!start && end) {
    const first = timedTrail(points)[0];
    if (!first) return [];
    const firstAt = Date.parse(first.recordedAt ?? "");
    const appear = (firstAt - fromAt) / (toAt - fromAt);
    const span = 1 - appear;
    const along =
      clamped <= appear || span <= 0 ? 0 : (clamped - appear) / span;
    const middle = timedTrail(points).filter((point) => {
      const at = Date.parse(point.recordedAt ?? "");
      return at > firstAt && at < toAt;
    });
    return trailAlongRoute([first, ...middle, end], along);
  }
  if (!start) return [];
  const covered = trailUntil(points, fromAt);
  const middle = timedTrail(points).filter((point) => {
    const at = Date.parse(point.recordedAt ?? "");
    return at > fromAt && at < toAt;
  });
  const partial = trailAlongRoute([start, ...middle, ...(end ? [end] : [])], clamped);
  const trail = [...covered];
  for (const point of partial) appendTrail(trail, point);
  return trail;
}

export type ReportRouteSpan = {
  officerId: string;
  target: "victim" | "inmate";
  startedAt: string;
  endedAt: string | null;
};

function routeEvent(metadata: unknown) {
  if (!metadata || typeof metadata !== "object") return null;
  const record = metadata as Record<string, unknown>;
  const status = typeof record.status === "string" ? record.status : "";
  if (!status) return null;
  return {
    status,
    occurrencePublicId:
      typeof record.occurrencePublicId === "string" ? record.occurrencePublicId : null,
    destination: typeof record.destination === "string" ? record.destination : null,
  };
}

/** Intervalos em que o policial confirmou a rota nesta medida. */
export function reportRouteLinks(input: {
  occurrencePublicId: string;
  events: Array<{ officerId: string; createdAt: Date; metadata: unknown }>;
}): ReportRouteSpan[] {
  const ordered = [...input.events].sort(
    (left, right) => left.createdAt.getTime() - right.createdAt.getTime(),
  );
  const open = new Map<
    string,
    { target: "victim" | "inmate"; startedAt: Date; occurrencePublicId: string }
  >();
  const links: ReportRouteSpan[] = [];
  const close = (officerId: string, at: Date) => {
    const current = open.get(officerId);
    if (!current) return;
    open.delete(officerId);
    if (current.occurrencePublicId !== input.occurrencePublicId) return;
    if (at.getTime() <= current.startedAt.getTime()) return;
    links.push({
      officerId,
      target: current.target,
      startedAt: current.startedAt.toISOString(),
      endedAt: at.toISOString(),
    });
  };
  for (const event of ordered) {
    const meta = routeEvent(event.metadata);
    if (!meta) continue;
    if (meta.status === "released") {
      close(event.officerId, event.createdAt);
      continue;
    }
    if (meta.status !== "started") continue;
    if (meta.destination !== "victim" && meta.destination !== "inmate") continue;
    close(event.officerId, event.createdAt);
    if (!meta.occurrencePublicId) continue;
    open.set(event.officerId, {
      target: meta.destination,
      startedAt: event.createdAt,
      occurrencePublicId: meta.occurrencePublicId,
    });
  }
  for (const [officerId, current] of open) {
    if (current.occurrencePublicId !== input.occurrencePublicId) continue;
    links.push({
      officerId,
      target: current.target,
      startedAt: current.startedAt.toISOString(),
      endedAt: null,
    });
  }
  return links;
}

export function reportRouteTarget(
  links: ReportRouteSpan[],
  officerId: string,
  at: number | null,
) {
  if (at == null) return null;
  let chosen: ReportRouteSpan | null = null;
  for (const link of links) {
    if (link.officerId !== officerId) continue;
    const start = Date.parse(link.startedAt);
    if (!Number.isFinite(start) || at < start) continue;
    if (link.endedAt != null) {
      const end = Date.parse(link.endedAt);
      if (!Number.isFinite(end) || at >= end) continue;
    }
    if (!chosen || Date.parse(chosen.startedAt) <= start) chosen = link;
  }
  return chosen?.target ?? null;
}

/** Trecho já percorrido até o horário. O ponto atual entra no fim, para o rastro crescer. */
export function trailUntil(points: TrailPoint[], at: number | null) {
  if (points.length === 0) return [];
  if (at == null) return points;
  const timed = timedTrail(points);
  if (timed.length === 0) return points;
  const first = Date.parse(timed[0].recordedAt ?? "");
  if (at < first) return [];
  const covered = timed.filter((point) => Date.parse(point.recordedAt ?? "") <= at);
  const pose = positionAlongTrail(timed, at);
  const last = covered[covered.length - 1];
  if (
    !pose ||
    (last &&
      last.latitude === pose.latitude &&
      last.longitude === pose.longitude)
  ) {
    return covered;
  }
  return [...covered, pose];
}
