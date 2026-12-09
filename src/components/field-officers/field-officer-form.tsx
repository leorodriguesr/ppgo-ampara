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
  statewide?: boolean;
};

type FieldOfficerFormProps = {
  mode: "create" | "edit";
  initialValues?: FieldOfficerFormValues;
  officerId?: string;
  onSuccess?: () => void;
  onCancel?: () => void;
};

function metersToKmInput(meters: number) {
  return new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(meters / 1000);
}

function sanitizeKm(value: string) {
  const cleaned = value.replace(/[^\d,.]/g, "").replace(/\./g, ",");
  const [whole, ...rest] = cleaned.split(",");
  if (rest.length === 0) return whole;
  return `${whole},${rest.join("").slice(0, 2)}`;
}

function kmToMeters(value: string) {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const meters = Math.round(Number(normalized) * 1000);
  if (meters < 50 || meters > 50000) return null;
  return meters;
}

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
  const [radiusKm, setRadiusKm] = useState(
    initialValues?.radiusMeters != null ? metersToKmInput(initialValues.radiusMeters) : "",
  );
  const [statewide, setStatewide] = useState(initialValues?.statewide === true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const radiusMeters = kmToMeters(radiusKm);
  const radiusReady = radiusMeters != null;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);

    const payload = {
      fullName: fullName.trim(),
      phone: phone.trim(),
      corps,
      statewide,
      ...(radiusMeters != null ? { radiusMeters } : {}),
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
            Raio de atuação (km)
            {statewide ? null : <span className="ml-0.5 text-[#C62828]">*</span>}
          </Label>
          <Input
            id="officer-radius"
            value={radiusKm}
            onChange={(event) => setRadiusKm(sanitizeKm(event.target.value))}
            inputMode="decimal"
            required={!statewide}
            disabled={statewide || saving}
            placeholder="5"
            className={fieldClass}
          />
          <p className="text-xs text-[#6B7280]">Entre 0,05 e 50 km.</p>
        </div>
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-[#E5E7EB] bg-[#F8F9FB] px-3 py-3">
          <input
            id="officer-statewide"
            type="checkbox"
            checked={statewide}
            onChange={(event) => setStatewide(event.target.checked)}
            disabled={saving}
            className="mt-0.5 size-4 accent-[#1B2A41]"
          />
          <span className="space-y-0.5">
            <span className="block text-sm font-medium text-[#1B2A41]">
              Todo o estado de Goiás
            </span>
            <span className="block text-xs leading-5 text-[#6B7280]">
              O policial cobre qualquer ponto dentro de Goiás. O raio em
              quilômetros fica sem efeito.
            </span>
          </span>
        </label>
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
          disabled={
            saving || fullName.trim().length < 3 || !corps || (!statewide && !radiusReady)
          }
          className="ampara-create cursor-pointer"
        >
          {saving ? <Loader2 className="animate-spin" /> : null}
          {mode === "create" ? "Cadastrar" : "Salvar"}
        </Button>
      </div>
    </form>
  );
}
