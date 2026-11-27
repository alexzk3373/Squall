import { createFileRoute } from "@tanstack/react-router";
import { RadarApp } from "@/components/radar-app";
import { DEFAULT_CENTER } from "@/lib/storm";
import { getSnapshot } from "@/lib/weather-api";

export const Route = createFileRoute("/")({
  loader: () => getSnapshot({ data: DEFAULT_CENTER }),
  pendingComponent: Pending,
  component: Home,
});

function Home() {
  const initial = Route.useLoaderData();
  return <RadarApp initial={initial} />;
}

function Pending() {
  return (
    <main className="flex h-dvh flex-col items-center justify-center gap-2 bg-bg text-fg">
      <p className="font-mono text-sm tracking-widest">SQUALL</p>
      <p className="text-sm text-muted">Loading radar and storm cells…</p>
    </main>
  );
}
