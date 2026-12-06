import { jsonError, jsonOk } from "@/lib/api";
import { requireFieldOfficerAuth } from "@/lib/field-officer-auth";
import { fieldRouteReleaseSchema } from "@/modules/field-route/schemas";
import { releaseFieldRoute } from "@/services/field-route";

/**
 * O WAF de homologação bloqueia DELETE/PUT/PATCH neste host.
 * O encerramento do acompanhamento entra por POST.
 */
export async function POST(request: Request) {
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
