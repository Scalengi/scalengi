import { useMemo, useState } from "react";
import {
  Cloud,
  Maximize2,
  MessageSquareText,
  Search,
  Users,
  X,
} from "lucide-react";
import { useI18n } from "../../../shared/i18n/public.js";
import { ViewToolbar } from "../../../shared/view-surface/public.js";

/** Neutral codes; the cloud shows them in the interface language. */
export type VerbatimSentiment = "positive" | "neutral" | "negative" | "unknown";
export type Verbatim = {
  id: string;
  text: string;
  category: string;
  team: string;
  sentiment: VerbatimSentiment;
  weight: number;
};
export type VerbatimCategory = { id: string; label: string; color: string };

type CloudShape = "cloud" | "round" | "rectangle";
type CloudWord = {
  key: string;
  label: string;
  count: number;
  score: number;
  color: string;
};
type PlacedCloudWord = CloudWord & {
  x: number;
  y: number;
  fontSize: number;
  bounds: WordBounds;
};
type WordBounds = { left: number; right: number; top: number; bottom: number };
const cloudShapes: readonly CloudShape[] = ["cloud", "round", "rectangle"];
const asCloudShape = (value: unknown): CloudShape =>
  cloudShapes.find((shape) => shape === value) ?? "cloud";
/** Common words left out of the cloud so that the useful terms stand out. */
const STOP_WORDS = [
  "avec",
  "avoir",
  "avons",
  "cette",
  "chaque",
  "comme",
  "dans",
  "elle",
  "elles",
  "entre",
  "être",
  "faire",
  "leur",
  "leurs",
  "mais",
  "même",
  "nous",
  "notre",
  "pour",
  "plus",
  "plusieurs",
  "quand",
  "sans",
  "sont",
  "tout",
  "tous",
  "très",
  "trop",
  "une",
  "vous",
  // German
  "aber",
  "alle",
  "allem",
  "allen",
  "aller",
  "alles",
  "also",
  "andere",
  "anderen",
  "auch",
  "beim",
  "bereits",
  "bleibt",
  "damit",
  "dann",
  "dass",
  "deine",
  "denn",
  "dessen",
  "diese",
  "diesem",
  "diesen",
  "dieser",
  "dieses",
  "doch",
  "durch",
  "eine",
  "einem",
  "einen",
  "einer",
  "eines",
  "einige",
  "erst",
  "etwas",
  "euch",
  "euer",
  "gegen",
  "haben",
  "hatte",
  "hier",
  "ihnen",
  "ihre",
  "ihrem",
  "ihren",
  "ihrer",
  "immer",
  "jede",
  "jedem",
  "jeden",
  "jeder",
  "jedes",
  "jetzt",
  "kann",
  "kein",
  "keine",
  "keinen",
  "können",
  "machen",
  "mehr",
  "mein",
  "meine",
  "mich",
  "muss",
  "müssen",
  "nach",
  "nicht",
  "noch",
  "oder",
  "ohne",
  "schon",
  "sehr",
  "sein",
  "seine",
  "seinen",
  "seiner",
  "sich",
  "sind",
  "sollte",
  "sollten",
  "soll",
  "über",
  "unser",
  "unsere",
  "unserem",
  "unseren",
  "unter",
  "viel",
  "viele",
  "vielen",
  "wann",
  "warum",
  "wegen",
  "weil",
  "wenn",
  "werden",
  "wird",
  "wurde",
  "wurden",
  "zwischen",
];
const MIN_WORD_LENGTH = 4;
const MAX_WORDS = 45;
const VIEW_WIDTH = 800;
const VIEW_HEIGHT = 500;

function isInsideShape(shape: CloudShape, x: number, y: number) {
  if (shape === "rectangle")
    return x >= 24 && x <= VIEW_WIDTH - 24 && y >= 24 && y <= VIEW_HEIGHT - 24;
  if (shape === "round") return (x - 400) ** 2 + (y - 250) ** 2 <= 220 ** 2;
  const inCircle = (cx: number, cy: number, radius: number) =>
    (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
  return (
    (x >= 135 && x <= 690 && y >= 255 && y <= 400) ||
    inCircle(225, 295, 118) ||
    inCircle(345, 220, 150) ||
    inCircle(495, 215, 142) ||
    inCircle(615, 285, 112)
  );
}

function wordBounds(
  label: string,
  fontSize: number,
  x: number,
  y: number,
): WordBounds {
  const halfWidth = Math.max(fontSize * 0.75, label.length * fontSize * 0.26);
  const halfHeight = fontSize * 0.54;
  return {
    left: x - halfWidth,
    right: x + halfWidth,
    top: y - halfHeight,
    bottom: y + halfHeight,
  };
}

function boundsFitShape(shape: CloudShape, bounds: WordBounds) {
  const centerX = (bounds.left + bounds.right) / 2;
  const centerY = (bounds.top + bounds.bottom) / 2;
  return [
    [bounds.left, bounds.top],
    [centerX, bounds.top],
    [bounds.right, bounds.top],
    [bounds.left, centerY],
    [centerX, centerY],
    [bounds.right, centerY],
    [bounds.left, bounds.bottom],
    [centerX, bounds.bottom],
    [bounds.right, bounds.bottom],
  ].every(([x, y]) => isInsideShape(shape, x ?? 0, y ?? 0));
}

function intersects(bounds: WordBounds, placed: PlacedCloudWord[]) {
  const gap = 3;
  return placed.some(
    (word) =>
      !(
        bounds.right + gap < word.bounds.left ||
        bounds.left - gap > word.bounds.right ||
        bounds.bottom + gap < word.bounds.top ||
        bounds.top - gap > word.bounds.bottom
      ),
  );
}

function layoutCloudWords(
  words: CloudWord[],
  maxScore: number,
  shape: CloudShape,
) {
  const candidates: Array<{ x: number; y: number }> = [];
  for (let y = 24; y <= VIEW_HEIGHT - 24; y += 10) {
    for (let x = 24; x <= VIEW_WIDTH - 24; x += 10)
      if (isInsideShape(shape, x, y)) candidates.push({ x, y });
  }
  const targets: Array<{ x: number; y: number }> = [];
  const cloudSeeds = [
    { x: 400, y: 285 },
    { x: 340, y: 215 },
    { x: 495, y: 210 },
    { x: 230, y: 295 },
    { x: 610, y: 285 },
    { x: 400, y: 125 },
    { x: 300, y: 145 },
    { x: 510, y: 120 },
    { x: 175, y: 315 },
    { x: 660, y: 310 },
    { x: 235, y: 370 },
    { x: 350, y: 382 },
    { x: 480, y: 382 },
    { x: 590, y: 365 },
  ];
  for (let index = 0; index < words.length; index += 1) {
    const seed = cloudSeeds[index];
    if (shape === "cloud" && seed) {
      targets.push(seed);
      continue;
    }
    let best = candidates[0] ?? { x: 400, y: 250 };
    let bestDistance = -1;
    for (const candidate of candidates) {
      let distance = -((candidate.x - 400) ** 2 + (candidate.y - 250) ** 2);
      if (targets.length) {
        distance = Number.POSITIVE_INFINITY;
        for (const target of targets)
          distance = Math.min(
            distance,
            ((candidate.x - target.x) / 1.35) ** 2 +
              (candidate.y - target.y) ** 2,
          );
      }
      const deterministicBias =
        ((candidate.x * 31 + candidate.y * 17 + index * 13) % 29) / 100;
      if (distance + deterministicBias > bestDistance) {
        best = candidate;
        bestDistance = distance + deterministicBias;
      }
    }
    targets.push(best);
  }

  const placed: PlacedCloudWord[] = [];
  words.forEach((word, index) => {
    const target = targets[index] ?? { x: 400, y: 250 };
    const orderedCandidates = [...candidates].sort(
      (a, b) =>
        (a.x - target.x) ** 2 +
        (a.y - target.y) ** 2 -
        ((b.x - target.x) ** 2 + (b.y - target.y) ** 2),
    );
    const initialSize = 10 + (word.score / maxScore) * 25;
    for (const scale of [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.42]) {
      const fontSize = Math.max(7.5, initialSize * scale);
      const candidate = orderedCandidates.find(({ x, y }) => {
        const bounds = wordBounds(word.label, fontSize, x, y);
        return boundsFitShape(shape, bounds) && !intersects(bounds, placed);
      });
      if (candidate) {
        placed.push({
          ...word,
          ...candidate,
          fontSize,
          bounds: wordBounds(word.label, fontSize, candidate.x, candidate.y),
        });
        return;
      }
    }
  });
  return placed;
}

const normalizeWord = (value: string) => {
  const normalized = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("fr");
  return normalized.length > 5 ? normalized.replace(/s$/, "") : normalized;
};
const tokensOf = (value: string) =>
  value.replace(/[’']/g, " ").match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu) ?? [];

export function VerbatimCloud({
  verbatims,
  categories,
  onOpenItem,
}: {
  verbatims: readonly Verbatim[];
  categories: readonly VerbatimCategory[];
  onOpenItem?: ((id: string) => void) | undefined;
}) {
  const { t, locale } = useI18n();
  const [category, setCategory] = useState("all");
  const [team, setTeam] = useState("all");
  const [query, setQuery] = useState("");
  const [selectedWord, setSelectedWord] = useState<string | null>(null);
  const [visibleQuotes, setVisibleQuotes] = useState(12);
  const [shape, setShape] = useState<CloudShape>("cloud");
  const categoryById = useMemo(
    () =>
      new Map(
        categories.map((item) => [
          item.id,
          { label: item.label, color: item.color },
        ]),
      ),
    [categories],
  );
  const teams = useMemo(
    () =>
      [...new Set(verbatims.map((item) => item.team).filter(Boolean))].sort(
        (a, b) => a.localeCompare(b, "fr"),
      ),
    [verbatims],
  );
  const stopWords = useMemo(() => new Set(STOP_WORDS.map(normalizeWord)), []);

  const filtered = useMemo(() => {
    const needle = normalizeWord(query.trim());
    return verbatims.filter(
      (item) =>
        (category === "all" || item.category === category) &&
        (team === "all" || item.team === team) &&
        (!needle || normalizeWord(item.text).includes(needle)),
    );
  }, [category, verbatims, query, team]);

  const words = useMemo(() => {
    const frequencies = new Map<
      string,
      {
        label: string;
        count: number;
        score: number;
        categories: Map<string, number>;
      }
    >();
    for (const verbatim of filtered) {
      const seen = new Set<string>();
      for (const token of tokensOf(verbatim.text)) {
        const key = normalizeWord(token).replace(/^['’-]+|['’-]+$/g, "");
        if (
          key.length < MIN_WORD_LENGTH ||
          stopWords.has(key) ||
          /^\d+$/.test(key)
        )
          continue;
        const entry = frequencies.get(key) ?? {
          // German nouns keep their capital.
          label: locale === "de" ? token : token.toLocaleLowerCase("fr"),
          count: 0,
          score: 0,
          categories: new Map<string, number>(),
        };
        if (!seen.has(key)) entry.count += 1;
        entry.score += Number.isFinite(verbatim.weight) ? verbatim.weight : 1;
        entry.categories.set(
          verbatim.category,
          (entry.categories.get(verbatim.category) ?? 0) + verbatim.weight,
        );
        frequencies.set(key, entry);
        seen.add(key);
      }
    }
    return [...frequencies.entries()]
      .map(([key, value]) => {
        const dominantCategory = [...value.categories.entries()].sort(
          (a, b) => b[1] - a[1],
        )[0]?.[0];
        return {
          key,
          ...value,
          color:
            (dominantCategory && categoryById.get(dominantCategory)?.color) ??
            "#2563eb",
        };
      })
      .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label, "fr"))
      .slice(0, MAX_WORDS);
  }, [categoryById, filtered, locale, stopWords]);

  const selectedVerbatims = useMemo(() => {
    if (!selectedWord) return filtered;
    return filtered.filter((item) =>
      tokensOf(item.text).some(
        (token) => normalizeWord(token) === selectedWord,
      ),
    );
  }, [filtered, selectedWord]);
  const maxScore = words[0]?.score ?? 1;
  const placedWords = useMemo(
    () => layoutCloudWords(words, maxScore, shape),
    [maxScore, shape, words],
  );
  const shapeViewBox =
    shape === "round"
      ? "150 0 500 500"
      : shape === "cloud"
        ? "80 45 680 390"
        : `0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`;
  const selectedLabel = words.find((word) => word.key === selectedWord)?.label;
  const fullscreen = () =>
    document.querySelector(".verbatim-cloud-workspace")?.requestFullscreen?.();

  return (
    <div className="verbatim-cloud-workspace">
      <ViewToolbar
        className="verbatim-toolbar"
        title={t("feedback.cloud.title")}
        icon={<Cloud size={16} />}
      >
        <div className="word-cloud-legend">
          {categories.map((item) => (
            <span key={item.id}>
              <i style={{ background: item.color }} />
              {item.label}
            </span>
          ))}
        </div>
        <div className="verbatim-kpis">
          <span>
            <MessageSquareText size={14} />
            <strong>{filtered.length}</strong> {t("feedback.cloud.verbatims")}
          </span>
          <span>
            <Users size={14} />
            <strong>
              {new Set(filtered.map((item) => item.team).filter(Boolean)).size}
            </strong>{" "}
            {t("feedback.cloud.teams")}
          </span>
          <span>
            <Cloud size={14} />
            <strong>{words.length}</strong> {t("feedback.cloud.terms")}
          </span>
        </div>
        <div className="verbatim-filters">
          <label className="verbatim-search">
            <Search size={15} />
            <input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setVisibleQuotes(12);
              }}
              placeholder={t("feedback.cloud.search")}
            />
          </label>
          <select
            value={category}
            onChange={(event) => {
              setCategory(event.target.value);
              setSelectedWord(null);
              setVisibleQuotes(12);
            }}
            aria-label={t("feedback.cloud.filterCategory")}
          >
            <option value="all">{t("feedback.cloud.allCategories")}</option>
            {categories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          <select
            value={team}
            onChange={(event) => {
              setTeam(event.target.value);
              setSelectedWord(null);
              setVisibleQuotes(12);
            }}
            aria-label={t("feedback.cloud.filterTeam")}
          >
            <option value="all">{t("feedback.cloud.allTeams")}</option>
            {teams.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
          <select
            className="cloud-shape-select"
            value={shape}
            onChange={(event) => setShape(asCloudShape(event.target.value))}
            aria-label={t("feedback.cloud.shape")}
          >
            {cloudShapes.map((item) => (
              <option key={item} value={item}>
                {t(`feedback.cloud.shapes.${item}`)}
              </option>
            ))}
          </select>
          <button
            className="icon-button toolbar-icon-button"
            onClick={fullscreen}
            aria-label={t("feedback.cloud.fullscreen")}
            title={t("feedback.cloud.fullscreen")}
          >
            <Maximize2 size={17} />
          </button>
        </div>
      </ViewToolbar>

      <main className="verbatim-layout" data-view-export-content>
        <section className="word-cloud-panel">
          {words.length ? (
            <div className="word-cloud-stage">
              <svg
                className={`word-cloud-svg shape-${shape}`}
                data-shape={shape}
                viewBox={shapeViewBox}
                role="img"
                aria-label={t("feedback.cloud.shapeLabel", {
                  shape: t(`feedback.cloud.shapes.${shape}`),
                })}
              >
                {placedWords.map((word) => (
                  <text
                    key={word.key}
                    x={word.x}
                    y={word.y}
                    fill={word.color}
                    fontSize={word.fontSize}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    role="button"
                    tabIndex={0}
                    className={selectedWord === word.key ? "selected" : ""}
                    aria-label={t("feedback.cloud.word", {
                      word: word.label,
                      count: word.count,
                    })}
                    onClick={() =>
                      setSelectedWord((current) =>
                        current === word.key ? null : word.key,
                      )
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ")
                        setSelectedWord((current) =>
                          current === word.key ? null : word.key,
                        );
                    }}
                  >
                    {word.label}
                  </text>
                ))}
              </svg>
            </div>
          ) : (
            <div className="verbatim-empty">
              <Cloud size={34} />
              <strong>{t("feedback.cloud.emptyTitle")}</strong>
              <p>{t("feedback.cloud.emptyHint")}</p>
            </div>
          )}
        </section>

        <aside className="verbatim-details">
          <header>
            <div>
              <p className="eyebrow">{t("feedback.cloud.related")}</p>
              <h2>
                {selectedLabel
                  ? t("common.quoted", { text: selectedLabel })
                  : t("feedback.cloud.fieldFeedback")}
              </h2>
            </div>
            {selectedWord && (
              <button
                className="icon-button"
                onClick={() => setSelectedWord(null)}
                aria-label={t("feedback.cloud.clear")}
              >
                <X size={16} />
              </button>
            )}
          </header>
          <p>
            {selectedLabel
              ? t("feedback.cloud.matching", {
                  count: selectedVerbatims.length,
                })
              : t("feedback.cloud.pickWord")}
          </p>
          <p aria-live="polite">
            {t("feedback.cloud.shown", {
              shown: Math.min(visibleQuotes, selectedVerbatims.length),
              total: selectedVerbatims.length,
            })}
          </p>
          <div className="verbatim-quote-list">
            {selectedVerbatims.slice(0, visibleQuotes).map((item) => (
              <VerbatimQuote
                key={item.id}
                item={item}
                category={categoryById.get(item.category)}
                onOpenItem={onOpenItem}
              />
            ))}
          </div>
          {selectedVerbatims.length > visibleQuotes && (
            <button
              className="secondary-button"
              onClick={() => setVisibleQuotes((count) => count + 12)}
            >
              {t("feedback.cloud.more")}
            </button>
          )}
        </aside>
      </main>
    </div>
  );
}

function VerbatimQuote({
  item,
  category,
  onOpenItem,
}: {
  item: Verbatim;
  category?: { label: string; color: string } | undefined;
  onOpenItem?: ((id: string) => void) | undefined;
}) {
  const { t } = useI18n();
  return (
    <article>
      <div>
        <span
          style={{
            color: category?.color,
            borderColor: `${category?.color}40`,
            background: `${category?.color}10`,
          }}
        >
          {category?.label ?? item.category}
        </span>
        <em>{t(`feedback.cloud.sentiment.${item.sentiment}`)}</em>
      </div>
      <blockquote>{t("common.quoted", { text: item.text })}</blockquote>
      <small>
        {item.team ? `${item.team} · ` : ""}
        {t("feedback.cloud.weight", { weight: item.weight })}
      </small>
      {onOpenItem && (
        <button
          type="button"
          className="secondary-button"
          onClick={() => onOpenItem(item.id)}
        >
          {t("feedback.cloud.open")}
        </button>
      )}
    </article>
  );
}
