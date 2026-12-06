import { useEffect, useState } from "react";
import { CalendarMember, CalendarView } from "./components/CalendarView";

export function App() {
  const [me, setMe] = useState<CalendarMember | null>(null);
  const [householdCount, setHouseholdCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const meRes = await fetch("/api/me", {
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!meRes.ok) {
          throw new Error("Authentication required via Ollin Core");
        }
        const meData = (await meRes.json()) as { member: CalendarMember };
        setMe(meData.member);

        const membersRes = await fetch("/api/members", {
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (membersRes.ok) {
          const membersData = (await membersRes.json()) as { members: CalendarMember[] };
          setHouseholdCount(membersData.members?.length ?? null);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Failed to load identity");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void load();
    return () => {
      controller.abort();
    };
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-stone-500 text-sm">
        Loading Ollin Calendar…
      </div>
    );
  }

  if (error || !me) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="max-w-md w-full bg-white border border-stone-200 rounded-xl p-6 text-center space-y-2">
          <h1 className="text-lg font-semibold text-stone-900">Ollin Calendar</h1>
          <p className="text-sm text-rose-700">{error ?? "Unable to verify Member identity."}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-stone-50">
      <header className="bg-white border-b border-stone-200">
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="font-semibold text-stone-900 tracking-tight">Ollin Calendar</span>
            {householdCount !== null && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-stone-100 text-stone-600">
                {householdCount} Household {householdCount === 1 ? "Member" : "Members"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-sm text-stone-600">
            <span className="font-medium text-stone-800">{me.username}</span>
            <span className="text-xs px-2 py-0.5 rounded bg-stone-100 text-stone-600 capitalize">
              {me.role}
            </span>
          </div>
        </div>
      </header>
      <main className="max-w-6xl mx-auto px-4 py-6">
        <CalendarView currentMember={me} />
      </main>
    </div>
  );
}

export default App;
