import type { DockerContainer } from "./dockerApi";

// Reine Hilfen für die Container-Liste (Reiter „Docker“).

/** Was die Vorlage für den SSH-Zugang festlegt: Index in ihren Ports; `ports` gibt den Containerport dazu. */
export interface SshTemplate {
  sshPortIndex?: number;
  ports?: { containerPort: number }[];
}

/** Nur von SessionHarbor angelegte Container (Marker von Docker bestätigt) lassen sich verwalten. */
export const canManage = (c: DockerContainer): boolean => c.managed;

/** Ziel für „Als Host hinzufügen“: Adresse des Hosts (beim Pi `127.0.0.1`) und der veröffentlichte Port des SSH-Containerports. */
export function sshTarget(c: DockerContainer, template: SshTemplate | undefined, hostAddress: string | undefined): { address: string; port: number } | undefined {
  const index = template?.sshPortIndex;
  if (index === undefined) return undefined;
  const containerPort = template?.ports?.[index]?.containerPort;
  if (containerPort === undefined) return undefined;
  const published = c.ports.find((p) => p.container === containerPort && p.host !== undefined);
  if (published?.host === undefined) return undefined;
  return { address: hostAddress ?? "127.0.0.1", port: published.host };
}

/** `HOSTPORT → CONTAINERPORT`, durch Komma getrennt; nicht veröffentlichte Ports fehlen. */
export const describePorts = (c: DockerContainer): string =>
  c.ports
    .filter((p) => p.host !== undefined)
    .map((p) => `${p.host} → ${p.container}`)
    .join(", ");
