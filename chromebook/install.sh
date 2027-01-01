#!/bin/sh
# Installiert den CodeWerk-Helfer nach ~/.local und startet ihn
set -e
cd "$(dirname "$0")"
case "$(uname -m)" in x86_64) a=amd64;; aarch64|arm64) a=arm64;; *) echo "Nicht unterstützt: $(uname -m)"; exit 1;; esac
mkdir -p ~/.local/share/codewerk ~/.local/share/applications
pkill -x codewerk 2>/dev/null || true
sleep 1
install -m 755 "codewerk-$a" ~/.local/share/codewerk/codewerk
cp icon.png ~/.local/share/codewerk/icon.png
cat > ~/.local/share/applications/codewerk.desktop <<E
[Desktop Entry]
Type=Application
Name=CodeWerk-Helfer
Exec=$HOME/.local/share/codewerk/codewerk
Icon=$HOME/.local/share/codewerk/icon.png
Categories=Development;
E
nohup ~/.local/share/codewerk/codewerk >/dev/null 2>&1 &
echo "Fertig. Öffne in Chrome: http://localhost:8790"
