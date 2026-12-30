import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, LogOut } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { HistoricalDashboardTab } from "@/components/admin-historical-dashboard";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/admin_/historico")({
  ssr: false,
  beforeLoad: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) throw redirect({ to: "/login" });
    return { user: data.user };
  },
  component: AdminHistoricoPage,
  head: () => ({
    meta: [
      { title: "Dashboard Histórico · LIFOBA" },
      { name: "robots", content: "noindex" },
    ],
  }),
});

function AdminHistoricoPage() {
  const navigate = useNavigate();

  async function handleSignOut() {
    await supabase.auth.signOut();
    navigate({ to: "/login", replace: true });
  }

  return (
    <div className="min-h-screen overflow-x-clip bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-border/70 bg-secondary/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-3 md:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              to="/admin"
              className="group/back press-scale inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl border border-border/80 bg-background/70 px-3 py-1.5 text-xs font-bold text-foreground transition-[background-color,color,transform] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] hover:bg-secondary"
            >
              <ArrowLeft className="h-3.5 w-3.5 transition-transform duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] group-hover/back:-translate-x-0.5" />
              <span>Volver al Backoffice</span>
            </Link>

            <div className="hidden h-6 w-px bg-border/70 sm:block" aria-hidden />

            <div className="min-w-0">
              <h1 className="truncate font-display text-sm font-black uppercase tracking-wider text-foreground sm:text-base">
                Dashboard Histórico · <span className="text-primary">LIFOBA</span>
              </h1>
              <p className="hidden text-[11px] font-medium text-muted-foreground sm:block">
                Archivo Institucional y Analítica Interna
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <ThemeToggle />
            <Button
              variant="outline"
              size="sm"
              onClick={handleSignOut}
              className="press-scale"
            >
              <LogOut className="mr-1.5 h-4 w-4" /> Salir
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1600px] px-4 py-6 md:px-8">
        <HistoricalDashboardTab />
      </main>
    </div>
  );
}
