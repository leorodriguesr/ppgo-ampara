import { jsonError, jsonOk } from "@/lib/api";
import { requireFieldOfficerAuth } from "@/lib/field-officer-auth";

export async function GET(request: Request) {
  try {
    const officer = await requireFieldOfficerAuth(request);
    return jsonOk(officer);
  } catch (error) {
    return jsonError(error);
  }
}
