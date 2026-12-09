import { z } from "zod";

import { FIELD_OFFICER_CORPS_VALUES } from "@/modules/field-officers/corps";

const fullName = z
  .string()
  .trim()
  .min(3, "Informe o nome completo (mín. 3 caracteres)")
  .max(200);

const phone = z
  .string()
  .trim()
  .max(30)
  .optional()
  .or(z.literal(""))
  .transform((value) => (value ? value : undefined));

const corps = z.enum(FIELD_OFFICER_CORPS_VALUES, {
  message: "Selecione a corporação",
});

const radiusMeters = z.coerce
  .number()
  .int("O raio deve ser um número inteiro")
  .min(50, "Raio mínimo: 50 m")
  .max(50000, "Raio máximo: 50.000 m");

const statewide = z.boolean().optional().default(false);

export const createFieldOfficerSchema = z
  .object({
    fullName,
    phone,
    corps,
    statewide,
    radiusMeters: radiusMeters.optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.statewide && data.radiusMeters == null) {
      ctx.addIssue({
        code: "custom",
        message: "Informe o raio em quilômetros",
        path: ["radiusMeters"],
      });
    }
  })
  .transform((data) => ({
    fullName: data.fullName,
    phone: data.phone,
    corps: data.corps,
    statewide: data.statewide,
    radiusMeters: data.radiusMeters ?? 1000,
  }));

export const updateFieldOfficerSchema = z
  .object({
    fullName: fullName.optional(),
    corps: corps.optional(),
    phone: z
      .union([z.string().trim().max(30), z.literal(""), z.null()])
      .optional()
      .transform((value) => {
        if (value === undefined) return undefined;
        if (value === null || value === "") return null;
        return value;
      }),
    statewide: z.boolean().optional(),
    radiusMeters: radiusMeters.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Informe ao menos um campo para atualizar",
  });

export const listFieldOfficersQuerySchema = z.object({
  q: z.string().trim().optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
});

export type CreateFieldOfficerInput = z.infer<typeof createFieldOfficerSchema>;
export type UpdateFieldOfficerInput = z.infer<typeof updateFieldOfficerSchema>;
export type ListFieldOfficersQuery = z.infer<typeof listFieldOfficersQuerySchema>;
