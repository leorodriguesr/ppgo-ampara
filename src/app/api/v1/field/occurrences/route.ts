import { jsonError, jsonOk } from "@/lib/api";
import { requireFieldOfficerAuth } from "@/lib/field-officer-auth";
import { listFieldOccurrences } from "@/services/field-occurrences";

export async function GET(request: Request) {
  try {
    await requireFieldOfficerAuth(request);
    const header = request.headers.get("authorization") ?? "";
    const token = header.slice("bearer ".length).trim();
    const result = await listFieldOccurrences(token);
    return jsonOk(result);
  } catch (error) {
    return jsonError(error);
  }
}
