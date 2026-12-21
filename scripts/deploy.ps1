# Von Windows aus auf dem Pi deployen (per SSH, Heimnetz).
# Aufruf: .\scripts\deploy.ps1 [-PiHost pi@raspberrypi.local] [-Dir session-harbor]
# Standard-Host auch über die Umgebungsvariable TMUX_PI_HOST einstellbar.
param(
    [string]$PiHost = $env:TMUX_PI_HOST,
    [string]$Dir = "session-harbor"
)

if (-not $PiHost) {
    Write-Error "Kein Host angegeben. -PiHost pi@HOST übergeben oder TMUX_PI_HOST setzen."
    exit 2
}

# Nur ausliefern, was gepusht ist: der Pi holt per git pull.
$unpushed = git log "@{u}..HEAD" --oneline 2>$null
if ($unpushed) {
    Write-Warning "Es gibt ungepushte Commits, der Pi bekommt sie nicht:`n$unpushed"
}

ssh $PiHost "cd ~/$Dir && ./scripts/deploy.sh"
exit $LASTEXITCODE
