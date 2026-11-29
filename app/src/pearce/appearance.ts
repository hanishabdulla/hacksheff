import { useEffect, useState } from "react";

export type Appearance = "system" | "light" | "dark";
const KEY = "markr-theme";
function readAppearance(): Appearance {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}
export function useAppearance() {
  const [appearance, setChoice] = useState<Appearance>(readAppearance);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setSystemDark(media.matches);
    media.addEventListener("change", sync);
    sync();
    return () => media.removeEventListener("change", sync);
  }, []);
  const setAppearance = (next: Appearance) => {
    setChoice(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* Private browsing still supports session choice. */
    }
  };
  return {
    appearance,
    setAppearance,
    theme:
      appearance === "system" ? (systemDark ? "dark" : "light") : appearance,
  };
}
