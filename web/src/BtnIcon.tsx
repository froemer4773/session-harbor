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
} as const;

export type BtnIconName = keyof typeof PATHS;

export function Ico({ name }: { name: BtnIconName }) {
  return (
    <svg className="btn-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
