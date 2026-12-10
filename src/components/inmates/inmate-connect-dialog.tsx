"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Loader2, QrCode, Smartphone } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDateTime, formatPersonName } from "@/lib/format";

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

type InmateConnectDialogProps = {
  inmate: { id: string; fullName: string } | null;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
};

function platformLabel(platform: string) {
  if (platform === "ios") return "iOS";
  if (platform === "android") return "Android";
  if (platform === "web") return "Web";
  return platform;
}

function deviceStatusLabel(status: string) {
  if (status === "ACTIVE") return "Ativo";
  if (status === "REVOKED") return "Cancelado";
  if (status === "LOST") return "Perdido";
  return status;
}

function deviceTitle(device: DeviceRow) {
  const hardware = [device.deviceBrand, device.deviceModel]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");
  return hardware || platformLabel(device.platform);
}

function formatLastSeen(date: string | null) {
  if (!date) return "Aguardando o primeiro sinal do app";
  const then = new Date(date).getTime();
  if (Number.isNaN(then)) return "—";

  const delta = Date.now() - then;
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 1) return "Agora mesmo";
  if (minutes < 60) return `Há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Há ${hours} h`;
  return formatDateTime(date);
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

export function InmateConnectDialog({
  inmate,
  onOpenChange,
  onChanged,
}: InmateConnectDialogProps) {
  const [generated, setGenerated] = useState<PairingGenerateResponse | null>(null);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [acting, setActing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pairedNotice, setPairedNotice] = useState(false);
  const generatedAtRef = useRef<number | null>(null);
  const countdown = useCountdown(generated?.expiresAt ?? null);
  const activeDevices = devices.filter((device) => device.status === "ACTIVE");
  const previousDevices = devices.filter((device) => device.status !== "ACTIVE");
  const linkedDevice = activeDevices[0] ?? null;

  const loadDevices = useCallback(async (inmateId: string, silent = false) => {
    if (!silent) setLoadingDevices(true);
    try {
      const res = await fetch(`/api/v1/inmates/${inmateId}/devices`, {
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
    if (!inmate) {
      setDevices([]);
      setGenerated(null);
      generatedAtRef.current = null;
      setError(null);
      setPairedNotice(false);
      setCopied(false);
      return;
    }
    void loadDevices(inmate.id);
  }, [inmate, loadDevices]);

  useEffect(() => {
    if (!inmate || !generated) return;
    const id = window.setInterval(() => {
      void loadDevices(inmate.id, true);
    }, 2000);
    return () => window.clearInterval(id);
  }, [inmate, generated, loadDevices]);

  useEffect(() => {
    if (!generated || generatedAtRef.current == null) return;
    const pairedAfterGenerate = devices.some((device) => {
      if (device.status !== "ACTIVE") return false;
      const pairedAt = new Date(device.pairedAt).getTime();
      return Number.isFinite(pairedAt) && pairedAt >= generatedAtRef.current! - 5_000;
    });
    if (!pairedAfterGenerate) return;
    setGenerated(null);
    generatedAtRef.current = null;
    setPairedNotice(true);
    onChanged();
  }, [devices, generated, onChanged]);

  useEffect(() => {
    if (countdown === "expirado") {
      setGenerated(null);
      generatedAtRef.current = null;
    }
  }, [countdown]);

  async function generate() {
    if (!inmate) return;
    setActing(true);
    setError(null);
    setPairedNotice(false);
    try {
      const res = await fetch(`/api/v1/inmates/${inmate.id}/pairing`, {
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
      generatedAtRef.current = Date.now();
      setGenerated(data as PairingGenerateResponse);
      void loadDevices(inmate.id, true);
    } catch {
      setError("Falha de comunicação com o servidor");
    } finally {
      setActing(false);
    }
  }

  async function revokePendingTokens() {
    if (!inmate) return;
    setActing(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/inmates/${inmate.id}/pairing/revoke`, {
        method: "POST",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data.message === "string"
            ? data.message
            : "Não foi possível revogar os tokens",
        );
        return;
      }
      setGenerated(null);
      generatedAtRef.current = null;
    } catch {
      setError("Falha de comunicação com o servidor");
    } finally {
      setActing(false);
    }
  }

  async function revokeAccess() {
    if (!inmate) return;
    const confirmed = window.confirm(
      "Cancelar o acesso do app deste agressor? O aparelho atual deixa de funcionar imediatamente. O cadastro permanece.",
    );
    if (!confirmed) return;

    setActing(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/inmates/${inmate.id}/devices/revoke`, {
        method: "POST",
        credentials: "include",
      });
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
      generatedAtRef.current = null;
      setPairedNotice(false);
      await loadDevices(inmate.id);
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
    <Dialog open={inmate !== null} onOpenChange={onOpenChange}>
      <DialogContent
        tone="indigo"
        className="flex h-[min(720px,calc(100svh-2rem))] max-w-3xl flex-col overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle tone="indigo">Celular do agressor</DialogTitle>
          <DialogDescription>
            {inmate ? formatPersonName(inmate.fullName) : "Preso"}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          <div className="w-full space-y-4">
            {error ? (
              <p className="border border-[#F3C7C7] bg-[#FEF2F2] px-4 py-3 text-sm text-[#B42318]">
                {error}
              </p>
            ) : null}

            {pairedNotice && !generated ? (
              <p className="border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-3 text-sm text-[#166534]">
                Celular vinculado. O app já pode enviar a localização do agressor.
              </p>
            ) : null}

            {loadingDevices ? (
              <div className="flex h-40 items-center justify-center border border-[#D8DEE6] bg-white">
                <Loader2 className="size-5 animate-spin text-[#6B7280]" />
              </div>
            ) : generated ? (
              <div className="overflow-hidden border border-[#D8DEE6] bg-white">
                <div className="flex items-center justify-between gap-3 border-b border-[#E5E7EB] px-5 py-4">
                  <div>
                    <p className="text-sm font-semibold text-[#1B2A41]">
                      Aguardando o celular escanear
                    </p>
                    <p className="mt-0.5 text-xs text-[#6B7280]">
                      Abra o app AMPARA e aponte a câmera para o código.
                    </p>
                  </div>
                  <div className="bg-[#FFF7ED] px-2 py-1 text-xs font-semibold tabular-nums text-[#9A3412]">
                    {countdown === "expirado" ? "Expirado" : countdown}
                  </div>
                </div>

                <div className="grid gap-8 px-5 py-5 lg:grid-cols-[220px_1fr] lg:items-center">
                  <div
                    data-keep-light
                    className="mx-auto w-fit border border-[#E5E7EB] bg-white p-3"
                  >
                    <QRCodeSVG value={generated.qrPayload} size={188} level="M" />
                  </div>

                  <div>
                    <ol className="list-decimal space-y-2 pl-5 text-sm leading-5 text-[#374151]">
                      {[
                        "Peça para abrir o aplicativo Ampara neste celular.",
                        "Toque em Ler QR Code e aponte a câmera.",
                        "Esta tela atualiza quando o vínculo for feito.",
                      ].map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                    <div className="mt-4 flex items-center gap-2">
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

                <div className="border-t border-[#F0F2F5] px-6 py-3">
                  <button
                    type="button"
                    disabled={acting}
                    className="cursor-pointer text-sm text-[#6B7280] hover:text-[#1B2A41]"
                    onClick={() => void revokePendingTokens()}
                  >
                    Cancelar este QR Code
                  </button>
                </div>
              </div>
            ) : linkedDevice ? (
              <div className="overflow-hidden border border-[#D8DEE6] bg-white">
                <div className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-semibold text-[#1B2A41]">
                        {deviceTitle(linkedDevice)}
                      </h2>
                      <span className="bg-[#DCFCE7] px-2 py-0.5 text-[11px] font-semibold text-[#166534]">
                        Conectado
                      </span>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={acting}
                    className="cursor-pointer border-[#C2410C] bg-white text-[#C2410C] hover:bg-[#FFF7ED] hover:text-[#C2410C] dark:border-[#FDBA74] dark:text-[#FDBA74] dark:hover:bg-[#EA580C]/15 dark:hover:text-[#FDBA74] disabled:cursor-not-allowed disabled:opacity-50"
                    onClick={() => void revokeAccess()}
                  >
                    <Smartphone data-icon="inline-start" />
                    Desconectar aparelho
                  </Button>
                </div>

                <div className="grid grid-cols-1 border-t border-[#F0F2F5] sm:grid-cols-3">
                  <div className="px-6 py-4">
                    <p className="text-[11px] font-medium tracking-wide text-[#9CA3AF] uppercase">
                      Sistema
                    </p>
                    <p className="mt-1 text-sm font-medium text-[#1B2A41]">
                      {platformLabel(linkedDevice.platform)}
                    </p>
                  </div>
                  <div className="border-t border-[#F0F2F5] px-6 py-4 sm:border-t-0 sm:border-l">
                    <p className="text-[11px] font-medium tracking-wide text-[#9CA3AF] uppercase">
                      Vinculado em
                    </p>
                    <p className="mt-1 text-sm font-medium text-[#1B2A41]">
                      {formatDateTime(linkedDevice.pairedAt)}
                    </p>
                  </div>
                  <div className="border-t border-[#F0F2F5] px-6 py-4 sm:border-t-0 sm:border-l">
                    <p className="text-[11px] font-medium tracking-wide text-[#9CA3AF] uppercase">
                      Último contato
                    </p>
                    <p className="mt-1 text-sm font-medium text-[#1B2A41]">
                      {formatLastSeen(linkedDevice.lastSeenAt)}
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="border border-[#D8DEE6] bg-white px-5 py-5">
                <h2 className="text-base font-semibold text-[#1B2A41]">
                  Celular no lugar do Guardião
                </h2>
                <p className="mt-1 max-w-lg text-sm leading-6 text-[#4B5563]">
                  Gere um QR Code. O celular que ler este código passa a enviar a posição do preso a cada 5 segundos. Medidas em simulação continuam no simulador.
                </p>
                <Button
                  type="button"
                  disabled={acting}
                  className="ampara-create mt-4 cursor-pointer px-5"
                  onClick={() => void generate()}
                >
                  {acting ? (
                    <Loader2 className="animate-spin" data-icon="inline-start" />
                  ) : (
                    <QrCode data-icon="inline-start" />
                  )}
                  Gerar QR Code
                </Button>
              </div>
            )}

            {previousDevices.length > 0 && !generated ? (
              <div>
                <p className="mb-2 px-1 text-[11px] font-medium tracking-wide text-[#9CA3AF] uppercase">
                  Acessos anteriores
                </p>
                <div className="space-y-2">
                  {previousDevices.map((device) => (
                    <div
                      key={device.publicId}
                      className="flex items-center justify-between gap-3 border border-[#D8DEE6] bg-white px-4 py-3"
                    >
                      <p className="truncate text-sm text-[#4B5563]">
                        {deviceTitle(device)}
                        <span className="text-[#9CA3AF]">
                          {" "}
                          · {platformLabel(device.platform)}
                        </span>
                      </p>
                      <span className="shrink-0 text-xs text-[#9CA3AF]">
                        {deviceStatusLabel(device.status)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
