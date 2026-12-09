"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, Pencil, Plug2, Plus } from "lucide-react";

import { FieldOfficerConnectDialog } from "@/components/field-officers/field-officer-connect-dialog";
import { FieldOfficerForm } from "@/components/field-officers/field-officer-form";
import {
  DeviceLinkBadge,
  DeviceLinkColumnInfo,
  FIELD_OFFICER_DEVICE_LINK_TEXT,
} from "@/components/protection-orders/device-link-badge";
import { RowDeleteButton } from "@/components/layout/row-delete-button";
import { PageLoading } from "@/components/layout/page-loading";
import {
  ListSearch,
  ListSearchField,
  ListSearchSubmit,
} from "@/components/layout/list-search";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatPersonName } from "@/lib/format";
import { FIELD_OFFICER_CORPS } from "@/modules/field-officers/corps";
import type { DeviceLink } from "@/services/proximity-policy";

type FieldOfficerRow = {
  id: string;
  publicId: string;
  fullName: string;
  phone: string | null;
  corps: string | null;
  radiusMeters: number;
  statewide: boolean;
  createdAt: string;
  deviceLink: DeviceLink;
};

type ListResponse = {
  data: FieldOfficerRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

export function FieldOfficersList() {
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<ListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<FieldOfficerRow | null>(null);
  const [editBusyId, setEditBusyId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<FieldOfficerRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    const params = new URLSearchParams({
      page: String(page),
      pageSize: "20",
    });
    if (search.trim()) params.set("q", search.trim());

    try {
      const res = await fetch(`/api/v1/field-officers?${params}`, {
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data.message === "string"
            ? data.message
            : "Não foi possível carregar os policiais",
        );
        setResult(null);
        return;
      }
      setResult(data as ListResponse);
    } catch {
      setError("Falha de comunicação com o servidor");
      setResult(null);
    } finally {
      setLoading(false);
    }
  }, [page, search]);

  useEffect(() => {
    void load();
  }, [load]);

  function handleSearch(event: React.FormEvent) {
    event.preventDefault();
    setPage(1);
    setSearch(q);
  }

  async function openEdit(id: string) {
    setEditBusyId(id);
    try {
      const res = await fetch(`/api/v1/field-officers/${id}`, {
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data.message === "string"
            ? data.message
            : "Não foi possível carregar o policial",
        );
        return;
      }
      setEditing(data as FieldOfficerRow);
    } catch {
      setError("Falha de comunicação com o servidor");
    } finally {
      setEditBusyId((current) => (current === id ? null : current));
    }
  }

  async function deleteOfficer(id: string) {
    const res = await fetch(`/api/v1/field-officers/${id}/delete`, {
      method: "POST",
      credentials: "include",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(
        typeof data.message === "string"
          ? data.message
          : "Não foi possível excluir o policial",
      );
      return;
    }
    await load();
  }

  if (loading && !result) return <PageLoading />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 data-tone="teal" className="ampara-title text-lg font-semibold text-[#1B2A41]">
            Apoio Policial
          </h1>
          <p className="text-sm text-[#6B7280]">
            {result
              ? `${result.total} cadastrado${result.total === 1 ? "" : "s"}`
              : "Quem acompanha as ocorrências na rua"}
          </p>
        </div>
        <Button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="ampara-create cursor-pointer"
        >
          <Plus data-icon="inline-start" />
          Novo Apoio Policial
        </Button>
      </div>

      <ListSearch onSubmit={handleSearch}>
        <ListSearchField
          id="field-officer-search"
          value={q}
          onChange={setQ}
          placeholder="Identificação ou telefone"
          label="Identificação ou telefone"
        />
        <ListSearchSubmit />
      </ListSearch>

      <div>
        {error ? <p className="py-2 text-sm text-destructive">{error}</p> : null}
        {loading ? <p className="py-8 text-sm text-[#6B7280]">Carregando…</p> : null}
        {!loading && result && result.data.length === 0 ? (
          <p className="py-8 text-sm text-[#6B7280]">Nenhum policial encontrado.</p>
        ) : null}

        {!loading && result && result.data.length > 0 ? (
          <div className="overflow-x-auto rounded-xl">
            <table className="w-full min-w-[960px] text-left text-sm whitespace-nowrap">
              <thead className="ampara-thead text-sm font-semibold">
                <tr>
                  <th className="py-2.5 pr-4 pl-3 font-semibold">Identificação</th>
                  <th className="py-2.5 pr-4 font-semibold">Corporação</th>
                  <th className="py-2.5 pr-4 font-semibold">Telefone</th>
                  <th className="py-2.5 pr-4 font-semibold">Raio de atuação</th>
                  <th className="py-2.5 pr-4 font-semibold">
                    <span className="inline-flex items-center gap-1">
                      Aparelho
                      <DeviceLinkColumnInfo text={FIELD_OFFICER_DEVICE_LINK_TEXT} />
                    </span>
                  </th>
                  <th className="w-28 py-2.5 pr-2 pl-1 font-semibold" />
                </tr>
              </thead>
              <tbody>
                {result.data.map((officer) => (
                  <tr
                    key={officer.id}
                    className="ampara-row border-b border-[#F0F2F5] transition-colors"
                  >
                    <td className="py-3 pr-4 pl-3 font-normal text-[#1B2A41]">
                      {formatPersonName(officer.fullName)}
                    </td>
                    <td className="py-3 pr-4 font-normal text-[#1B2A41]">
                      {FIELD_OFFICER_CORPS.find((item) => item.value === officer.corps)?.label ?? "—"}
                    </td>
                    <td className="py-3 pr-4 font-normal text-[#1B2A41]">
                      {officer.phone || "—"}
                    </td>
                    <td className="py-3 pr-4 font-normal text-[#1B2A41]">
                      {officer.statewide
                        ? "Todo o estado"
                        : `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(officer.radiusMeters / 1000)} km`}
                    </td>
                    <td className="py-3 pr-4">
                      <DeviceLinkBadge
                        link={officer.deviceLink}
                        text={FIELD_OFFICER_DEVICE_LINK_TEXT}
                      />
                    </td>
                    <td className="w-28 py-3 pr-2 pl-1">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Parear policial"
                          title="Pareamento"
                          className="cursor-pointer text-[#0F766E] hover:bg-transparent hover:text-[#0C5C56] dark:text-[#7DCDC4] dark:hover:text-white"
                          onClick={() => setConnecting(officer)}
                        >
                          <Plug2 className="size-3.5" strokeWidth={1.75} />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Editar policial"
                          title="Editar policial"
                          className="cursor-pointer text-[#8A6A08] hover:bg-transparent hover:text-[#6E5406] dark:text-[#F0D36A] dark:hover:text-white"
                          onClick={() => void openEdit(officer.id)}
                        >
                          {editBusyId === officer.id ? (
                            <Loader2 className="size-3.5 animate-spin" strokeWidth={1.75} />
                          ) : (
                            <Pencil className="size-3.5" strokeWidth={1.75} />
                          )}
                        </Button>
                        <RowDeleteButton
                          label="Excluir policial"
                          confirmMessage={`Excluir ${officer.fullName}? O acesso do aplicativo deixa de valer e o cadastro sai da lista.`}
                          onDelete={() => deleteOfficer(officer.id)}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {result && result.totalPages > 1 ? (
          <div className="flex items-center justify-between gap-2 pt-3">
            <p className="text-xs text-[#6B7280]">
              Página {result.page} de {result.totalPages}
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page <= 1 || loading}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
              >
                <ChevronLeft data-icon="inline-start" />
                Anterior
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page >= result.totalPages || loading}
                onClick={() => setPage((current) => current + 1)}
              >
                Próxima
                <ChevronRight data-icon="inline-end" />
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <FieldOfficerConnectDialog
        officer={connecting}
        onOpenChange={(open) => {
          if (!open) setConnecting(null);
        }}
        onChanged={() => void load()}
      />

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent tone="teal" className="flex max-h-[min(640px,calc(100svh-2rem))] max-w-xl flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle tone="teal">Novo policial</DialogTitle>
            <DialogDescription>
              Corporação, identificação, telefone e o raio de atuação em quilômetros.
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4">
            <FieldOfficerForm
              key={createOpen ? "open" : "closed"}
              mode="create"
              onCancel={() => setCreateOpen(false)}
              onSuccess={() => {
                setCreateOpen(false);
                setPage(1);
                void load();
              }}
            />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent tone="teal" className="flex max-h-[min(640px,calc(100svh-2rem))] max-w-xl flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle tone="teal">Editar policial</DialogTitle>
            <DialogDescription>
              Atualize a corporação, a identificação, o telefone ou o raio de atuação.
            </DialogDescription>
          </DialogHeader>
          {editing ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4">
              <FieldOfficerForm
                key={editing.id}
                mode="edit"
                officerId={editing.id}
                initialValues={editing}
                onCancel={() => setEditing(null)}
                onSuccess={() => {
                  setEditing(null);
                  void load();
                }}
              />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
