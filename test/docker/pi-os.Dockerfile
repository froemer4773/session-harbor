# Nachbau eines frisch installierten Raspberry Pi OS Lite (Debian 12): systemd, Benutzer pi mit sudo ohne Passwort, SSH-Dienst.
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
