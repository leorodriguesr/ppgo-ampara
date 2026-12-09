export const FIELD_OFFICER_CORPS_VALUES = [
  "PENAL",
  "MILITARY",
  "CIVIL",
  "METROPOLITAN_GUARD",
  "FORENSIC",
  "FEDERAL",
  "HIGHWAY",
] as const;

export const FIELD_OFFICER_CORPS = [
  { value: "PENAL", label: "Polícia Penal" },
  { value: "MILITARY", label: "Polícia Militar" },
  { value: "CIVIL", label: "Polícia Civil" },
  { value: "METROPOLITAN_GUARD", label: "Guarda Civil Metropolitana" },
  { value: "FORENSIC", label: "Polícia Técnico Científica" },
  { value: "FEDERAL", label: "Polícia Federal" },
  { value: "HIGHWAY", label: "Polícia Rodoviária Federal" },
] as const;
