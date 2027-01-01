# CodeWerk

Installierbarer Code-Editor im Look von VS Code 2020, für Chromebook und andere Geräte mit Chrome oder Edge.

**App öffnen:** https://insculp.github.io/CodeWerk/ und dann oben rechts auf „Als App installieren“ klicken.

Die Webseite kann Ordner öffnen, bearbeiten und durchsuchen, auch offline. Terminal, Git und das Ausführen von Programmen brauchen den lokalen Helfer.

## Helfer unter Linux (auch Chromebook mit eingeschaltetem Linux)

Mit installiertem Go:

    go build -o codewerk . && ./codewerk

Danach http://localhost:8790 öffnen.

## Aufbau

- `docs/`: die Webseite (GitHub Pages)
- `*.go`: der lokale Helfer
- `mk.py`: erzeugt Icons und `docs/sw.js` neu, nach jeder Änderung in `docs/` ausführen
- `chromebook/install.sh`: Installationsskript für das fertige Helfer-Paket

CodeWerk ist kein Produkt von Microsoft. Lizenzen der verwendeten Pakete: `THIRD_PARTY_LICENSES.txt`.
