import type { DockerTemplate } from "./dockerTemplates.js";

// Standardvorlagen für Docker-Container auf Hosts. Die Dockerfiles stehen auch unter test/docker/ (ein Test
// prüft, dass beide Stellen gleich sind).

export const PI_OS_DOCKERFILE = String.raw`# Nachbau eines frisch installierten Raspberry Pi OS Lite (Debian 12): systemd, Benutzer pi mit sudo ohne Passwort, SSH-Dienst.
# Bewusst ohne tmux, git, Node und Build-Werkzeuge.
FROM debian:bookworm
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends systemd systemd-sysv dbus dbus-user-session libpam-systemd sudo curl ca-certificates procps openssh-server \
 && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/bash -u 1000 pi \
 && echo 'pi ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/pi && chmod 440 /etc/sudoers.d/pi
# Linger für pi, damit user@1000.service ohne Handarbeit läuft.
RUN mkdir -p /var/lib/systemd/linger && touch /var/lib/systemd/linger/pi
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
`;

export const CLIENT_HOST_DOCKERFILE = String.raw`# Testhost für die Host-Integration: frisches Debian 12 mit sshd, Benutzer pi (sudo ohne Passwort), ohne tmux und Claude Code.
FROM debian:bookworm
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-server sudo curl ca-certificates procps \
 && rm -rf /var/lib/apt/lists/* && mkdir -p /run/sshd
RUN useradd -m -s /bin/bash -u 1000 pi \
 && echo 'pi ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/pi && chmod 440 /etc/sudoers.d/pi
CMD ["/bin/sh", "-c", "ssh-keygen -A && exec /usr/sbin/sshd -D -e"]
`;

export const DEFAULT_TEMPLATES: DockerTemplate[] = [
  {
    id: "pi-os",
    title: "SessionHarbor (Pi OS, systemd)",
    containerName: "sh-pi-os",
    source: { kind: "dockerfile", dockerfile: PI_OS_DOCKERFILE },
    ports: [
      { containerPort: 22, label: "SSH", bind: "all" },
      { containerPort: 3100, label: "SessionHarbor", bind: "all" },
    ],
    env: [],
    restart: "no",
    extraOptions: "--privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock",
    passwordUser: "pi",
    sshKeyUser: "pi",
    sshPortIndex: 0,
  },
  {
    id: "client-host",
    title: "Client-Host (nur SSH)",
    containerName: "sh-client-host",
    source: { kind: "dockerfile", dockerfile: CLIENT_HOST_DOCKERFILE },
    ports: [{ containerPort: 22, label: "SSH", bind: "all" }],
    env: [],
    restart: "no",
    extraOptions: "",
    passwordUser: "pi",
    sshKeyUser: "pi",
    sshPortIndex: 0,
  },
  {
    id: "server-os",
    title: "Server-OS (systemd, leer)",
    containerName: "sh-server-os",
    source: { kind: "dockerfile", dockerfile: PI_OS_DOCKERFILE },
    ports: [{ containerPort: 22, label: "SSH", bind: "all" }],
    env: [],
    restart: "no",
    extraOptions: "--privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock",
    passwordUser: "pi",
    sshKeyUser: "pi",
    sshPortIndex: 0,
  },
];
