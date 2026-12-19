import { useEffect, useRef, useState, type PointerEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { validSettings, type AutonomySettings } from "../brain/activityArea";
import { useI18n } from "../i18n";
import { useSettings } from "../store/settings";

function relativePoint(event: PointerEvent<HTMLDivElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  const percent = (fraction: number) => Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return {
    x: percent((event.clientX - rect.left) / rect.width),
    y: percent((event.clientY - rect.top) / rect.height),
  };
}

export function AutonomySection() {
  const start = useRef<{ x: number; y: number } | null>(null);
  const { t } = useI18n();
  const saved = useSettings((state) => state.autonomy);
  const [platform, setPlatform] = useState("");
  useEffect(() => {
    if (isTauri())
      void invoke<string>("focus_platform")
        .then(setPlatform)
        .catch(() => undefined);
  }, []);
  const mac = platform === "macos";
  const windows = platform === "windows";
  const save = useSettings((state) => state.saveAutonomy);
  const [draft, setDraft] = useState<AutonomySettings | null>(null);
  const [status, setStatus] = useState<"editing" | "saving" | "saved" | "failed">("editing");
  const prefs = draft ?? saved;
  const valid = validSettings(prefs);
  const change = (patch: Partial<AutonomySettings>) => {
    const next = { ...prefs, ...patch };
    const invalidArea = !validSettings(next);
    if ((!next.enabled || !next.roam) && invalidArea) {
      const { left, top, right, bottom } = saved;
      setDraft({ ...prefs, ...patch, left, top, right, bottom });
    } else {
      setDraft(next);
    }
    setStatus("editing");
  };
  const apply = async () => {
    setStatus("saving");
    try {
      await save(prefs);
      setDraft(null);
      setStatus("saved");
    } catch {
      setStatus("failed");
    }
  };
  return (
    <fieldset className="autonomy" disabled={status === "saving"}>
      <legend>{t("autonomy.title")}</legend>
      {(["enabled", "idle", "roam"] as const).map((key) => (
        <label key={key} className="autonomy__toggle">
          <input
            type="checkbox"
            checked={prefs[key]}
            disabled={key !== "enabled" && !prefs.enabled}
            onChange={(event) => change({ [key]: event.target.checked })}
          />
          <span>
            {t(`autonomy.${key}`)}
            <small>{t(`autonomy.${key}Hint`)}</small>
          </span>
        </label>
      ))}
      {prefs.enabled && prefs.roam && (
        <>
          <div className="autonomy__bounds">
            <div
              className="autonomy__monitor"
              aria-hidden
              onPointerDown={(event) => {
                if (!event.isPrimary || event.button !== 0 || status === "saving") return;
                event.currentTarget.setPointerCapture(event.pointerId);
                start.current = relativePoint(event);
              }}
              onPointerMove={(event) => {
                const origin = start.current;
                if (!origin || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
                const point = relativePoint(event);
                if (origin.x === point.x || origin.y === point.y) return;
                change({
                  left: Math.min(origin.x, point.x),
                  right: Math.max(origin.x, point.x),
                  top: Math.min(origin.y, point.y),
                  bottom: Math.max(origin.y, point.y),
                });
              }}
              onLostPointerCapture={() => {
                start.current = null;
              }}
            >
              {valid && (
                <div
                  style={{
                    left: `${prefs.left}%`,
                    top: `${prefs.top}%`,
                    right: `${100 - prefs.right}%`,
                    bottom: `${100 - prefs.bottom}%`,
                  }}
                />
              )}
            </div>
            {(["left", "right", "top", "bottom"] as const).map((edge) => (
              <label key={edge}>
                {t(`autonomy.${edge}`)}
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  value={Number.isNaN(prefs[edge]) ? "" : prefs[edge]}
                  onChange={(event) => change({ [edge]: event.target.valueAsNumber })}
                />
                %
              </label>
            ))}
          </div>
          <small>{t(valid ? "autonomy.areaHint" : "autonomy.invalid")}</small>
        </>
      )}
      {(["geometry", "fullscreen", "typing", "meeting"] as const).map((key) => {
        const available = mac || (key === "fullscreen" && windows);
        if (!available && !prefs[key]) return null;
        return (
          <label key={key} className="autonomy__toggle">
            <input
              name={key}
              type="checkbox"
              checked={prefs[key]}
              disabled={
                !prefs.enabled ||
                (!available && !prefs[key]) ||
                (key === "geometry" && !prefs.roam && !prefs.geometry)
              }
              onChange={(event) => change({ [key]: event.target.checked })}
            />
            <span>
              {t(`autonomy.${key}`)}
              <small>
                {available
                  ? t(windows ? "autonomy.windowsHint" : `autonomy.${key}Hint`)
                  : t("autonomy.unavailable")}
              </small>
            </span>
          </label>
        );
      })}
      {(mac || windows) && (
        <small>{t(mac ? "autonomy.focusPrivacy" : "autonomy.windowsPrivacy")}</small>
      )}
      <div className="settings__actions">
        <span role="status">{status === "editing" ? "" : t(`autonomy.${status}`)}</span>
        <button
          type="button"
          className="btn"
          disabled={!draft}
          onClick={() => {
            setDraft(null);
            setStatus("editing");
          }}
        >
          {t("common.cancel")}
        </button>
        <button
          type="button"
          className="btn btn--primary"
          disabled={!draft || !valid}
          onClick={() => void apply()}
        >
          {t("common.save")}
        </button>
      </div>
    </fieldset>
  );
}
