// Kleine Strichsymbole für Schaltflächen (gleiche Linienstärke wie die Seitenleiste). Rein dekorativ, der Text bzw. aria-label steht an der Schaltfläche.
const PATHS = {
  open: "M5 12h14M13 6l6 6-6 6",
  play: "M8 5.5v13l11-6.5z",
  stop: "M7 7h10v10H7z",
  restart: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  files: "M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  unplug: "M9 4v4M15 4v4M7 8h10v3a5 5 0 0 1-10 0zM12 16v4",
  keys: "M4 7h16v10H4zM8 11h.01M12 11h.01M16 11h.01M8 14.5h8",
  rename: "M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 12h10l1-12M9 7V4h6v3",
  more: "M6 12h.01M12 12h.01M18 12h.01",
  back: "M19 12H5M11 6l-6 6 6 6",
  upload: "M12 16V4M7 9l5-5 5 5M5 20h14",
  download: "M12 4v12M7 11l5 5 5-5M5 20h14",
  newFolder: "M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 11v5M9.5 13.5h5",
  refresh: "M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4",
  move: "M5 12h14M15 8l4 4-4 4M3 5v14",
  zip: "M6 3h9l4 4v14H6zM11 3v4M11 9v2M11 13v2M11 17v2",
  close: "M6 6l12 12M18 6 6 18",
  copy: "M8 8h11v12H8zM5 16V4h11",
  plus: "M12 5v14M5 12h14",
  check: "M5 12.5l4.5 4.5L19 7.5",
  login: "M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 8l-4 4 4 4M6 12h10",
  logout: "M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M16 8l4 4-4 4M20 12H9",
  fingerprint: "M7 11a5 5 0 0 1 10 0v2M12 11v5a3 3 0 0 1-3 3M8.5 8.5A5 5 0 0 0 7 11v1.5M16.5 15.5V17a4 4 0 0 1-1 2.5M4 11a8 8 0 0 1 16 0",
  paste: "M9 4h6v3H9zM7 5H5v15h14V5h-2M9 12h6M9 16h6",
  sliders: "M4 7h9M17 7h3M4 17h3M11 17h9M13 5v4M7 15v4",
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  claude: "M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4",
  docker: "M3 11h4v4H3zM8 11h4v4H8zM13 11h4v4h-4zM8 6.5h4v4H8zM2 16.5c1 3 4 4.5 8 4.5 6 0 9.5-3 10.5-7.5 1-.5 1.5-1.2 1.5-2-1.2-.6-2.5-.4-3.3.3-.4-1.3-1.4-2-2.2-2.3",
  undo: "M4 9h10a6 6 0 0 1 0 12H8M4 9l4-4M4 9l4 4",
} as const;

export type BtnIconName = keyof typeof PATHS;

export function Ico({ name }: { name: BtnIconName }) {
  return (
    <svg className="btn-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
