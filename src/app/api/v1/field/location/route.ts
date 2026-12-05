import { jsonError, jsonOk } from "@/lib/api";
import { fieldLocationSchema } from "@/modules/field-location/schemas";
import { requireFieldOfficerAuth } from "@/lib/field-officer-auth";
import { recordFieldOfficerLocation } from "@/services/field-officer-location";

function recordedAtFrom(value: string | undefined) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

export async function POST(request: Request) {
  try {
    await requireFieldOfficerAuth(request);
    const body = fieldLocationSchema.parse(await request.json().catch(() => ({})));
    const header = request.headers.get("authorization") ?? "";
    const token = header.slice("bearer ".length).trim();
    const result = await recordFieldOfficerLocation(token, {
      latitude: body.latitude,
      longitude: body.longitude,
      accuracyMeters: body.accuracyMeters,
      recordedAt: recordedAtFrom(body.recordedAt),
      gpsOff: body.gpsOff,
      backgroundEnabled: body.backgroundEnabled,
    });
    return jsonOk(result);
  } catch (error) {
    return jsonError(error);
  }
}
