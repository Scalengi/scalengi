import { useMemo, useState } from "react";
import { useI18n } from "../../shared/i18n/public.js";

/** Periods offered by the logs of the settings: a recent span or two chosen days. */
export type Period = "all" | "day" | "week" | "month" | "custom";
const periods: readonly Period[] = ["all", "day", "week", "month", "custom"];
const hours: Partial<Record<Period, number>> = {
  day: 24,
  week: 7 * 24,
  month: 30 * 24,
};

/** Midnight of a chosen day in the reader's time zone, as a UTC instant. */
export function midnight(day: string, offset = 0): string | undefined {
  const date = new Date(`${day}T00:00:00`);
  if (!day || Number.isNaN(date.getTime())) return undefined;
  date.setDate(date.getDate() + offset);
  return date.toISOString();
}

/**
 * The period of a log and its bounds: `from` is the first instant included, `to` the
 * first one left out, so the last chosen day is included.
 */
export function usePeriod() {
  const [period, setPeriod] = useState<Period>("all");
  const [since, setSince] = useState<string | undefined>();
  const [firstDay, setFirstDay] = useState("");
  const [lastDay, setLastDay] = useState("");
  const bounds = useMemo(() => {
    const from = period === "custom" ? midnight(firstDay) : since;
    const to = period === "custom" ? midnight(lastDay, 1) : undefined;
    return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
  }, [period, since, firstDay, lastDay]);
  return {
    bounds,
    control: {
      period,
      firstDay,
      lastDay,
      choose(next: Period) {
        const length = hours[next];
        setPeriod(next);
        setSince(
          length
            ? new Date(Date.now() - length * 3_600_000).toISOString()
            : undefined,
        );
      },
      setFirstDay,
      setLastDay,
    },
  };
}

/** The period select, and the two days when the period is chosen by hand. */
export function PeriodFilter({
  control,
}: {
  control: ReturnType<typeof usePeriod>["control"];
}) {
  const { t } = useI18n();
  return (
    <>
      <select
        aria-label={t("settings.security.period")}
        value={control.period}
        onChange={(event) => control.choose(event.target.value as Period)}
      >
        {periods.map((key) => (
          <option key={key} value={key}>
            {t(`settings.security.periods.${key}`)}
          </option>
        ))}
      </select>
      {control.period === "custom" && (
        <>
          <input
            type="date"
            aria-label={t("settings.security.from")}
            value={control.firstDay}
            max={control.lastDay || undefined}
            onChange={(event) => control.setFirstDay(event.target.value)}
          />
          <input
            type="date"
            aria-label={t("settings.security.to")}
            value={control.lastDay}
            min={control.firstDay || undefined}
            onChange={(event) => control.setLastDay(event.target.value)}
          />
        </>
      )}
    </>
  );
}
