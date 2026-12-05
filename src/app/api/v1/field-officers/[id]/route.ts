import {
  getRequestMeta,
  jsonError,
  jsonOk,
  requireApiSession,
} from "@/lib/api";
import { updateFieldOfficerSchema } from "@/modules/field-officers/schemas";
import {
  getFieldOfficerService,
  updateFieldOfficerService,
} from "@/services/field-officers";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  try {
    await requireApiSession();
    const { id } = await context.params;
    const officer = await getFieldOfficerService(id);
    return jsonOk(officer);
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const session = await requireApiSession();
    const meta = await getRequestMeta();
    const { id } = await context.params;
    const body = updateFieldOfficerSchema.parse(await request.json());
    const officer = await updateFieldOfficerService(id, body, session.user.id, meta);
    return jsonOk(officer);
  } catch (error) {
    return jsonError(error);
  }
}
