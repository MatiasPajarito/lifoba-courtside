import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  Activity,
  Award,
  BarChart3,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Flame,
  GitCompare,
  Handshake,
  Loader2,
  MapPin,
  Medal,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Sparkles,
  Star,
  Target,
  Trophy,
  XCircle,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { useStore } from "@/lib/store";
import { sponsors as catalogFallbackSponsors } from "@/lib/mock-data";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  matchCategory,
  teamCategory,
  type Category,
} from "@/lib/category";
import { computeStandings } from "@/lib/standings";
import type {
  Match,
  Sponsor,
  SponsorRenewalStatus,
  Team,
  Tournament,
  TournamentSponsor,
  TournamentVenue,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { TeamLogo } from "@/components/team-logo";

// ============================================================================
// UTILIDADES DE NORMALIZACIÓN Y CÁLCULO DE MÉTRICAS
// ============================================================================

const RATING_PREFIX_RE = /^\[Calificaci[oó]n:\s*([1-5])\/5\]\s*\n?/i;

function extractRatingAndNotes(row?: TournamentVenue | null): {
  rating: number;
  cleanNotes: string;
} {
  if (!row) return { rating: 0, cleanNotes: "" };
  const rawNotes = row.notes ?? "";
  const match = rawNotes.match(RATING_PREFIX_RE);
  const strippedNotes = rawNotes.replace(RATING_PREFIX_RE, "");

  if (typeof row.rating === "number" && row.rating >= 1 && row.rating <= 5) {
    return { rating: row.rating, cleanNotes: strippedNotes };
  }
  if (match) {
    return { rating: Number(match[1]) || 0, cleanNotes: strippedNotes };
  }
  return { rating: 0, cleanNotes: rawNotes };
}

function encodeNotesWithRating(rating: number, cleanNotes: string): string {
  const trimmed = cleanNotes.replace(RATING_PREFIX_RE, "").trim();
  if (rating >= 1 && rating <= 5) {
    return trimmed
      ? `[Calificación: ${rating}/5]\n${trimmed}`
      : `[Calificación: ${rating}/5]`;
  }
  return trimmed;
}

function normalizeSponsorStatus(raw?: string | null): SponsorRenewalStatus {
  const val = (raw ?? "").trim().toLowerCase();
  if (
    val === "confirmado" ||
    val === "confirmed" ||
    val === "activo" ||
    val === "active" ||
    val === "renovado"
  ) {
    return "Confirmado";
  }
  if (
    val === "no renovado" ||
    val === "no_renovado" ||
    val === "not_renewed" ||
    val === "rechazado" ||
    val === "declined" ||
    val === "inactive" ||
    val === "baja"
  ) {
    return "No renovado";
  }
  return "Pendiente";
}

function statusToEnglishCode(status: SponsorRenewalStatus): string {
  if (status === "Confirmado") return "confirmed";
  if (status === "No renovado") return "not_renewed";
  return "pending";
}

function formatTierLabel(tier?: string | null): string {
  const val = (tier ?? "").trim().toLowerCase();
  if (val === "oro" || val === "gold" || val === "main") return "Oro · Main Sponsor";
  if (val === "plata" || val === "silver" || val === "partner")
    return "Plata · Partner Oficial";
  if (val === "bronce" || val === "bronze" || val === "colaborador")
    return "Bronce · Colaborador";
  return tier?.trim() || "Partner Oficial";
}

function hasValidFinishedScore(m: Match): boolean {
  return (
    m.status === "finished" &&
    typeof m.score?.home_points === "number" &&
    Number.isFinite(m.score.home_points) &&
    typeof m.score?.away_points === "number" &&
    Number.isFinite(m.score.away_points)
  );
}

interface TournamentMetrics {
  totalMatches: number;
  finishedMatchesCount: number;
  uniqueClubsCount: number;
  participatingTeamsCount: number;
  totalPoints: number;
  avgPointsPerMatch: number;
  closeMatchesCount: number;
  closeMatchesPct: number;
  byCategory: {
    category: Category;
    shortLabel: string;
    fullLabel: string;
    played: number;
    scheduled: number;
    closePlayed: number;
    closePct: number;
    avgPoints: number;
    avgDiff: number;
  }[];
}

function computeTournamentMetrics(
  tMatches: Match[],
  allTeams: Team[],
): TournamentMetrics {
  const finished = tMatches.filter(hasValidFinishedScore);
  const totalPoints = finished.reduce(
    (sum, m) => sum + (m.score?.home_points ?? 0) + (m.score?.away_points ?? 0),
    0,
  );
  const avgPointsPerMatch =
    finished.length > 0 ? Number((totalPoints / finished.length).toFixed(1)) : 0;

  const closeMatches = finished.filter(
    (m) =>
      Math.abs((m.score?.home_points ?? 0) - (m.score?.away_points ?? 0)) <= 10,
  );
  const closeMatchesPct =
    finished.length > 0
      ? Number(((closeMatches.length / finished.length) * 100).toFixed(1))
      : 0;

  const teamIds = new Set<string>();
  for (const m of tMatches) {
    if (m.home_team_id) teamIds.add(m.home_team_id);
    if (m.away_team_id) teamIds.add(m.away_team_id);
  }
  const participatingTeams = allTeams.filter((t) => teamIds.has(t.id));
  const uniqueClubs = new Set(
    participatingTeams.map((t) => t.short_name.trim().toLowerCase()),
  );

  const byCategory = CATEGORIES.map((c) => {
    const catAll = tMatches.filter((m) => matchCategory(m, allTeams) === c.value);
    const catFin = catAll.filter(hasValidFinishedScore);
    const catClose = catFin.filter(
      (m) =>
        Math.abs((m.score?.home_points ?? 0) - (m.score?.away_points ?? 0)) <=
        10,
    );
    const catPts = catFin.reduce(
      (acc, m) =>
        acc + (m.score?.home_points ?? 0) + (m.score?.away_points ?? 0),
      0,
    );
    const catDiffSum = catFin.reduce(
      (acc, m) =>
        acc +
        Math.abs((m.score?.home_points ?? 0) - (m.score?.away_points ?? 0)),
      0,
    );

    return {
      category: c.value,
      shortLabel: c.label.replace(/\s*Varones/i, ""),
      fullLabel: c.label,
      played: catFin.length,
      scheduled: catAll.length,
      closePlayed: catClose.length,
      closePct:
        catFin.length > 0
          ? Number(((catClose.length / catFin.length) * 100).toFixed(1))
          : 0,
      avgPoints:
        catFin.length > 0 ? Number((catPts / catFin.length).toFixed(1)) : 0,
      avgDiff:
        catFin.length > 0 ? Number((catDiffSum / catFin.length).toFixed(1)) : 0,
    };
  });

  return {
    totalMatches: tMatches.length,
    finishedMatchesCount: finished.length,
    uniqueClubsCount: uniqueClubs.size,
    participatingTeamsCount: participatingTeams.length,
    totalPoints,
    avgPointsPerMatch,
    closeMatchesCount: closeMatches.length,
    closeMatchesPct,
    byCategory,
  };
}

interface CategoryPodium {
  category: Category;
  label: string;
  isOfficialFinal: boolean;
  first?: { team: Team; scoreLabel?: string };
  second?: { team: Team; scoreLabel?: string };
  third?: { team: Team; scoreLabel?: string };
}

function computeCategoryPodiums(
  tMatches: Match[],
  allTeams: Team[],
): CategoryPodium[] {
  return CATEGORIES.map((cat) => {
    const catTeams = allTeams.filter((t) => teamCategory(t) === cat.value);
    const catMatches = tMatches.filter(
      (m) => matchCategory(m, allTeams) === cat.value,
    );

    const finalMatch = catMatches
      .filter((m) => m.phase === "final" && hasValidFinishedScore(m))
      .sort((a, b) => ((a.datetime ?? "") > (b.datetime ?? "") ? -1 : 1))[0];

    const thirdMatch = catMatches
      .filter((m) => m.phase === "tercer_puesto" && hasValidFinishedScore(m))
      .sort((a, b) => ((a.datetime ?? "") > (b.datetime ?? "") ? -1 : 1))[0];

    if (finalMatch) {
      const hp = finalMatch.score.home_points;
      const ap = finalMatch.score.away_points;
      const homeTeam = catTeams.find((t) => t.id === finalMatch.home_team_id);
      const awayTeam = catTeams.find((t) => t.id === finalMatch.away_team_id);
      const homeWon = hp >= ap;
      const champ = homeWon ? homeTeam : awayTeam;
      const runner = homeWon ? awayTeam : homeTeam;
      const winPts = homeWon ? hp : ap;
      const losePts = homeWon ? ap : hp;

      let thirdTeam: Team | undefined;
      let thirdScore: string | undefined;
      if (thirdMatch) {
        const thp = thirdMatch.score.home_points;
        const tap = thirdMatch.score.away_points;
        if (thp !== tap) {
          const tHome = catTeams.find((t) => t.id === thirdMatch.home_team_id);
          const tAway = catTeams.find((t) => t.id === thirdMatch.away_team_id);
          thirdTeam = thp > tap ? tHome : tAway;
          thirdScore = thp > tap ? `${thp} - ${tap}` : `${tap} - ${thp}`;
        }
      }

      return {
        category: cat.value,
        label: cat.label,
        isOfficialFinal: true,
        first: champ
          ? { team: champ, scoreLabel: `Final ${winPts} - ${losePts}` }
          : undefined,
        second: runner ? { team: runner, scoreLabel: "Subcampeón" } : undefined,
        third: thirdTeam
          ? {
              team: thirdTeam,
              scoreLabel: thirdScore ? `3º Lugar (${thirdScore})` : "3º Lugar",
            }
          : undefined,
      };
    }

    // Respaldo: líderes de tabla regular si el torneo aún está en curso o sin final registrada
    const standings = computeStandings(catTeams, catMatches);
    const activeRows = standings.filter((r) => r.pj > 0);
    const findT = (idx: number) => {
      const row = activeRows[idx];
      if (!row) return undefined;
      const team = catTeams.find((t) => t.id === row.team_id);
      return team
        ? { team, scoreLabel: `${row.pts} pts (${row.pg}-${row.pp})` }
        : undefined;
    };

    return {
      category: cat.value,
      label: cat.label,
      isOfficialFinal: false,
      first: findT(0),
      second: findT(1),
      third: findT(2),
    };
  });
}

// ============================================================================
// CONFIGURACIÓN DE GRÁFICOS RECHARTS (SHADCN CHART)
// ============================================================================

const categoryChartConfig = {
  played: {
    label: "Partidos Jugados",
    theme: {
      light: "oklch(0.48 0.18 252)",
      dark: "oklch(0.64 0.17 250)",
    },
  },
  closePlayed: {
    label: "Cerrados (≤ 10 pts)",
    theme: {
      light: "oklch(0.58 0.15 172)",
      dark: "oklch(0.78 0.13 172)",
    },
  },
  comparePlayed: {
    label: "Edición Comparada",
    theme: {
      light: "oklch(0.62 0.15 75)",
      dark: "oklch(0.78 0.15 80)",
    },
  },
  avgPoints: {
    label: "Prom. Pts / Partido",
    theme: {
      light: "oklch(0.48 0.18 252)",
      dark: "oklch(0.64 0.17 250)",
    },
  },
  avgDiff: {
    label: "Margen Promedio",
    theme: {
      light: "oklch(0.60 0.16 45)",
      dark: "oklch(0.75 0.15 65)",
    },
  },
} satisfies ChartConfig;

const venueChartConfig = {
  played: {
    label: "Partidos Jugados",
    theme: {
      light: "oklch(0.48 0.18 252)",
      dark: "oklch(0.66 0.16 248)",
    },
  },
  pending: {
    label: "Programados / Pendientes",
    theme: {
      light: "oklch(0.75 0.04 260)",
      dark: "oklch(0.35 0.04 260)",
    },
  },
} satisfies ChartConfig;

// ============================================================================
// UTILIDADES DE MOVIMIENTO (GPU-only, prefers-reduced-motion)
// ============================================================================

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    setReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

function AnimatedNumber({
  value,
  decimals = 0,
  locale = false,
  className,
}: {
  value: number;
  decimals?: number;
  locale?: boolean;
  className?: string;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const [displayValue, setDisplayValue] = useState<number>(value);
  const previousValueRef = useRef<number>(0);

  useEffect(() => {
    if (reducedMotion || !Number.isFinite(value)) {
      previousValueRef.current = value;
      setDisplayValue(value);
      return;
    }

    const startValue = previousValueRef.current;
    const delta = value - startValue;
    if (Math.abs(delta) < 0.001) {
      setDisplayValue(value);
      return;
    }

    const duration = 320;
    const startTime = performance.now();
    let frameId = 0;

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / duration);
      // Cubic ease-out compatible con --ease-smooth-out
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayValue(startValue + delta * eased);

      if (progress < 1) {
        frameId = window.requestAnimationFrame(tick);
      } else {
        previousValueRef.current = value;
        setDisplayValue(value);
      }
    };

    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, [value, reducedMotion]);

  const factor = Math.pow(10, decimals);
  const rounded =
    decimals > 0
      ? Math.round(displayValue * factor) / factor
      : Math.round(displayValue);
  const formatted = locale
    ? rounded.toLocaleString("es-CL")
    : decimals > 0
      ? rounded.toFixed(decimals)
      : String(rounded);

  return (
    <span className={cn("tabular-nums tabular-figures", className)}>
      {formatted}
    </span>
  );
}

// ============================================================================
// COMPONENTE PRINCIPAL: DASHBOARD HISTÓRICO INTERNO (SOLO ADMIN)
// ============================================================================

export function HistoricalDashboardTab() {
  const { matches: allMatches, teams: allTeams, venues: allVenues } = useStore();
  const reducedMotion = usePrefersReducedMotion();

  const [loading, setLoading] = useState(true);
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState<string>("");
  const [compareTournamentId, setCompareTournamentId] = useState<string>("none");

  const [tournamentVenues, setTournamentVenues] = useState<TournamentVenue[]>([]);
  const [tournamentSponsors, setTournamentSponsors] = useState<
    TournamentSponsor[]
  >([]);
  const [dbSponsors, setDbSponsors] = useState<Sponsor[]>([]);

  // Modo del gráfico de competitividad en Sección 1
  const [chartMode, setChartMode] = useState<"volume" | "scoring">("volume");

  // Estado editable Sección 2: Recintos
  const [selectedVenueId, setSelectedVenueId] = useState<string>("");
  const [venueRating, setVenueRating] = useState<number>(0);
  const [hoveredVenueRating, setHoveredVenueRating] = useState<number>(0);
  const [venueNotes, setVenueNotes] = useState<string>("");
  const [venueImprovements, setVenueImprovements] = useState<string>("");
  const [savingVenue, setSavingVenue] = useState(false);

  // Estado editable Sección 3: Sponsors (borradores por ID de fila tournament_sponsors)
  const [sponsorDrafts, setSponsorDrafts] = useState<
    Record<
      string,
      {
        tier: string;
        contribution_notes: string;
        status: SponsorRenewalStatus;
        evaluation_notes: string;
      }
    >
  >({});
  const [savingSponsorId, setSavingSponsorId] = useState<string | null>(null);
  const [addSponsorOpen, setAddSponsorOpen] = useState(false);
  const [newSponsorCatalogId, setNewSponsorCatalogId] = useState<string>("");
  const [newSponsorCustomName, setNewSponsorCustomName] = useState<string>("");
  const [newSponsorTier, setNewSponsorTier] = useState<string>("plata");
  const [newSponsorContribution, setNewSponsorContribution] =
    useState<string>("");
  const [newSponsorStatus, setNewSponsorStatus] =
    useState<SponsorRenewalStatus>("Confirmado");
  const [addingSponsor, setAddingSponsor] = useState(false);

  // Estado editable Sección 4: Balance y Retrospectiva (tournaments)
  const [summaryDraft, setSummaryDraft] = useState<string>("");
  const [achievementsDraft, setAchievementsDraft] = useState<string>("");
  const [improvementsDraft, setImprovementsDraft] = useState<string>("");
  const [savingRetrospective, setSavingRetrospective] = useState(false);
  const [retrospectiveSaved, setRetrospectiveSaved] = useState(false);
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  // Modal para crear nueva edición de torneo (preparación multi-torneo)
  const [newTournamentOpen, setNewTournamentOpen] = useState(false);
  const [newTournamentName, setNewTournamentName] = useState("");
  const [newTournamentSeason, setNewTournamentSeason] = useState("2027");
  const [newTournamentStart, setNewTournamentStart] = useState("");
  const [newTournamentEnd, setNewTournamentEnd] = useState("");
  const [creatingTournament, setCreatingTournament] = useState(false);

  // 1. Cargar torneos y catálogo de sponsors
  const loadTournamentsAndCatalog = useCallback(async () => {
    setLoading(true);
    try {
      const [tRes, spRes] = await Promise.all([
        supabase
          .from("tournaments")
          .select("*")
          .order("start_date", { ascending: false }),
        supabase.from("sponsors").select("*").order("name", { ascending: true }),
      ]);

      if (tRes.error) {
        console.error("Error cargando tournaments:", tRes.error);
        toast.error(
          "No se pudo cargar la tabla tournaments: " + tRes.error.message,
        );
      }

      const loadedTournaments = (tRes.data as Tournament[]) || [];
      setTournaments(loadedTournaments);

      if (spRes.data) {
        setDbSponsors(spRes.data as Sponsor[]);
      }

      if (loadedTournaments.length > 0) {
        setSelectedTournamentId((prev) => {
          if (prev && loadedTournaments.some((t) => t.id === prev)) return prev;
          const clausura2026 = loadedTournaments.find(
            (t) =>
              t.slug?.toLowerCase() === "clausura-2026" ||
              /clausura\s*2026/i.test(t.name) ||
              /clausura\s*2026/i.test(t.season ?? ""),
          );
          return (clausura2026 ?? loadedTournaments[0]).id;
        });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTournamentsAndCatalog();
  }, [loadTournamentsAndCatalog]);

  // 2. Cargar tournament_venues y tournament_sponsors cuando cambia el torneo seleccionado
  const loadTournamentDetails = useCallback(async (tournamentId: string) => {
    if (!tournamentId) {
      setTournamentVenues([]);
      setTournamentSponsors([]);
      return;
    }

    const [tvRes, tsRes] = await Promise.all([
      supabase
        .from("tournament_venues")
        .select("*, venues(*)")
        .eq("tournament_id", tournamentId),
      supabase
        .from("tournament_sponsors")
        .select("*, sponsors(*)")
        .eq("tournament_id", tournamentId),
    ]);

    if (tvRes.error) {
      console.error("Error cargando tournament_venues:", tvRes.error);
    } else {
      setTournamentVenues((tvRes.data as TournamentVenue[]) || []);
    }

    if (tsRes.error) {
      console.error("Error cargando tournament_sponsors:", tsRes.error);
    } else {
      const rows = (tsRes.data as TournamentSponsor[]) || [];
      setTournamentSponsors(rows);

      const drafts: Record<
        string,
        {
          tier: string;
          contribution_notes: string;
          status: SponsorRenewalStatus;
          evaluation_notes: string;
        }
      > = {};
      for (const r of rows) {
        drafts[r.id] = {
          tier: r.tier || r.sponsors?.tier || "plata",
          contribution_notes: r.contribution_notes || "",
          status: normalizeSponsorStatus(r.status),
          evaluation_notes: r.evaluation_notes || "",
        };
      }
      setSponsorDrafts(drafts);
    }
  }, []);

  useEffect(() => {
    if (selectedTournamentId) {
      loadTournamentDetails(selectedTournamentId);
    }
  }, [selectedTournamentId, loadTournamentDetails]);

  const selectedTournament = useMemo(
    () => tournaments.find((t) => t.id === selectedTournamentId),
    [tournaments, selectedTournamentId],
  );

  const compareTournament = useMemo(
    () =>
      compareTournamentId !== "none"
        ? tournaments.find((t) => t.id === compareTournamentId)
        : undefined,
    [tournaments, compareTournamentId],
  );

  // Sincronizar borradores de Balance y Retrospectiva al cambiar de torneo
  useEffect(() => {
    setSummaryDraft(selectedTournament?.summary ?? "");
    setAchievementsDraft(selectedTournament?.achievements ?? "");
    setImprovementsDraft(selectedTournament?.improvement_areas ?? "");
    setRetrospectiveSaved(false);
  }, [selectedTournament]);

  // Filtrar partidos por tournament_id (con respaldo inteligente para partidos sin tournament_id en Clausura 2026)
  const filterMatchesForTournament = useCallback(
    (t?: Tournament): Match[] => {
      if (!t) return [];
      const isClausuraDefault =
        t.slug?.toLowerCase() === "clausura-2026" ||
        /clausura\s*2026/i.test(t.name);
      const directMatches = allMatches.filter((m) => m.tournament_id === t.id);
      if (directMatches.length > 0) {
        if (isClausuraDefault && tournaments.length <= 1) {
          const untagged = allMatches.filter((m) => !m.tournament_id);
          return [...directMatches, ...untagged];
        }
        return directMatches;
      }
      if (isClausuraDefault && allMatches.every((m) => !m.tournament_id)) {
        return allMatches;
      }
      return [];
    },
    [allMatches, tournaments.length],
  );

  const tournamentMatches = useMemo(
    () => filterMatchesForTournament(selectedTournament),
    [filterMatchesForTournament, selectedTournament],
  );

  const compareMatches = useMemo(
    () => filterMatchesForTournament(compareTournament),
    [filterMatchesForTournament, compareTournament],
  );

  const metrics = useMemo(
    () => computeTournamentMetrics(tournamentMatches, allTeams),
    [tournamentMatches, allTeams],
  );

  const compareMetrics = useMemo(
    () =>
      compareTournament
        ? computeTournamentMetrics(compareMatches, allTeams)
        : null,
    [compareTournament, compareMatches, allTeams],
  );

  const podiums = useMemo(
    () => computeCategoryPodiums(tournamentMatches, allTeams),
    [tournamentMatches, allTeams],
  );

  // Datos para el gráfico Recharts de Categorías (Sección 1)
  const categoryChartData = useMemo(() => {
    return metrics.byCategory.map((cat, index) => {
      const compCat = compareMetrics?.byCategory[index];
      return {
        name: cat.shortLabel,
        played: cat.played,
        closePlayed: cat.closePlayed,
        comparePlayed: compCat?.played ?? 0,
        avgPoints: cat.avgPoints,
        avgDiff: cat.avgDiff,
        closePct: cat.closePct,
      };
    });
  }, [metrics, compareMetrics]);

  // Datos combinados de Recintos para Sección 2 (une venues con partidos jugados y registros de tournament_venues)
  const venueRows = useMemo(() => {
    const venueIdsSet = new Set<string>();
    for (const v of allVenues) venueIdsSet.add(v.id);
    for (const tv of tournamentVenues) venueIdsSet.add(tv.venue_id);
    for (const m of tournamentMatches) {
      if (m.venue_id) venueIdsSet.add(m.venue_id);
    }

    return Array.from(venueIdsSet)
      .map((vId) => {
        const tvRow = tournamentVenues.find((r) => r.venue_id === vId);
        const venueObj =
          allVenues.find((v) => v.id === vId) || tvRow?.venues || undefined;
        const vMatches = tournamentMatches.filter((m) => m.venue_id === vId);
        const playedCount = vMatches.filter(hasValidFinishedScore).length;
        const pendingCount = Math.max(0, vMatches.length - playedCount);
        const { rating, cleanNotes } = extractRatingAndNotes(tvRow);

        return {
          venueId: vId,
          tvRow,
          name: venueObj?.name || "Recinto sin nombre",
          shortName:
            (venueObj?.name || "Recinto")
              .replace(/^Gimnasio\s+/i, "Gim. ")
              .replace(/^Polideportivo\s+/i, "Poli. ")
              .slice(0, 22),
          city: venueObj?.city || "S/D",
          address: venueObj?.address || "",
          played: playedCount,
          pending: pendingCount,
          totalScheduled: vMatches.length,
          rating,
          cleanNotes,
          improvementsNeeded: tvRow?.improvements_needed ?? "",
        };
      })
      .sort((a, b) =>
        b.played !== a.played
          ? b.played - a.played
          : b.totalScheduled - a.totalScheduled,
      );
  }, [allVenues, tournamentVenues, tournamentMatches]);

  // Seleccionar automáticamente el primer recinto con actividad y cargar sus notas
  useEffect(() => {
    if (venueRows.length === 0) {
      setSelectedVenueId("");
      return;
    }
    if (!selectedVenueId || !venueRows.some((v) => v.venueId === selectedVenueId)) {
      setSelectedVenueId(venueRows[0].venueId);
    }
  }, [venueRows, selectedVenueId]);

  const activeVenueRow = useMemo(
    () => venueRows.find((v) => v.venueId === selectedVenueId),
    [venueRows, selectedVenueId],
  );

  useEffect(() => {
    if (!activeVenueRow) {
      setVenueRating(0);
      setVenueNotes("");
      setVenueImprovements("");
      return;
    }
    setVenueRating(activeVenueRow.rating);
    setVenueNotes(activeVenueRow.cleanNotes);
    setVenueImprovements(activeVenueRow.improvementsNeeded);
  }, [activeVenueRow]);

  // Guardar evaluación de recinto en tournament_venues
  const handleSaveVenueEvaluation = async () => {
    if (!selectedTournamentId || !activeVenueRow) return;
    setSavingVenue(true);
    try {
      const encodedNotes = encodeNotesWithRating(venueRating, venueNotes);
      const basePayload = {
        tournament_id: selectedTournamentId,
        venue_id: activeVenueRow.venueId,
        matches_hosted: activeVenueRow.played,
        notes: venueNotes.trim() || null,
        improvements_needed: venueImprovements.trim() || null,
      };

      const tryWithRatingColumn = {
        ...basePayload,
        rating: venueRating >= 1 ? venueRating : null,
      };

      const fallbackWithoutRatingColumn = {
        ...basePayload,
        notes: encodedNotes || null,
      };

      if (activeVenueRow.tvRow?.id) {
        let { data, error } = await supabase
          .from("tournament_venues")
          .update(tryWithRatingColumn)
          .eq("id", activeVenueRow.tvRow.id)
          .select("*, venues(*)")
          .single();

        if (error && /rating/i.test(error.message)) {
          ({ data, error } = await supabase
            .from("tournament_venues")
            .update(fallbackWithoutRatingColumn)
            .eq("id", activeVenueRow.tvRow.id)
            .select("*, venues(*)")
            .single());
        }

        if (error) throw error;
        if (data) {
          setTournamentVenues((prev) =>
            prev.map((item) =>
              item.id === activeVenueRow.tvRow!.id
                ? (data as TournamentVenue)
                : item,
            ),
          );
        }
      } else {
        let { data, error } = await supabase
          .from("tournament_venues")
          .insert([tryWithRatingColumn])
          .select("*, venues(*)")
          .single();

        if (error && /rating/i.test(error.message)) {
          ({ data, error } = await supabase
            .from("tournament_venues")
            .insert([fallbackWithoutRatingColumn])
            .select("*, venues(*)")
            .single());
        }

        if (error) throw error;
        if (data) {
          setTournamentVenues((prev) => [...prev, data as TournamentVenue]);
        }
      }

      toast.success(
        `Evaluación de ${activeVenueRow.name} guardada en tournament_venues.`,
      );
    } catch (err: any) {
      console.error("Error guardando evaluación de recinto:", err);
      toast.error(
        "No se pudo guardar el recinto: " + (err?.message ?? "intenta de nuevo"),
      );
    } finally {
      setSavingVenue(false);
    }
  };

  // Resolver logo visual del sponsor combinando BD y assets locales conocidos
  const resolveSponsorVisual = useCallback((sp?: Sponsor | null) => {
    if (!sp) return { name: "Sponsor", logoUrl: undefined };
    const matchedLocal = catalogFallbackSponsors.find(
      (c) => c.name.toLowerCase() === sp.name.toLowerCase(),
    );
    return {
      name: sp.name,
      logoUrl: sp.logo_url || matchedLocal?.logo_url,
    };
  }, []);

  // Guardar fila editada en tournament_sponsors
  const handleSaveSponsorRow = async (row: TournamentSponsor) => {
    const draft = sponsorDrafts[row.id];
    if (!draft) return;
    setSavingSponsorId(row.id);

    try {
      const existingUsesEnglish =
        row.status &&
        ["confirmed", "pending", "not_renewed"].includes(
          row.status.toLowerCase(),
        );
      const primaryStatusValue = existingUsesEnglish
        ? statusToEnglishCode(draft.status)
        : draft.status;
      const altStatusValue = existingUsesEnglish
        ? draft.status
        : statusToEnglishCode(draft.status);

      let { data, error } = await supabase
        .from("tournament_sponsors")
        .update({
          tier: draft.tier.trim() || null,
          contribution_notes: draft.contribution_notes.trim() || null,
          status: primaryStatusValue,
          evaluation_notes: draft.evaluation_notes.trim() || null,
        })
        .eq("id", row.id)
        .select("*, sponsors(*)")
        .single();

      // Reintento automático si existe un CHECK constraint con el idioma alternativo
      if (
        error &&
        (error.code === "23514" || /status|check/i.test(error.message))
      ) {
        ({ data, error } = await supabase
          .from("tournament_sponsors")
          .update({
            tier: draft.tier.trim() || null,
            contribution_notes: draft.contribution_notes.trim() || null,
            status: altStatusValue,
            evaluation_notes: draft.evaluation_notes.trim() || null,
          })
          .eq("id", row.id)
          .select("*, sponsors(*)")
          .single());
      }

      if (error) throw error;
      if (data) {
        setTournamentSponsors((prev) =>
          prev.map((item) =>
            item.id === row.id ? (data as TournamentSponsor) : item,
          ),
        );
      }

      toast.success(
        `Sponsor ${row.sponsors?.name ?? ""} actualizado correctamente.`,
      );
    } catch (err: any) {
      console.error("Error actualizando tournament_sponsors:", err);
      toast.error(
        "No se pudo guardar el sponsor: " + (err?.message ?? "intenta de nuevo"),
      );
    } finally {
      setSavingSponsorId(null);
    }
  };

  // Vincular sponsor existente o nuevo al torneo actual
  const handleAddTournamentSponsor = async () => {
    if (!selectedTournamentId) return;
    setAddingSponsor(true);
    try {
      let targetSponsorId = newSponsorCatalogId;

      if (!targetSponsorId || targetSponsorId === "__new__") {
        const cleanName = newSponsorCustomName.trim();
        if (!cleanName) {
          toast.error("Ingresa el nombre del nuevo sponsor.");
          setAddingSponsor(false);
          return;
        }
        const { data: createdSp, error: createSpErr } = await supabase
          .from("sponsors")
          .insert([{ name: cleanName, tier: newSponsorTier }])
          .select()
          .single();

        if (createSpErr) throw createSpErr;
        targetSponsorId = createdSp.id;
        setDbSponsors((prev) => [...prev, createdSp as Sponsor]);
      }

      const usesEnglish = tournamentSponsors.some(
        (r) =>
          r.status &&
          ["confirmed", "pending", "not_renewed"].includes(
            r.status.toLowerCase(),
          ),
      );

      const primaryStatus = usesEnglish
        ? statusToEnglishCode(newSponsorStatus)
        : newSponsorStatus;
      const altStatus = usesEnglish
        ? newSponsorStatus
        : statusToEnglishCode(newSponsorStatus);

      let { data, error } = await supabase
        .from("tournament_sponsors")
        .insert([
          {
            tournament_id: selectedTournamentId,
            sponsor_id: targetSponsorId,
            tier: newSponsorTier,
            contribution_notes: newSponsorContribution.trim() || null,
            status: primaryStatus,
          },
        ])
        .select("*, sponsors(*)")
        .single();

      if (
        error &&
        (error.code === "23514" || /status|check/i.test(error.message))
      ) {
        ({ data, error } = await supabase
          .from("tournament_sponsors")
          .insert([
            {
              tournament_id: selectedTournamentId,
              sponsor_id: targetSponsorId,
              tier: newSponsorTier,
              contribution_notes: newSponsorContribution.trim() || null,
              status: altStatus,
            },
          ])
          .select("*, sponsors(*)")
          .single());
      }

      if (error) throw error;
      if (data) {
        const added = data as TournamentSponsor;
        setTournamentSponsors((prev) => [...prev, added]);
        setSponsorDrafts((prev) => ({
          ...prev,
          [added.id]: {
            tier: added.tier || "plata",
            contribution_notes: added.contribution_notes || "",
            status: normalizeSponsorStatus(added.status),
            evaluation_notes: added.evaluation_notes || "",
          },
        }));
      }

      toast.success("Sponsor vinculado al torneo correctamente.");
      setAddSponsorOpen(false);
      setNewSponsorCatalogId("");
      setNewSponsorCustomName("");
      setNewSponsorContribution("");
    } catch (err: any) {
      console.error("Error vinculando sponsor:", err);
      toast.error(
        "No se pudo vincular el sponsor: " +
          (err?.message ?? "intenta de nuevo"),
      );
    } finally {
      setAddingSponsor(false);
    }
  };

  // Guardar Balance y Retrospectiva en tournaments
  const handleSaveRetrospective = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTournamentId) return;
    setSavingRetrospective(true);
    try {
      const payload = {
        summary: summaryDraft.trim() || null,
        achievements: achievementsDraft.trim() || null,
        improvement_areas: improvementsDraft.trim() || null,
      };

      const { data, error } = await supabase
        .from("tournaments")
        .update(payload)
        .eq("id", selectedTournamentId)
        .select()
        .single();

      if (error) throw error;
      if (data) {
        setTournaments((prev) =>
          prev.map((t) =>
            t.id === selectedTournamentId ? (data as Tournament) : t,
          ),
        );
      }

      toast.success("Balance y retrospectiva guardados en tournaments.");
      setRetrospectiveSaved(true);
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
      savedTimerRef.current = window.setTimeout(() => {
        setRetrospectiveSaved(false);
        savedTimerRef.current = null;
      }, 2400);
    } catch (err: any) {
      console.error("Error guardando retrospectiva:", err);
      toast.error(
        "No se pudo guardar el balance: " + (err?.message ?? "intenta de nuevo"),
      );
    } finally {
      setSavingRetrospective(false);
    }
  };

  // Crear nueva edición en tournaments (ej. Apertura 2027)
  const handleCreateTournament = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newTournamentName.trim();
    if (!cleanName) return;
    setCreatingTournament(true);
    try {
      const slug = cleanName
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "");

      const { data, error } = await supabase
        .from("tournaments")
        .insert([
          {
            name: cleanName,
            slug,
            season: newTournamentSeason.trim() || null,
            status: "planned",
            start_date: newTournamentStart || null,
            end_date: newTournamentEnd || null,
          },
        ])
        .select()
        .single();

      if (error) throw error;
      if (data) {
        const created = data as Tournament;
        setTournaments((prev) => [created, ...prev]);
        setSelectedTournamentId(created.id);
        toast.success(`Edición "${created.name}" creada correctamente.`);
        setNewTournamentOpen(false);
        setNewTournamentName("");
      }
    } catch (err: any) {
      console.error("Error creando torneo:", err);
      toast.error(
        "No se pudo crear la edición: " + (err?.message ?? "intenta de nuevo"),
      );
    } finally {
      setCreatingTournament(false);
    }
  };

  const retrospectiveDirty =
    summaryDraft !== (selectedTournament?.summary ?? "") ||
    achievementsDraft !== (selectedTournament?.achievements ?? "") ||
    improvementsDraft !== (selectedTournament?.improvement_areas ?? "");

  const unlinkedCatalogSponsors = useMemo(() => {
    const linkedIds = new Set(tournamentSponsors.map((ts) => ts.sponsor_id));
    return dbSponsors.filter((s) => !linkedIds.has(s.id));
  }, [dbSponsors, tournamentSponsors]);

  if (loading) {
    return (
      <Card className="flex min-h-[320px] flex-col items-center justify-center gap-3 p-8 text-muted-foreground">
        <Loader2 className="h-7 w-7 animate-spin text-primary" />
        <p className="text-sm font-semibold">
          Cargando archivo histórico de torneos LIFOBA...
        </p>
      </Card>
    );
  }

  if (tournaments.length === 0) {
    return (
      <Card className="space-y-4 p-8 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
          <Trophy className="h-6 w-6" />
        </div>
        <div className="space-y-1">
          <h2 className="text-lg font-black uppercase tracking-tight">
            Aún no hay ediciones registradas en `tournaments`
          </h2>
          <p className="mx-auto max-w-md text-xs text-muted-foreground">
            Registra la edición actual (ej. Clausura 2026) para habilitar las
            métricas históricas, evaluación de recintos, seguimiento de sponsors
            y retrospectiva ejecutiva.
          </p>
        </div>
        <div className="flex justify-center gap-2">
          <Button
            onClick={() => {
              setNewTournamentName("Clausura 2026");
              setNewTournamentSeason("2026");
              setNewTournamentOpen(true);
            }}
          >
            <Plus className="mr-1.5 h-4 w-4" /> Registrar Clausura 2026
          </Button>
          <Button variant="outline" onClick={loadTournamentsAndCatalog}>
            <RefreshCw className="mr-1.5 h-4 w-4" /> Reintentar
          </Button>
        </div>
      </Card>
    );
  }

  const renderDeltaBadge = (
    current: number,
    compared: number | undefined,
    suffix = "",
  ) => {
    if (compared === undefined || compareMetrics === null) return null;
    const diff = Number((current - compared).toFixed(1));
    if (diff === 0) {
      return (
        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-bold text-muted-foreground">
          = 0{suffix}
        </span>
      );
    }
    const positive = diff > 0;
    return (
      <span
        className={cn(
          "rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums",
          positive
            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
            : "bg-amber-500/15 text-amber-700 dark:text-amber-300",
        )}
      >
        {positive ? `+${diff}` : diff}
        {suffix} vs {compareTournament?.name}
      </span>
    );
  };

  return (
    <div className="space-y-8 pb-8">
      {/* =====================================================================
          BARRA SUPERIOR: SELECTOR MULTI-TORNEO Y COMPARACIÓN DE EDICIONES
          ===================================================================== */}
      <Card className="border-primary/25 bg-gradient-to-r from-card via-card to-primary/5 p-4 sm:p-5">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 text-[10px] font-black uppercase tracking-widest text-primary">
              <BarChart3 className="h-3 w-3" />
              Memoria Institucional · Uso Interno Admin
            </div>
            <h2 className="text-xl font-black uppercase tracking-tight sm:text-2xl">
              Dashboard Histórico de Torneos
            </h2>
            <p className="text-xs text-muted-foreground">
              Inteligencia deportiva, auditoría de recintos, evaluación de
              sponsors y retrospectiva oficial por edición.
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
            {/* Selector Torneo Principal */}
            <div className="min-w-[210px] space-y-1">
              <Label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Edición Analizada
              </Label>
              <Select
                value={selectedTournamentId}
                onValueChange={(val) => {
                  setSelectedTournamentId(val);
                  if (val === compareTournamentId) {
                    setCompareTournamentId("none");
                  }
                }}
              >
                <SelectTrigger className="h-9 bg-background font-bold">
                  <SelectValue placeholder="Seleccionar torneo" />
                </SelectTrigger>
                <SelectContent>
                  {tournaments.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                      {t.season && !t.name.includes(t.season)
                        ? ` (${t.season})`
                        : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Selector Comparación con Futuras Ediciones */}
            <div className="min-w-[200px] space-y-1">
              <Label className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                <GitCompare className="h-3 w-3 text-primary" />
                Comparar con
              </Label>
              <Select
                value={compareTournamentId}
                onValueChange={setCompareTournamentId}
                disabled={tournaments.length < 2}
              >
                <SelectTrigger className="h-9 bg-background text-xs">
                  <SelectValue
                    placeholder={
                      tournaments.length < 2
                        ? "1 edición registrada"
                        : "Sin comparación"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Sin comparación</SelectItem>
                  {tournaments
                    .filter((t) => t.id !== selectedTournamentId)
                    .map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        {t.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9"
                onClick={() => setNewTournamentOpen(true)}
              >
                <Plus className="mr-1.5 h-3.5 w-3.5" /> Nueva Edición
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-9 w-9"
                title="Recargar datos del torneo"
                onClick={() => {
                  loadTournamentsAndCatalog();
                  if (selectedTournamentId) {
                    loadTournamentDetails(selectedTournamentId);
                  }
                }}
              >
                <RefreshCw className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>

        {selectedTournament && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/50 pt-3 text-xs text-muted-foreground">
            <Badge variant="secondary" className="uppercase">
              Estado: {selectedTournament.status || " Oficial"}
            </Badge>
            {(selectedTournament.start_date || selectedTournament.end_date) && (
              <span className="inline-flex items-center gap-1">
                <Calendar className="h-3.5 w-3.5 text-primary" />
                {selectedTournament.start_date || "Inicio S/D"} →{" "}
                {selectedTournament.end_date || "Cierre S/D"}
              </span>
            )}
            <span className="ml-auto font-mono text-[11px] opacity-75">
              {tournamentMatches.length} partidos vinculados a esta edición
            </span>
          </div>
        )}
      </Card>

      <div
        key={`${selectedTournamentId}-${compareTournamentId}`}
        className="hist-stage-enter space-y-8"
      >
      {/* =====================================================================
          SECCIÓN 1 — RESUMEN EJECUTIVO, KPIs, PODIOS Y COMPETITIVIDAD
          ===================================================================== */}
      <section className="space-y-5">
        <div className="flex flex-col justify-between gap-1 border-b border-border/60 pb-2.5 sm:flex-row sm:items-end">
          <div>
            <h3 className="text-base font-black uppercase tracking-wide sm:text-lg">
              1. Resumen y Competitividad · {selectedTournament?.name}
            </h3>
            <p className="text-xs text-muted-foreground">
              Volumen competitivo, paridad de marcadores y cuadro de honor en
              las tres categorías formativas.
            </p>
          </div>
        </div>

        {/* Tarjetas de KPIs con entrada escalonada */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Card
            style={{ "--stagger-index": 0 } as CSSProperties}
            className="hist-kpi-item flex flex-col justify-between p-4 transition-[transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-md"
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <span>Partidos Jugados</span>
              <Activity className="h-4 w-4 text-primary" />
            </div>
            <div className="my-2 flex items-baseline gap-2">
              <AnimatedNumber
                value={metrics.finishedMatchesCount}
                className="font-display text-3xl font-black"
              />
              <span className="text-xs text-muted-foreground tabular-nums">
                / {metrics.totalMatches} prog.
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
              <span>3 categorías oficiales</span>
              {renderDeltaBadge(
                metrics.finishedMatchesCount,
                compareMetrics?.finishedMatchesCount,
              )}
            </div>
          </Card>

          <Card
            style={{ "--stagger-index": 1 } as CSSProperties}
            className="hist-kpi-item flex flex-col justify-between p-4 transition-[transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-md"
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <span>Clubes / Planteles</span>
              <Shield className="h-4 w-4 text-primary" />
            </div>
            <div className="my-2 flex items-baseline gap-2">
              <AnimatedNumber
                value={metrics.uniqueClubsCount}
                className="font-display text-3xl font-black"
              />
              <span className="text-xs text-muted-foreground tabular-nums">
                clubes · {metrics.participatingTeamsCount} planteles
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
              <span>U13 · U15 · U18 Varones</span>
              {renderDeltaBadge(
                metrics.participatingTeamsCount,
                compareMetrics?.participatingTeamsCount,
              )}
            </div>
          </Card>

          <Card
            style={{ "--stagger-index": 2 } as CSSProperties}
            className="hist-kpi-item flex flex-col justify-between p-4 transition-[transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-md"
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <span>Puntos Totales</span>
              <Flame className="h-4 w-4 text-primary" />
            </div>
            <div className="my-2">
              <AnimatedNumber
                value={metrics.totalPoints}
                locale
                className="font-display text-3xl font-black"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
              <span>Acumulado oficial</span>
              {renderDeltaBadge(
                metrics.totalPoints,
                compareMetrics?.totalPoints,
                " pts",
              )}
            </div>
          </Card>

          <Card
            style={{ "--stagger-index": 3 } as CSSProperties}
            className="hist-kpi-item flex flex-col justify-between p-4 transition-[transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-md"
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <span>Prom. Pts / Partido</span>
              <BarChart3 className="h-4 w-4 text-primary" />
            </div>
            <div className="my-2 flex items-baseline gap-1.5">
              <AnimatedNumber
                value={metrics.avgPointsPerMatch}
                decimals={1}
                className="font-display text-3xl font-black"
              />
              <span className="text-xs text-muted-foreground">pts</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
              <span>
                ~{(metrics.avgPointsPerMatch / 2).toFixed(1)} pts por equipo
              </span>
              {renderDeltaBadge(
                metrics.avgPointsPerMatch,
                compareMetrics?.avgPointsPerMatch,
              )}
            </div>
          </Card>

          <Card
            style={{ "--stagger-index": 4 } as CSSProperties}
            className="hist-kpi-item flex flex-col justify-between border-primary/25 bg-primary/[0.03] p-4 transition-[transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-md"
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-primary">
              <span>Partidos Cerrados</span>
              <Target className="h-4 w-4 text-primary" />
            </div>
            <div className="my-2 flex items-baseline gap-2">
              <span className="inline-flex items-baseline font-display text-3xl font-black text-primary">
                <AnimatedNumber value={metrics.closeMatchesPct} decimals={1} />
                <span>%</span>
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                ({metrics.closeMatchesCount}/{metrics.finishedMatchesCount})
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
              <span>Diferencia ≤ 10 puntos</span>
              {renderDeltaBadge(
                metrics.closeMatchesPct,
                compareMetrics?.closeMatchesPct,
                "%",
              )}
            </div>
          </Card>
        </div>

        {/* Podio Oficial por Categoría + Gráfico Comparativo Recharts */}
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Podio por Categoría (7 cols) */}
          <Card className="space-y-4 p-4 sm:p-5 xl:col-span-7">
            <div className="flex items-center justify-between border-b border-border/50 pb-3">
              <div>
                <h4 className="text-sm font-black uppercase tracking-wide">
                  Podio Oficial por Categoría
                </h4>
                <p className="text-xs text-muted-foreground">
                  Campeón, subcampeón y tercer lugar definidos en cancha.
                </p>
              </div>
              <Trophy className="h-4 w-4 text-amber-500" />
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {podiums.map((pod) => (
                <div
                  key={pod.category}
                  className="flex flex-col justify-between rounded-xl border border-border/70 bg-muted/25 p-3.5 transition-[transform,box-shadow,border-color] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md"
                >
                  <div className="mb-3 flex items-center justify-between gap-2 border-b border-border/50 pb-2">
                    <span className="font-display text-xs font-black uppercase tracking-wider text-primary">
                      {pod.label}
                    </span>
                    <Badge
                      variant="outline"
                      className="px-1.5 py-0 text-[10px]"
                    >
                      {pod.isOfficialFinal ? "Oficial" : "Tabla Reg."}
                    </Badge>
                  </div>

                  <div className="space-y-2.5">
                    {/* 1° Oro */}
                    <div className="group/gold flex items-center gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2 transition-[transform,box-shadow,background-color] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-[0_6px_18px_-6px_rgba(245,158,11,0.38)]">
                      {pod.first ? (
                        <>
                          <TeamLogo
                            team={pod.first.team}
                            size={28}
                            className="transition-transform duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] group-hover/gold:scale-105"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[10px] font-black uppercase tracking-wider text-amber-700 dark:text-amber-300">
                              🥇 1º · Campeón
                            </div>
                            <div className="truncate text-xs font-black">
                              {pod.first.team.name}
                            </div>
                            {pod.first.scoreLabel && (
                              <div className="truncate text-[10px] text-muted-foreground tabular-nums">
                                {pod.first.scoreLabel}
                              </div>
                            )}
                          </div>
                        </>
                      ) : (
                        <span className="text-xs italic text-muted-foreground">
                          🥇 1º Lugar por definir
                        </span>
                      )}
                    </div>

                    {/* 2° Plata */}
                    <div className="group/silver flex items-center gap-2.5 rounded-lg border border-border/70 bg-background/70 p-2 transition-[transform,box-shadow,background-color] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-[0_6px_18px_-6px_rgba(148,163,184,0.38)]">
                      {pod.second ? (
                        <>
                          <TeamLogo
                            team={pod.second.team}
                            size={26}
                            className="transition-transform duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] group-hover/silver:scale-105"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                              🥈 2º · Subcampeón
                            </div>
                            <div className="truncate text-xs font-bold">
                              {pod.second.team.name}
                            </div>
                          </div>
                        </>
                      ) : (
                        <span className="text-xs italic text-muted-foreground">
                          🥈 2º Lugar por definir
                        </span>
                      )}
                    </div>

                    {/* 3° Bronce */}
                    <div className="group/bronze flex items-center gap-2.5 rounded-lg border border-amber-700/25 bg-amber-600/5 p-2 transition-[transform,box-shadow,background-color] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-[0_6px_18px_-6px_rgba(217,119,6,0.32)]">
                      {pod.third ? (
                        <>
                          <TeamLogo
                            team={pod.third.team}
                            size={26}
                            className="transition-transform duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] group-hover/bronze:scale-105"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-orange-300">
                              🥉 3º · Podio
                            </div>
                            <div className="truncate text-xs font-bold">
                              {pod.third.team.name}
                            </div>
                            {pod.third.scoreLabel && (
                              <div className="truncate text-[10px] text-muted-foreground tabular-nums">
                                {pod.third.scoreLabel}
                              </div>
                            )}
                          </div>
                        </>
                      ) : (
                        <span className="text-xs italic text-muted-foreground">
                          🥉 3º Lugar por definir
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {/* Gráfico Recharts de Volumen y Competitividad por Categoría (5 cols) */}
          <Card className="flex flex-col justify-between p-4 sm:p-5 xl:col-span-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-3">
              <div>
                <h4 className="text-sm font-black uppercase tracking-wide">
                  Comparativa por Categoría
                </h4>
                <p className="text-xs text-muted-foreground">
                  {chartMode === "volume"
                    ? "Partidos disputados vs encuentros cerrados (≤ 10 pts)"
                    : "Promedio de puntos anotados vs margen promedio"}
                </p>
              </div>

              <div className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setChartMode("volume")}
                  className={cn(
                    "press-scale rounded-md px-2.5 py-1 text-[11px] font-bold transition-[background-color,color,transform] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
                    chartMode === "volume"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Volumen
                </button>
                <button
                  type="button"
                  onClick={() => setChartMode("scoring")}
                  className={cn(
                    "press-scale rounded-md px-2.5 py-1 text-[11px] font-bold transition-[background-color,color,transform] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
                    chartMode === "scoring"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Puntaje
                </button>
              </div>
            </div>

            <div key={`${chartMode}-${compareTournamentId}`} className="hist-panel-swap">
              <ChartContainer
                config={categoryChartConfig}
                className="aspect-auto h-[240px] w-full"
              >
                {chartMode === "volume" ? (
                  <BarChart
                    data={categoryChartData}
                    margin={{ top: 8, right: 12, left: -12, bottom: 0 }}
                  >
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="name"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                    />
                    <YAxis
                      allowDecimals={false}
                      tickLine={false}
                      axisLine={false}
                    />
                    <ChartTooltip content={<ChartTooltipContent />} />
                    <Legend wrapperStyle={{ fontSize: "11px" }} />
                    <Bar
                      dataKey="played"
                      name="Partidos Jugados"
                      fill="var(--color-played)"
                      radius={[6, 6, 0, 0]}
                      isAnimationActive={!reducedMotion}
                      animationDuration={350}
                      animationEasing="ease-out"
                    />
                    <Bar
                      dataKey="closePlayed"
                      name="Cerrados (≤ 10 pts)"
                      fill="var(--color-closePlayed)"
                      radius={[6, 6, 0, 0]}
                      isAnimationActive={!reducedMotion}
                      animationDuration={350}
                      animationEasing="ease-out"
                    />
                    {compareMetrics && (
                      <Bar
                        dataKey="comparePlayed"
                        name={`Jugados (${compareTournament?.name})`}
                        fill="var(--color-comparePlayed)"
                        radius={[6, 6, 0, 0]}
                        isAnimationActive={!reducedMotion}
                        animationDuration={350}
                        animationEasing="ease-out"
                      />
                    )}
                  </BarChart>
                ) : (
                  <BarChart
                    data={categoryChartData}
                    margin={{ top: 8, right: 12, left: -12, bottom: 0 }}
                  >
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="name"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                    />
                    <YAxis tickLine={false} axisLine={false} />
                    <ChartTooltip content={<ChartTooltipContent />} />
                    <Legend wrapperStyle={{ fontSize: "11px" }} />
                    <Bar
                      dataKey="avgPoints"
                      name="Prom. Pts / Partido"
                      fill="var(--color-avgPoints)"
                      radius={[6, 6, 0, 0]}
                      isAnimationActive={!reducedMotion}
                      animationDuration={350}
                      animationEasing="ease-out"
                    />
                    <Bar
                      dataKey="avgDiff"
                      name="Margen Promedio"
                      fill="var(--color-avgDiff)"
                      radius={[6, 6, 0, 0]}
                      isAnimationActive={!reducedMotion}
                      animationDuration={350}
                      animationEasing="ease-out"
                    />
                  </BarChart>
                )}
              </ChartContainer>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2 border-t border-border/50 pt-3 text-center">
              {metrics.byCategory.map((c) => (
                <div key={c.category} className="rounded-lg bg-muted/30 p-2">
                  <div className="text-[10px] font-bold uppercase text-muted-foreground">
                    {c.shortLabel} · Paridad
                  </div>
                  <div className="font-mono text-xs font-black tabular-nums text-foreground">
                    {c.closePct}% cerrados
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </section>

      {/* =====================================================================
          SECCIÓN 2 — RECINTOS (TABLA + GRÁFICO + PANEL EDITABLE tournament_venues)
          ===================================================================== */}
      <section className="space-y-4">
        <div className="flex flex-col justify-between gap-1 border-b border-border/60 pb-2.5 sm:flex-row sm:items-end">
          <div>
            <h3 className="text-base font-black uppercase tracking-wide sm:text-lg">
              2. Auditoría de Recintos y Sedes
            </h3>
            <p className="text-xs text-muted-foreground">
              Distribución de carga por gimnasio y bitácora técnica guardada en{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-[11px]">
                tournament_venues
              </code>
              .
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Izquierda: Gráfico de Barras + Tabla de Sedes (7 cols) */}
          <Card className="space-y-5 p-4 sm:p-5 lg:col-span-7">
            <div>
              <h4 className="text-sm font-black uppercase tracking-wide">
                Partidos Disputados por Recinto
              </h4>
              <p className="text-xs text-muted-foreground">
                Haz clic en una fila para editar su calificación, notas
                logísticas y mejoras requeridas.
              </p>
            </div>

            {venueRows.length > 0 ? (
              <>
                <ChartContainer
                  config={venueChartConfig}
                  className="aspect-auto h-[210px] w-full"
                >
                  <BarChart
                    data={venueRows}
                    margin={{ top: 6, right: 12, left: -12, bottom: 4 }}
                  >
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="shortName"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                      interval={0}
                      tick={{ fontSize: 11 }}
                    />
                    <YAxis
                      allowDecimals={false}
                      tickLine={false}
                      axisLine={false}
                    />
                    <ChartTooltip content={<ChartTooltipContent />} />
                    <Bar
                      dataKey="played"
                      name="Partidos Jugados"
                      stackId="a"
                      fill="var(--color-played)"
                      radius={[6, 6, 0, 0]}
                      isAnimationActive={!reducedMotion}
                      animationDuration={350}
                      animationEasing="ease-out"
                    />
                    <Bar
                      dataKey="pending"
                      name="Pendientes"
                      stackId="a"
                      fill="var(--color-pending)"
                      radius={[6, 6, 0, 0]}
                      isAnimationActive={!reducedMotion}
                      animationDuration={350}
                      animationEasing="ease-out"
                    />
                  </BarChart>
                </ChartContainer>

                <div className="overflow-hidden rounded-xl border">
                  <Table>
                    <TableHeader className="bg-muted/40">
                      <TableRow>
                        <TableHead>Recinto / Comuna</TableHead>
                        <TableHead className="text-center">Jugados</TableHead>
                        <TableHead className="text-center">
                          Calificación
                        </TableHead>
                        <TableHead className="text-right">Estado</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {venueRows.map((v) => {
                        const isSelected = v.venueId === selectedVenueId;
                        return (
                          <TableRow
                            key={v.venueId}
                            data-state={isSelected ? "selected" : undefined}
                            onClick={() => setSelectedVenueId(v.venueId)}
                            className="cursor-pointer transition-colors duration-[var(--duration-quick)] hover:bg-primary/8 data-[state=selected]:bg-primary/12"
                          >
                            <TableCell>
                              <div className="font-bold">{v.name}</div>
                              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                                <MapPin className="h-3 w-3 text-primary" />
                                {v.city}
                              </div>
                            </TableCell>
                            <TableCell className="text-center font-mono font-black tabular-nums">
                              {v.played}
                              {v.pending > 0 && (
                                <span className="ml-1 text-xs font-normal text-muted-foreground">
                                  (+{v.pending})
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="text-center">
                              {v.rating >= 1 ? (
                                <div className="inline-flex items-center gap-0.5 text-amber-500">
                                  {Array.from({ length: 5 }, (_, idx) => (
                                    <Star
                                      key={idx}
                                      className={cn(
                                        "h-3.5 w-3.5",
                                        idx < v.rating
                                          ? "fill-amber-500 text-amber-500"
                                          : "text-muted-foreground/30",
                                      )}
                                    />
                                  ))}
                                </div>
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  Sin evaluar
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              {v.tvRow ? (
                                <Badge
                                  variant="secondary"
                                  className="text-[10px]"
                                >
                                  Registrado
                                </Badge>
                              ) : (
                                <Badge
                                  variant="outline"
                                  className="text-[10px] text-muted-foreground"
                                >
                                  Pendiente
                                </Badge>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </>
            ) : (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No hay recintos asociados a este torneo todavía.
              </p>
            )}
          </Card>

          {/* Derecha: Panel Editable de Recinto Seleccionado (5 cols) */}
          <Card className="flex flex-col justify-between p-4 sm:p-5 lg:col-span-5">
            {activeVenueRow ? (
              <div key={activeVenueRow.venueId} className="hist-panel-swap space-y-4">
                <div className="flex items-start justify-between gap-2 border-b border-border/50 pb-3">
                  <div>
                    <div className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-primary">
                      <Building2 className="h-3.5 w-3.5" />
                      Ficha Técnica de Sede
                    </div>
                    <h4 className="mt-0.5 text-base font-black">
                      {activeVenueRow.name}
                    </h4>
                    <p className="text-xs text-muted-foreground">
                      {activeVenueRow.city} · {activeVenueRow.played} partidos
                      jugados en {selectedTournament?.name}
                    </p>
                  </div>
                </div>

                {/* Calificación 1-5 estrellas con micro-interacción hover */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Calificación General (1 a 5)
                  </Label>
                  <div
                    className="flex items-center gap-1.5"
                    onMouseLeave={() => setHoveredVenueRating(0)}
                  >
                    {[1, 2, 3, 4, 5].map((starValue) => {
                      const active =
                        starValue <= (hoveredVenueRating || venueRating);
                      return (
                        <button
                          key={starValue}
                          type="button"
                          onMouseEnter={() => setHoveredVenueRating(starValue)}
                          onClick={() =>
                            setVenueRating((prev) =>
                              prev === starValue ? 0 : starValue,
                            )
                          }
                          className={cn(
                            "flex h-10 w-10 items-center justify-center rounded-xl border transition-[transform,background-color,border-color,color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] hover:scale-110 active:scale-[0.96]",
                            active
                              ? "border-amber-500/50 bg-amber-500/15 text-amber-500"
                              : "border-border bg-muted/30 text-muted-foreground hover:text-foreground",
                          )}
                          title={`${starValue} de 5 estrellas`}
                        >
                          <Star
                            className={cn(
                              "h-5 w-5 transition-transform duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
                              active && "fill-amber-500 scale-105",
                            )}
                          />
                        </button>
                      );
                    })}
                    <span className="ml-2 text-xs font-bold tabular-nums text-muted-foreground">
                      {hoveredVenueRating > 0
                        ? `${hoveredVenueRating} / 5`
                        : venueRating > 0
                          ? `${venueRating} / 5`
                          : "Sin calificar"}
                    </span>
                  </div>
                </div>

                {/* Notas de infraestructura y logística */}
                <div className="space-y-1.5">
                  <Label
                    htmlFor="tv-notes"
                    className="text-xs font-bold uppercase tracking-wider text-muted-foreground"
                  >
                    Notas de Infraestructura y Logística
                  </Label>
                  <Textarea
                    id="tv-notes"
                    rows={4}
                    value={venueNotes}
                    onChange={(e) => setVenueNotes(e.target.value)}
                    placeholder="Estado del piso, tableros, marcador electrónico, camarines, accesos, iluminación y puntualidad..."
                  />
                </div>

                {/* Mejoras requeridas */}
                <div className="space-y-1.5">
                  <Label
                    htmlFor="tv-improvements"
                    className="text-xs font-bold uppercase tracking-wider text-muted-foreground"
                  >
                    Mejoras Requeridas para Próxima Edición
                  </Label>
                  <Textarea
                    id="tv-improvements"
                    rows={3}
                    value={venueImprovements}
                    onChange={(e) => setVenueImprovements(e.target.value)}
                    placeholder="Acuerdos pendientes con administración del recinto, requerimientos de mesa de control, seguridad o aforo..."
                  />
                </div>

                <Button
                  type="button"
                  onClick={handleSaveVenueEvaluation}
                  disabled={savingVenue}
                  className="w-full font-bold"
                >
                  {savingVenue ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="mr-2 h-4 w-4" />
                  )}
                  Guardar Evaluación en Recinto
                </Button>
              </div>
            ) : (
              <div className="flex h-full items-center justify-center py-12 text-center text-sm text-muted-foreground">
                Selecciona un recinto de la tabla para registrar su evaluación.
              </div>
            )}
          </Card>
        </div>
      </section>

      {/* =====================================================================
          SECCIÓN 3 — SPONSORS Y RENOVACIONES (tournament_sponsors)
          ===================================================================== */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border/60 pb-2.5">
          <div>
            <h3 className="text-base font-black uppercase tracking-wide sm:text-lg">
              3. Gestión de Sponsors y Renovaciones
            </h3>
            <p className="text-xs text-muted-foreground">
              Seguimiento comercial vinculado a{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-[11px]">
                tournament_sponsors
              </code>{" "}
              con evaluación para próximas temporadas.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setNewSponsorCatalogId(
                unlinkedCatalogSponsors[0]?.id ?? "__new__",
              );
              setAddSponsorOpen(true);
            }}
          >
            <Plus className="mr-1.5 h-3.5 w-3.5" /> Vincular Sponsor
          </Button>
        </div>

        {tournamentSponsors.length === 0 ? (
          <Card className="space-y-3 p-6 text-center">
            <Handshake className="mx-auto h-8 w-8 text-primary/80" />
            <div className="space-y-1">
              <p className="text-sm font-bold">
                No hay auspiciadores vinculados a {selectedTournament?.name} aún
              </p>
              <p className="text-xs text-muted-foreground">
                Puedes vincular los sponsors registrados en el catálogo oficial
                para evaluar su aporte y estado de renovación.
              </p>
            </div>
            <div>
              <Button
                size="sm"
                onClick={() => {
                  setNewSponsorCatalogId(
                    unlinkedCatalogSponsors[0]?.id ?? "__new__",
                  );
                  setAddSponsorOpen(true);
                }}
              >
                <Plus className="mr-1.5 h-4 w-4" /> Agregar Primer Sponsor
              </Button>
            </div>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {tournamentSponsors.map((row, idx) => {
              const draft = sponsorDrafts[row.id] ?? {
                tier: row.tier || "plata",
                contribution_notes: row.contribution_notes || "",
                status: normalizeSponsorStatus(row.status),
                evaluation_notes: row.evaluation_notes || "",
              };
              const visual = resolveSponsorVisual(row.sponsors);
              const isWhiteSvg =
                visual.logoUrl?.includes("rigorer") ||
                visual.logoUrl?.includes("zeus");

              const statusBadgeStyle =
                draft.status === "Confirmado"
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : draft.status === "No renovado"
                    ? "border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300"
                    : "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300";

              const StatusIcon =
                draft.status === "Confirmado"
                  ? CheckCircle2
                  : draft.status === "No renovado"
                    ? XCircle
                    : Clock;

              const updateDraft = (
                patch: Partial<(typeof sponsorDrafts)[string]>,
              ) => {
                setSponsorDrafts((prev) => ({
                  ...prev,
                  [row.id]: { ...draft, ...patch },
                }));
              };

              return (
                <Card
                  key={row.id}
                  style={{ "--stagger-index": idx } as CSSProperties}
                  className="hist-sponsor-item flex flex-col justify-between p-4 transition-[transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-md sm:p-5"
                >
                  <div className="space-y-4">
                    {/* Cabecera del Sponsor */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/50 pb-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-11 w-14 shrink-0 items-center justify-center rounded-xl border bg-muted/40 p-1.5">
                          {visual.logoUrl ? (
                            <img
                              src={visual.logoUrl}
                              alt={visual.name}
                              className={cn(
                                "max-h-full max-w-full object-contain",
                                isWhiteSvg && "invert dark:invert-0",
                              )}
                            />
                          ) : (
                            <Handshake className="h-5 w-5 text-primary" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <h4 className="truncate font-display text-sm font-black uppercase tracking-wide sm:text-base">
                            {visual.name}
                          </h4>
                          <span className="text-xs font-semibold text-muted-foreground">
                            {formatTierLabel(draft.tier)}
                          </span>
                        </div>
                      </div>

                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-black uppercase tracking-wider",
                          statusBadgeStyle,
                        )}
                      >
                        <StatusIcon className="h-3.5 w-3.5" />
                        {draft.status}
                      </span>
                    </div>

                    {/* Selectores de Rol/Tier y Estado */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                          Rol / Tier en el Torneo
                        </Label>
                        <Select
                          value={draft.tier}
                          onValueChange={(v) => updateDraft({ tier: v })}
                        >
                          <SelectTrigger className="h-9">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="oro">
                              Oro · Main Sponsor
                            </SelectItem>
                            <SelectItem value="plata">
                              Plata · Partner Oficial
                            </SelectItem>
                            <SelectItem value="bronce">
                              Bronce · Colaborador
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1">
                        <Label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                          Estado de Renovación
                        </Label>
                        <Select
                          value={draft.status}
                          onValueChange={(v) =>
                            updateDraft({ status: v as SponsorRenewalStatus })
                          }
                        >
                          <SelectTrigger className="h-9">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="Confirmado">
                              Confirmado
                            </SelectItem>
                            <SelectItem value="Pendiente">Pendiente</SelectItem>
                            <SelectItem value="No renovado">
                              No renovado
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    {/* Aporte del Sponsor */}
                    <div className="space-y-1">
                      <Label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                        Aporte / Contraprestación Acordada
                      </Label>
                      <Input
                        value={draft.contribution_notes}
                        onChange={(e) =>
                          updateDraft({ contribution_notes: e.target.value })
                        }
                        placeholder="Ej: Trofeos oficiales, indumentaria MVP, aporte financiero o premios..."
                      />
                    </div>

                    {/* Evaluación para futuras renovaciones */}
                    <div className="space-y-1">
                      <Label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                        Evaluación para Futuras Renovaciones
                      </Label>
                      <Textarea
                        rows={2}
                        value={draft.evaluation_notes}
                        onChange={(e) =>
                          updateDraft({ evaluation_notes: e.target.value })
                        }
                        placeholder="Feedback de la marca, visibilidad entregada en cancha/RRSS y propuesta para la siguiente temporada..."
                      />
                    </div>
                  </div>

                  <div className="mt-4 flex justify-end border-t border-border/40 pt-3">
                    <Button
                      type="button"
                      size="sm"
                      disabled={savingSponsorId === row.id}
                      onClick={() => handleSaveSponsorRow(row)}
                      className="font-bold"
                    >
                      {savingSponsorId === row.id ? (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      Guardar Evaluación Sponsor
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* =====================================================================
          SECCIÓN 4 — BALANCE Y RETROSPECTIVA DEL TORNEO (tournaments)
          ===================================================================== */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border/60 pb-2.5">
          <div>
            <h3 className="text-base font-black uppercase tracking-wide sm:text-lg">
              4. Balance Ejecutivo y Retrospectiva · {selectedTournament?.name}
            </h3>
            <p className="text-xs text-muted-foreground">
              Cierre institucional almacenado directamente en{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-[11px]">
                tournaments
              </code>{" "}
              (<code>summary</code>, <code>achievements</code>,{" "}
              <code>improvement_areas</code>).
            </p>
          </div>
          {retrospectiveDirty && (
            <Badge
              variant="outline"
              className="hist-panel-swap border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
            >
              Cambios sin guardar
            </Badge>
          )}
        </div>

        <Card className="p-4 sm:p-6">
          <form onSubmit={handleSaveRetrospective} className="space-y-5">
            <div className="space-y-2">
              <Label
                htmlFor="retro-summary"
                className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-foreground"
              >
                <ClipboardCheck className="h-4 w-4 text-primary" />
                Resumen General de la Edición (summary)
              </Label>
              <Textarea
                id="retro-summary"
                rows={4}
                value={summaryDraft}
                onChange={(e) => {
                  setSummaryDraft(e.target.value);
                  if (retrospectiveSaved) setRetrospectiveSaved(false);
                }}
                placeholder="Síntesis ejecutiva del campeonato: nivel deportivo, asistencia de público a gimnasios, comportamiento de clubes y evaluación general..."
              />
            </div>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <div className="space-y-2">
                <Label
                  htmlFor="retro-achievements"
                  className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-400"
                >
                  <Award className="h-4 w-4" />
                  Logros e Hitos Alcanzados (achievements)
                </Label>
                <Textarea
                  id="retro-achievements"
                  rows={5}
                  value={achievementsDraft}
                  onChange={(e) => {
                    setAchievementsDraft(e.target.value);
                    if (retrospectiveSaved) setRetrospectiveSaved(false);
                  }}
                  placeholder="• Consolidación de las 3 ramas formativas (U13, U15, U18)&#10;• Digitalización en vivo y carnet digital de cancha&#10;• Nuevas alianzas comerciales y cobertura fotográfica MVP..."
                />
              </div>

              <div className="space-y-2">
                <Label
                  htmlFor="retro-improvements"
                  className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-amber-700 dark:text-amber-400"
                >
                  <Sparkles className="h-4 w-4" />
                  Áreas e Ideas de Mejora (improvement_areas)
                </Label>
                <Textarea
                  id="retro-improvements"
                  rows={5}
                  value={improvementsDraft}
                  onChange={(e) => {
                    setImprovementsDraft(e.target.value);
                    if (retrospectiveSaved) setRetrospectiveSaved(false);
                  }}
                  placeholder="• Ajustes reglamentarios o de calendario para Apertura 2027&#10;• Coordinación anticipada de disponibilidad horaria en sedes&#10;• Estadísticas individuales avanzadas o streaming..."
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-4">
              <p className="text-xs text-muted-foreground">
                Esta información es privada para la administración de LIFOBA y
                no se muestra en el portal público.
              </p>
              <Button
                type="submit"
                disabled={savingRetrospective}
                className={cn(
                  "press-scale w-full font-bold transition-[background-color,color,transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] sm:w-auto",
                  retrospectiveSaved &&
                    "bg-emerald-600 text-white hover:bg-emerald-600",
                )}
              >
                {savingRetrospective ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Guardando...
                  </>
                ) : retrospectiveSaved ? (
                  <span className="hist-saved-pop inline-flex items-center">
                    <Check className="mr-1.5 h-4 w-4" />
                    Guardado ✓
                  </span>
                ) : (
                  <>
                    <Save className="mr-2 h-4 w-4" />
                    Guardar Balance Histórico
                  </>
                )}
              </Button>
            </div>
          </form>
        </Card>
      </section>
      </div>

      {/* =====================================================================
          MODAL: VINCULAR SPONSOR A tournament_sponsors
          ===================================================================== */}
      <Dialog open={addSponsorOpen} onOpenChange={setAddSponsorOpen}>
        <DialogContent className="duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] data-[state=closed]:duration-[var(--duration-quick)] sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              Vincular Sponsor · {selectedTournament?.name}
            </DialogTitle>
            <DialogDescription>
              Selecciona un sponsor del catálogo o registra uno nuevo para esta
              edición del torneo.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <Label>Sponsor</Label>
              <Select
                value={newSponsorCatalogId || "__new__"}
                onValueChange={setNewSponsorCatalogId}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Seleccionar sponsor..." />
                </SelectTrigger>
                <SelectContent>
                  {unlinkedCatalogSponsors.map((sp) => (
                    <SelectItem key={sp.id} value={sp.id}>
                      {sp.name}
                    </SelectItem>
                  ))}
                  <SelectItem value="__new__">
                    + Crear nuevo sponsor en catálogo...
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            {(!newSponsorCatalogId || newSponsorCatalogId === "__new__") && (
              <div className="space-y-1">
                <Label>Nombre de la Marca</Label>
                <Input
                  value={newSponsorCustomName}
                  onChange={(e) => setNewSponsorCustomName(e.target.value)}
                  placeholder="Ej: Clínica Dental Obident"
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Rol / Tier</Label>
                <Select
                  value={newSponsorTier}
                  onValueChange={setNewSponsorTier}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="oro">Oro · Main Sponsor</SelectItem>
                    <SelectItem value="plata">Plata · Partner</SelectItem>
                    <SelectItem value="bronce">Bronce · Colaborador</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label>Estado</Label>
                <Select
                  value={newSponsorStatus}
                  onValueChange={(v) =>
                    setNewSponsorStatus(v as SponsorRenewalStatus)
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Confirmado">Confirmado</SelectItem>
                    <SelectItem value="Pendiente">Pendiente</SelectItem>
                    <SelectItem value="No renovado">No renovado</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1">
              <Label>Aporte en esta edición</Label>
              <Input
                value={newSponsorContribution}
                onChange={(e) => setNewSponsorContribution(e.target.value)}
                placeholder="Ej: Auspicio oficial, trofeos, premios MVP..."
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setAddSponsorOpen(false)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={addingSponsor}
              onClick={handleAddTournamentSponsor}
            >
              {addingSponsor && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              Vincular al Torneo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* =====================================================================
          MODAL: CREAR NUEVA EDICIÓN EN tournaments
          ===================================================================== */}
      <Dialog open={newTournamentOpen} onOpenChange={setNewTournamentOpen}>
        <DialogContent className="duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] data-[state=closed]:duration-[var(--duration-quick)] sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Registrar Nueva Edición de Torneo</DialogTitle>
            <DialogDescription>
              Prepara una nueva temporada en la tabla{" "}
              <code>tournaments</code> para poder comparar métricas históricas
              entre ediciones.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateTournament} className="space-y-3 py-2">
            <div className="space-y-1">
              <Label htmlFor="nt-name">Nombre de la Edición</Label>
              <Input
                id="nt-name"
                value={newTournamentName}
                onChange={(e) => setNewTournamentName(e.target.value)}
                placeholder="Ej: Apertura 2027"
                required
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="nt-season">Temporada / Año</Label>
              <Input
                id="nt-season"
                value={newTournamentSeason}
                onChange={(e) => setNewTournamentSeason(e.target.value)}
                placeholder="Ej: 2027"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="nt-start">Fecha Inicio</Label>
                <Input
                  id="nt-start"
                  type="date"
                  value={newTournamentStart}
                  onChange={(e) => setNewTournamentStart(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="nt-end">Fecha Término</Label>
                <Input
                  id="nt-end"
                  type="date"
                  value={newTournamentEnd}
                  onChange={(e) => setNewTournamentEnd(e.target.value)}
                />
              </div>
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setNewTournamentOpen(false)}
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={creatingTournament}>
                {creatingTournament && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Crear Edición
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
