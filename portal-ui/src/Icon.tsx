/**
 * Amendment 1, U20: small inline icons. Decorative only (aria-hidden), sized
 * and colored by CSS through currentColor, never a `style` attribute.
 */
export type IconName = "check" | "warning" | "alert";

const PATHS: Record<IconName, string[]> = {
  check: ["M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z", "m6.5 10.2 2.3 2.3 4.7-4.8"],
  warning: ["M10 3 2.2 16.5h15.6L10 3Z", "M10 8.2v3.8", "M10 14.4v.1"],
  alert: ["M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z", "M10 6v4.6", "M10 13.6v.1"],
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
