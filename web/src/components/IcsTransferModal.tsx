import { FormEvent, useEffect, useMemo, useState } from "react";
import { Calendar } from "../types/calendar";

export type IcsModalMode = "import" | "export" | null;

interface IcsTransferModalProps {
  mode: IcsModalMode;
  currentMemberId: string;
  calendars: Calendar[];
  hiddenCalendarIds: Set<string>;
  onClose: () => void;
  onImported: () => Promise<void> | void;
}

function sanitizeDownloadName(name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "ollin-calendar"}.ics`;
}

export function IcsTransferModal({
  mode,
  currentMemberId,
  calendars,
  hiddenCalendarIds,
  onClose,
  onImported,
}: IcsTransferModalProps) {
  const writableCalendars = useMemo(
    () => calendars.filter((c) => c.owner_id === currentMemberId || c.visibility === "household_edit"),
    [calendars, currentMemberId],
  );

  const [targetCalendarId, setTargetCalendarId] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [exportTarget, setExportTarget] = useState("__visible__");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!mode) return;
    setError(null);
    setSubmitting(false);
    setSelectedFile(null);
    if (mode === "import") {
      setTargetCalendarId(writableCalendars[0]?.id ?? "");
    } else {
      setExportTarget("__visible__");
    }
  }, [mode, writableCalendars]);

  if (!mode) return null;

  async function handleImportSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedFile) {
      setError("Please select an .ics file to import.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const form = new FormData();
      if (targetCalendarId) {
        form.append("calendar_id", targetCalendarId);
      }
      form.append("file", selectedFile);

      const res = await fetch("/api/ics/import", {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Failed to import .ics file");
      }
      await onImported();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to import .ics file");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExportSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const params = new URLSearchParams();
      let filename = "ollin-calendar.ics";

      if (exportTarget === "__visible__") {
        const visibleIds = calendars.filter((c) => !hiddenCalendarIds.has(c.id)).map((c) => c.id);
        if (visibleIds.length > 0) {
          params.set("calendar_ids", visibleIds.join(","));
        }
      } else {
        params.set("calendar_id", exportTarget);
        const cal = calendars.find((c) => c.id === exportTarget);
        if (cal) {
          filename = sanitizeDownloadName(cal.name);
        }
      }

      const qs = params.toString();
      const res = await fetch(`/api/ics/export${qs ? `?${qs}` : ""}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Failed to export .ics file");
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to export .ics file");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === "import" ? "Import .ics file" : "Export .ics file"}
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="font-editorial text-lg font-semibold text-[var(--text-primary)]">
            {mode === "import" ? "Import .ics Calendar" : "Export .ics Calendar"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="px-2 py-1 text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-md hover:bg-[var(--bg-elevated)]"
          >
            ✕
          </button>
        </div>

        {error && (
          <div className="bg-rose-50 border border-rose-200 text-rose-800 text-sm rounded-lg px-3 py-2">
            {error}
          </div>
        )}

        {mode === "import" ? (
          <form onSubmit={handleImportSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="ics-import-calendar" className="block text-xs font-medium text-[var(--text-secondary)]">
                Target Calendar
              </label>
              <select
                id="ics-import-calendar"
                aria-label="Target calendar"
                value={targetCalendarId}
                onChange={(e) => setTargetCalendarId(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
              >
                {writableCalendars.map((cal) => (
                  <option key={cal.id} value={cal.id}>
                    {cal.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ics-import-file" className="block text-xs font-medium text-[var(--text-secondary)]">
                .ics File
              </label>
              <input
                id="ics-import-file"
                aria-label="Select .ics file"
                type="file"
                accept=".ics,text/calendar"
                onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                className="w-full text-sm text-[var(--text-secondary)] file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-[var(--border-subtle)] file:text-xs file:font-medium file:bg-[var(--bg-elevated)] file:text-[var(--text-primary)]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 text-sm border border-[var(--border-subtle)] rounded-lg hover:bg-[var(--bg-elevated)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 text-sm font-medium bg-[var(--accent)] text-white rounded-lg hover:opacity-90 disabled:opacity-60"
              >
                {submitting ? "Importing…" : "Import .ics"}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleExportSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="ics-export-scope" className="block text-xs font-medium text-[var(--text-secondary)]">
                Calendar to Export
              </label>
              <select
                id="ics-export-scope"
                aria-label="Export calendar"
                value={exportTarget}
                onChange={(e) => setExportTarget(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
              >
                <option value="__visible__">All visible calendars</option>
                {calendars.map((cal) => (
                  <option key={cal.id} value={cal.id}>
                    {cal.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 text-sm border border-[var(--border-subtle)] rounded-lg hover:bg-[var(--bg-elevated)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 text-sm font-medium bg-[var(--accent)] text-white rounded-lg hover:opacity-90 disabled:opacity-60"
              >
                {submitting ? "Exporting…" : "Download .ics"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
