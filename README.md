# Agent Office

Agent Office zeigt lokale T3-Code-Threads und Subagents als Figuren in einem interaktiven Pixel-Büro. Klick auf eine Figur, um ihren Chat zu lesen oder ihre Arbeitsschritte zu verfolgen.

- Zeigt T3-Status, Modelle, Projekte und offene Rückfragen automatisch an.
- Stellt mehrere Projekte als getrennte Büros auf einer gemeinsamen Karte dar.
- Unterstützt eigene Namen, Namensregeln und Pixel-Skins mit animierten Sprite-Zuständen.
- Bietet einen lokalen MCP-Endpunkt und optional einen T3-Chat für Vorschläge zu Namen, Skins und Designs.

## Lokal starten

Du brauchst Node.js ab 22.13 und für die Live-Ansicht eine lokale T3-Code-Installation.

```sh
npm ci
npm start
```

Öffne danach [das lokale Büro](http://127.0.0.1:4747/). Für die Demo kannst du `index.html` direkt im Browser öffnen.

Unter Windows kannst du den Autostart für deinen Benutzer einrichten.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\autostart.ps1
```

## Lokale Daten

Der Büro-Server lauscht auf `127.0.0.1` und liest die T3-Datenbank standardmäßig schreibgeschützt aus `~/.t3/userdata/statev2.sqlite`. Die Weboberfläche und der MCP können lokale Thread-Daten anzeigen. Die optionale Büro-KI übergibt deine Nachricht und sichtbare Figurennamen an das gewählte T3-Modell.

Persönliche Einstellungen liegen in der ignorierten `settings.json`. Die App speichert Kartenpositionen zusätzlich im Browser.

Die [ausführliche Anleitung](LIESMICH.md) beschreibt den MCP-Anschluss, Startoptionen und Bedienung. Die eingebettete Schrift Pixelify Sans hat eine [eigene Lizenzdatei](Schrift-Lizenz.txt).
