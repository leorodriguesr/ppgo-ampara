"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { FIELD_OFFICER_CORPS } from "@/modules/field-officers/corps";

export type FieldOfficerFormValues = {
  fullName: string;
  phone?: string | null;
  corps?: string | null;
  radiusMeters: number;
};

type FieldOfficerFormProps = {
  mode: "create" | "edit";
  initialValues?: FieldOfficerFormValues;
  officerId?: string;
  onSuccess?: () => void;
  onCancel?: () => void;
};

function digitsOnly(value: string) {
  return value.replace(/\D/g, "");
}

function formatPhone(value: string) {
  const digits = digitsOnly(value).slice(0, 11);
  if (digits.length === 0) return "";
  if (digits.length <= 2) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

const fieldClass =
  "h-10 rounded-md border-[#D8DEE6] bg-white px-3 text-sm text-[#1B2A41] placeholder:text-[#9CA3AF] focus-visible:border-[#C5CDD6] focus-visible:ring-1 focus-visible:ring-[#C5CDD6]";

export function FieldOfficerForm({
  mode,
  initialValues,
  officerId,
  onSuccess,
  onCancel,
}: FieldOfficerFormProps) {
  const [fullName, setFullName] = useState(initialValues?.fullName ?? "");
  const [corps, setCorps] = useState(initialValues?.corps ?? "");
  const [phone, setPhone] = useState(formatPhone(initialValues?.phone ?? ""));
  const [radius, setRadius] = useState(
    initialValues?.radiusMeters != null ? String(initialValues.radiusMeters) : "",
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const radiusNumber = Number(radius);
  const radiusReady =
    Number.isInteger(radiusNumber) && radiusNumber >= 50 && radiusNumber <= 50000;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);

    const payload = {
      fullName: fullName.trim(),
      phone: phone.trim(),
      corps,
      radiusMeters: radiusNumber,
    };

    try {
      const res =
        mode === "create"
          ? await fetch("/api/v1/field-officers", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify(payload),
            })
          : await fetch(`/api/v1/field-officers/${officerId}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify(payload),
            });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data.message === "string"
            ? data.message
            : "Não foi possível salvar o policial",
        );
        return;
      }

      onSuccess?.();
    } catch {
      setError("Falha de comunicação com o servidor");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <div className="space-y-5">
        <div className="space-y-1.5">
          <Label htmlFor="officer-corps" className="text-[#1B2A41]">
            Corporação
            <span className="ml-0.5 text-[#C62828]">*</span>
          </Label>
          <NativeSelect
            id="officer-corps"
            value={corps}
            onChange={(event) => setCorps(event.target.value)}
            required
            className="h-10"
          >
            <option value="" disabled>
              Selecione a corporação
            </option>
            {FIELD_OFFICER_CORPS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="officer-name" className="text-[#1B2A41]">
            Identificação
            <span className="ml-0.5 text-[#C62828]">*</span>
          </Label>
          <Input
            id="officer-name"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            required
            minLength={3}
            maxLength={200}
            autoComplete="name"
            placeholder="Identificação"
            className={fieldClass}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="officer-phone" className="text-[#1B2A41]">
            Telefone
          </Label>
          <Input
            id="officer-phone"
            value={phone}
            onChange={(event) => setPhone(formatPhone(event.target.value))}
            inputMode="tel"
            autoComplete="tel"
            placeholder="(00) 00000-0000"
            className={fieldClass}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="officer-radius" className="text-[#1B2A41]">
            Raio de atuação (m)
            <span className="ml-0.5 text-[#C62828]">*</span>
          </Label>
          <Input
            id="officer-radius"
            value={radius}
            onChange={(event) => setRadius(event.target.value.replace(/\D/g, ""))}
            inputMode="numeric"
            required
            placeholder="5000"
            className={fieldClass}
          />
          <p className="text-xs text-[#6B7280]">Entre 50 e 50.000 metros.</p>
        </div>
      </div>

      {error ? (
        <p className="mt-4 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="-mx-5 mt-6 flex justify-end gap-2 border-t border-[#E5E7EB] bg-[#F8F9FB] px-5 py-3">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={saving}
          className="cursor-pointer"
        >
          Cancelar
        </Button>
        <Button
          type="submit"
          disabled={saving || fullName.trim().length < 3 || !corps || !radiusReady}
          className="ampara-create cursor-pointer"
        >
          {saving ? <Loader2 className="animate-spin" /> : null}
          {mode === "create" ? "Cadastrar" : "Salvar"}
        </Button>
      </div>
    </form>
  );
}
