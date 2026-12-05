import { jsonError, jsonOk } from "@/lib/api";
import { requireFieldOfficerAuth } from "@/lib/field-officer-auth";
import { readFieldOccurrenceMap } from "@/services/field-occurrences";

type RouteContext = {
  params: Promise<{ publicId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  try {
    await requireFieldOfficerAuth(request);
    const { publicId } = await context.params;
    const header = request.headers.get("authorization") ?? "";
    const token = header.slice("bearer ".length).trim();
    const result = await readFieldOccurrenceMap(token, publicId);
    return jsonOk(result);
  } catch (error) {
    return jsonError(error);
  }
}
