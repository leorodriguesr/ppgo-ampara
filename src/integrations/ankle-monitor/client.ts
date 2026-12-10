import { haversineDistanceMeters } from "@/lib/geo";
import { findActiveInmatePhoneFix } from "@/repositories/inmate-pairing.repository";
import { findSimulatedInmateLocation } from "@/repositories/simulated-inmate-location.repository";
import {
  freshInmatePhoneFix,
  realInmateLookupSource,
} from "@/services/inmate-phone-fix";

import { InmateOutOfWindowError } from "./errors";
import { localizarNoGuardiao } from "./guardiao";
import { resolveMockInmateLocation } from "./mock-store";
import type { LocalizarRequest, LocalizarResponse } from "./types";

async function localizarMock(
  request: LocalizarRequest,
): Promise<LocalizarResponse> {
  const stored = await findSimulatedInmateLocation(request.idDetento);
  const location = resolveMockInmateLocation(
    stored,
    request.latitude,
    request.longitude,
  );

  const distanciaMetros = haversineDistanceMeters(
    request.latitude,
    request.longitude,
    location.latitude,
    location.longitude,
  );

  return {
    distanciaMetros: Math.round(distanciaMetros * 100) / 100,
    latitudePreso: location.latitude,
    longitudePreso: location.longitude,
    timestamp: location.updatedAt,
  };
}

function localizarPeloCelular(
  request: LocalizarRequest,
  fix: { latitude: number; longitude: number; recordedAt: Date },
): LocalizarResponse {
  const distanciaMetros = haversineDistanceMeters(
    request.latitude,
    request.longitude,
    fix.latitude,
    fix.longitude,
  );

  return {
    distanciaMetros: Math.round(distanciaMetros * 100) / 100,
    latitudePreso: fix.latitude,
    longitudePreso: fix.longitude,
    timestamp: fix.recordedAt.toISOString(),
  };
}

/**
 * Simulação (padrão da medida) usa mock.
 * Medida real com celular pareado usa só o aparelho. Sem esse pareamento, usa o Guardião.
 */
export async function localizarDetento(
  request: LocalizarRequest,
): Promise<LocalizarResponse> {
  if (request.isSimulation !== false) {
    console.log("[guardiao] medida em simulação — não chama a API", {
      idDetento: request.idDetento,
    });
    return await localizarMock(request);
  }

  const phone = await findActiveInmatePhoneFix(request.idDetento);
  const now = new Date();
  const source = realInmateLookupSource(phone, now);
  if (source === "phone" && phone) {
    const fresh = freshInmatePhoneFix({ now, ...phone });
    if (fresh) {
      console.log("[guardiao] posição do celular do preso — não chama a API", {
        idDetento: request.idDetento,
      });
      return localizarPeloCelular(request, fresh);
    }
  }
  if (source === "phone-unavailable") {
    console.log("[guardiao] celular do preso sem ponto fresco — não chama a API", {
      idDetento: request.idDetento,
    });
    throw new InmateOutOfWindowError();
  }

  return localizarNoGuardiao(request);
}
