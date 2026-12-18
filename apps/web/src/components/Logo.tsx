// The Parosa logo: a "P" serving bowl with saffron food in it, set on a tray.
// Light uses teal on white; dark uses light teal with ink strokes. Never recolour the dot.

type Props = { size?: number; dark?: boolean; title?: string };

export function ParosaMark({ size = 32, dark = false, title = "Parosa" }: Props) {
  const bg = dark ? "#14B8A6" : "#0F766E";
  const fg = dark ? "#0B1220" : "#FFFFFF";
  const rx = size <= 20 ? 8 : 12;
  return (
    <svg role="img" aria-label={title} width={size} height={size} viewBox="0 0 48 48" style={{ flexShrink: 0, display: "block" }}>
      <rect width="48" height="48" rx={rx} fill={bg} />
      <path d="M17 12.5V33.5M17 12.5H25A8.5 8.5 0 0 1 25 29.5H17" fill="none" stroke={fg} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="24.6" cy="21" r="3.4" fill="#F59E0B" />
      <path d="M12 38.5H36" stroke={fg} strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  );
}

export function ParosaWordmark({ size = 32, dark = false }: { size?: number; dark?: boolean }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: size * 0.28 }}>
      <ParosaMark size={size} dark={dark} title="" />
      <span style={{ fontSize: size * 0.72, fontWeight: 800, letterSpacing: "-0.04em", lineHeight: 1, color: dark ? "#FFFFFF" : "#0F172A" }}>parosa</span>
      <span className="sr-only">Parosa</span>
    </span>
  );
}
