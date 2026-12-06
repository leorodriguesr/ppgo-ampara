import { jsonError, jsonOk } from "@/lib/api";
import { requireFieldOfficerAuth } from "@/lib/field-officer-auth";
import {
  fieldRouteBodySchema,
  fieldRouteReleaseSchema,
} from "@/modules/field-route/schemas";
import { computeFieldRoute, releaseFieldRoute } from "@/services/field-route";

export async function POST(request: Request) {
  try {
    await requireFieldOfficerAuth(request);
    const body = fieldRouteBodySchema.parse(await request.json());
    const header = request.headers.get("authorization") ?? "";
    const token = header.slice("bearer ".length).trim();
    const result = await computeFieldRoute(token, {
      publicId: body.publicId,
      destination: body.destination,
      commit: body.commit,
      offRoute: body.offRoute,
      heading: body.heading,
      origin: body.origin,
    });
    return jsonOk(result);
  } catch (error) {
    return jsonError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    await requireFieldOfficerAuth(request);
    const header = request.headers.get("authorization") ?? "";
    const token = header.slice("bearer ".length).trim();
    const raw = await request.json().catch(() => ({}));
    const body = fieldRouteReleaseSchema.parse(raw);
    await releaseFieldRoute(token, body.reason);
    return jsonOk({ released: true });
  } catch (error) {
    return jsonError(error);
  }
}
