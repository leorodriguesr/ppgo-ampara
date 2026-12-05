"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Copy, Loader2, QrCode } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatPersonName } from "@/lib/format";

type PairingGenerateResponse = {
  expiresAt: string;
  qrPayload: string;
  token: string;
  ttlSeconds: number;
};

type DeviceRow = {
  publicId: string;
  platform: string;
  deviceBrand?: string | null;
  deviceModel?: string | null;
  status: string;
  pairedAt: string;
  lastSeenAt: string | null;
};

type FieldOfficerConnectDialogProps = {
  officer: { id: string; fullName: string } | null;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
};

function platformLabel(platform: string) {
  if (platform === "ios") return "iOS";
  if (platform === "android") return "Android";
  if (platform === "web") return "Web";
  return platform;
}

function deviceTitle(device: DeviceRow) {
  const hardware = [device.deviceBrand, device.deviceModel]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");
  return hardware || platformLabel(device.platform);
}

function useCountdown(expiresAt: string | null) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!expiresAt) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);

  return useMemo(() => {
    if (!expiresAt) return null;
    const remainingMs = new Date(expiresAt).getTime() - now;
    if (remainingMs <= 0) return "expirado";
    const totalSec = Math.floor(remainingMs / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${String(sec).padStart(2, "0")}`;
  }, [expiresAt, now]);
}

export function FieldOfficerConnectDialog({
  officer,
  onOpenChange,
  onChanged,
}: FieldOfficerConnectDialogProps) {
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [generated, setGenerated] = useState<PairingGenerateResponse | null>(null);
  const [acting, setActing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pairedNotice, setPairedNotice] = useState(false);
  const countdown = useCountdown(generated?.expiresAt ?? null);

  const loadDevices = useCallback(async (officerId: string, silent = false) => {
    if (!silent) setLoadingDevices(true);
    try {
      const res = await fetch(`/api/v1/field-officers/${officerId}/devices`, {
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.data)) {
        setDevices(data.data as DeviceRow[]);
        return data.data as DeviceRow[];
      }
      if (!silent) {
        setError(
          typeof data.message === "string"
            ? data.message
            : "Não foi possível carregar o aparelho",
        );
      }
      return [];
    } catch {
      if (!silent) setError("Falha de comunicação com o servidor");
      return [];
    } finally {
      if (!silent) setLoadingDevices(false);
    }
  }, []);

  useEffect(() => {
    if (!officer) {
      setDevices([]);
      setGenerated(null);
      setError(null);
      setPairedNotice(false);
      setCopied(false);
      return;
    }
    void loadDevices(officer.id);
  }, [officer, loadDevices]);

  useEffect(() => {
    if (!officer || !generated) return;
    const id = window.setInterval(() => {
      void loadDevices(officer.id, true).then((rows) => {
        if (rows.some((device) => device.status === "ACTIVE")) {
          setGenerated(null);
          setPairedNotice(true);
          onChanged();
        }
      });
    }, 2000);
    return () => window.clearInterval(id);
  }, [officer, generated, loadDevices, onChanged]);

  useEffect(() => {
    if (countdown === "expirado") setGenerated(null);
  }, [countdown]);

  const activeDevice = devices.find((device) => device.status === "ACTIVE") ?? null;

  async function generate() {
    if (!officer) return;
    setActing(true);
    setError(null);
    setPairedNotice(false);
    try {
      const res = await fetch(`/api/v1/field-officers/${officer.id}/pairing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data.message === "string"
            ? data.message
            : "Não foi possível gerar o QR",
        );
        return;
      }
      setGenerated(data as PairingGenerateResponse);
    } catch {
      setError("Falha de comunicação com o servidor");
    } finally {
      setActing(false);
    }
  }

  async function revokeAccess() {
    if (!officer) return;
    const confirmed = window.confirm(
      "Cancelar o acesso do app deste policial? O aparelho atual deixa de funcionar imediatamente. O cadastro permanece.",
    );
    if (!confirmed) return;

    setActing(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/field-officers/${officer.id}/devices/revoke`,
        { method: "POST", credentials: "include" },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data.message === "string"
            ? data.message
            : "Não foi possível cancelar o acesso",
        );
        return;
      }
      setGenerated(null);
      setPairedNotice(false);
      await loadDevices(officer.id);
      onChanged();
    } catch {
      setError("Falha de comunicação com o servidor");
    } finally {
      setActing(false);
    }
  }

  async function copyToken() {
    if (!generated) return;
    try {
      await navigator.clipboard.writeText(generated.token);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Não foi possível copiar");
    }
  }

  return (
    <Dialog open={officer !== null} onOpenChange={onOpenChange}>
      <DialogContent
        tone="teal"
        className="flex max-h-[min(720px,calc(100svh-2rem))] max-w-xl flex-col overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle tone="teal">Pareamento</DialogTitle>
          <DialogDescription>
            {officer ? formatPersonName(officer.fullName) : "Policial em campo"}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error ? (
            <p className="border border-[#F3C7C7] bg-[#FEF2F2] px-4 py-3 text-sm text-[#B42318]">
              {error}
            </p>
          ) : null}

          {pairedNotice && !generated ? (
            <p className="border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-3 text-sm text-[#166534]">
              Aparelho vinculado a este policial.
            </p>
          ) : null}

          {loadingDevices ? (
            <div className="flex h-40 items-center justify-center border border-[#D8DEE6] bg-white">
              <Loader2 className="size-5 animate-spin text-[#6B7280]" />
            </div>
          ) : activeDevice ? (
            <div className="space-y-4 border border-[#D8DEE6] bg-white px-5 py-5">
              <div>
                <p className="text-sm font-semibold text-[#1B2A41]">
                  Aparelho ativo
                </p>
                <p className="mt-1 text-sm text-[#374151]">
                  {deviceTitle(activeDevice)} · {platformLabel(activeDevice.platform)}
                </p>
                <p className="mt-1 text-xs text-[#6B7280]">
                  Há um celular vinculado. Cancele o acesso para gerar outro QR.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={acting}
                onClick={() => void revokeAccess()}
              >
                {acting ? <Loader2 className="animate-spin" /> : null}
                Cancelar acesso do app
              </Button>
            </div>
          ) : generated ? (
            <div className="overflow-hidden border border-[#D8DEE6] bg-white">
              <div className="flex items-center justify-between gap-3 border-b border-[#E5E7EB] px-5 py-4">
                <div>
                  <p className="text-sm font-semibold text-[#1B2A41]">
                    Aguardando o policial escanear
                  </p>
                  <p className="mt-0.5 text-xs text-[#6B7280]">
                    Abra o app AMPARA e aponte a câmera para o código. O código vale por 5 minutos.
                  </p>
                </div>
                <div className="bg-[#FFF7ED] px-2 py-1 text-xs font-semibold tabular-nums text-[#9A3412]">
                  {countdown === "expirado" ? "Expirado" : countdown}
                </div>
              </div>
              <div className="grid gap-6 px-5 py-5 sm:grid-cols-[220px_1fr] sm:items-center">
                <div
                  data-keep-light
                  className="mx-auto w-fit border border-[#E5E7EB] bg-white p-3"
                >
                  <QRCodeSVG value={generated.qrPayload} size={188} level="M" />
                </div>
                <div className="space-y-3">
                  <p className="text-sm text-[#374151]">
                    Se a câmera não ler o código, digite o token no aplicativo.
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate bg-[#F3F4F6] px-3 py-2 text-[11px] text-[#4B5563]">
                      {generated.token}
                    </code>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      className="shrink-0 bg-white"
                      onClick={() => void copyToken()}
                      aria-label="Copiar token"
                    >
                      {copied ? <Check /> : <Copy />}
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4 border border-[#D8DEE6] bg-white px-5 py-5">
              <p className="text-sm text-[#374151]">
                Nenhum celular está vinculado a este policial. O QR Code leva só o token de pareamento.
              </p>
              <Button type="button" disabled={acting} onClick={() => void generate()}>
                {acting ? <Loader2 className="animate-spin" /> : <QrCode />}
                Gerar QR Code
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
