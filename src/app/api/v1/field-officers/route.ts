import {
  getRequestMeta,
  jsonError,
  jsonOk,
  requireApiSession,
} from "@/lib/api";
import {
  createFieldOfficerSchema,
  listFieldOfficersQuerySchema,
} from "@/modules/field-officers/schemas";
import {
  createFieldOfficerService,
  listFieldOfficersService,
} from "@/services/field-officers";

export async function GET(request: Request) {
  try {
    await requireApiSession();
    const { searchParams } = new URL(request.url);
    const query = listFieldOfficersQuerySchema.parse(
      Object.fromEntries(searchParams.entries()),
    );
    const result = await listFieldOfficersService(query);
    return jsonOk(result);
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireApiSession();
    const meta = await getRequestMeta();
    const body = createFieldOfficerSchema.parse(await request.json());
    const officer = await createFieldOfficerService(body, session.user.id, meta);
    return jsonOk(officer, 201);
  } catch (error) {
    return jsonError(error);
  }
}
