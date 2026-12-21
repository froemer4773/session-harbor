# Frisches Debian 12 (wie Raspberry Pi OS Lite) mit systemd, ohne tmux, git und Build-Werkzeuge:
# so sieht ein neuer Rechner aus, auf dem das Setup-Skript laufen soll. Nur für scripts/test-install.sh.
FROM debian:bookworm
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends systemd systemd-sysv dbus dbus-user-session libpam-systemd sudo curl ca-certificates procps \
 && rm -rf /var/lib/apt/lists/*
# Wie auf dem Pi: Benutzer „pi“ mit sudo ohne Passwort.
RUN useradd -m -s /bin/bash -u 1000 pi \
 && echo 'pi ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/pi \
 && chmod 440 /etc/sudoers.d/pi
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
