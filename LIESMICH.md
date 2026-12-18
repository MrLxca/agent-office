# Agent-Büro

Zeigt deine T3-Code-Agents als Figuren in einem Pixel-Büro. Benötigt Node 22.13 oder neuer.

## Starten

```sh
npm ci
npm start
```

Dann http://127.0.0.1:4747 öffnen. Im Terminal steht auch, welche Agents gefunden wurden.

## Windows-Autostart

Nach `npm ci` einmal aus dem Ordner `agent-buero` ausführen:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\autostart.ps1
```

Die Aufgabe `Agent-Buero` startet das Büro und den MCP-Endpunkt sofort und bei jeder Windows-Anmeldung dieses Benutzers. Mit `-Remove` am Ende des Befehls entfernst du den Autostart und stoppst die laufende Aufgabe.

## Optionen für den manuellen Start

Argumente kannst du mit `npm start -- <Optionen>` weitergeben:

- `--db <Pfad>`: andere Datenbank, z. B. wenn T3 Code in WSL läuft. Standard ist `~/.t3/userdata/statev2.sqlite`.
- `--port 4748`: anderer Port
- `--stunden 24`: wie weit zurück Threads gezeigt werden (Standard 12)

## Die Räume

- **Chefbüro:** Threads, die selbst Subagents gestartet haben, oder deren Rolle Orchestrator, Koordination, Chef oder Lead ist.
- **Research:** Agents, deren Rolle oder Titel nach Recherche klingt (Research, Explore, Analyse, Audit und ähnliche), oder die per MCP `abteilung: research` melden.
- **Co-Chefs:** Subagents eines Chefs mit Titel oder Rolle wie Co-Orchestrator, Co-Lead oder Co-Chef. Sie sitzen direkt neben ihrem Chef, mit silberner Krone.
- **Teamräume:** alle anderen, ein Glasraum pro Team mit Tür zum Flur. Große Teams bekommen mehrere Tischgruppen im selben Raum.
- **Namensschild am Chefschreibtisch:** orange für Claude, türkis für GPT/Codex, blau für Gemini.
- **Freizeitraum:** Teammitglieder, die fertig oder gestoppt sind. Chefs und Co-Chefs behalten ihren Sitz im Chefbüro auch bei Meetings und nach Abschluss.
- **Meetingräume:** wachsen aus dem Boden, wenn sich zwei laufende Agents in T3 Code in den letzten 3 Minuten geschrieben haben oder der Orchestrator `meeting_starten` aufruft. Höchstens 3 gleichzeitig.

## Bedienen

- Figur anklicken: Chat, Arbeitsschritte, geänderte Dateien und Link zum Thread. Der Link geht nur, wenn T3 Code läuft und dein Browser dort angemeldet ist.
- Mausrad oder zwei Finger: Zoom in ganzen Pixelstufen. Ziehen verschiebt, Doppelklick auf den Boden zeigt wieder alles.

## MCP verwenden

```sh
codex mcp add agent-buero --url http://127.0.0.1:4747/mcp
claude mcp add --transport http agent-buero http://127.0.0.1:4747/mcp
```

Wähle den Befehl für deinen Client und starte danach eine neue Agent-Sitzung. `t3_status` liefert die lokalen T3-Threads und Subagents im Büro als strukturierte Daten mit Status, Modell, Projekt, Zeitstempeln und Anzahlen pro Status. Die Übersicht zeigt standardmäßig Threads aus den letzten 12 Stunden sowie aktive ältere Threads, bis zu 40 Hauptthreads. Bei einem Lesefehler liefert das Tool eine Fehlermeldung. `buero_ansehen` enthält zusätzlich die Figuren aus manuellen Meldungen.

Für optionale manuelle Meldungen kannst du deinem Orchestrator diese Anweisungen geben.

In die `CLAUDE.md` oder `AGENTS.md` deines Projekts:

```
Wenn du einen Subagent startest, seine Aufgabe änderst oder er fertig ist, rufe agent_melden auf.
Gib jedem einen festen Vornamen und eine Rolle. Gib thread_id mit, wenn du sie kennst.
Wenn mehrere Agents zusammen an etwas arbeiten, rufe meeting_starten auf und danach meeting_beenden.
```

Mit `thread_id` kommt der Status immer aus T3 Code, Name, Rolle und Aufgabe kommen vom Orchestrator.
Ohne `thread_id` erscheint der Agent als eigene Figur und wird nach 10 Minuten ohne Meldung "unbekannt".

## Gut zu wissen

- Die T3-Datenbank wird nur gelesen, nie verändert.
- Das Büro ist nur auf deinem Rechner erreichbar, weil es deine Chats anzeigt.
- Das Datenbankformat von T3 Code ist intern. Nach einem T3-Update kann es sein, dass `readT3()` in `server.mjs` angepasst werden muss.
- Beim direkten Öffnen von `index.html` als Datei läuft eine gekennzeichnete Demo. Unter der Büro-Adresse werden echte T3-Daten angezeigt oder ein Verbindungsfehler gemeldet.
- Schrift: Pixelify Sans, siehe `Schrift-Lizenz.txt`.

## Namensregeln, Skins und Büro-KI

- In **Settings** kannst du mit einer Namensregel allen Figuren denselben Namen geben. In einer Vorlage setzt `{name}` den bisherigen Anzeigenamen und `{n}` eine laufende Nummer ein.
- Settings haben fünf Bereiche: Namen (mit Namenpaketen), Skins (Farben, Pixel-Editor, Upload, Zuweisung an Figuren), Zuweisung (pro Anzeigename oder Figur), Design (Farbschemata, auch eigene) und Sprache (Deutsch, English). Ein Skin kann beliebig vielen Figuren gehören.
- Alles aus den Settings wird dauerhaft in `settings.json` neben `server.mjs` gespeichert und ist in jedem Browser da. Die Datei steht in `.gitignore`.
- Die Büro-KI kann Namen, Namensregeln, Namenpakete, Skins (auch gepixelt), Designs und die Sprache vorschlagen.
- Der KI-Button unten rechts öffnet ein Chatfenster mit Modellwahl. Der Chat läuft in T3 im Bereich „No project“ und erscheint dort als „Agent-Buero-KI-Chat“, im Büro aber nicht als Figur. Änderungsvorschläge übernimmt das Büro erst nach Klick auf **Änderung übernehmen**. Das Fenster zu schließen beendet den Chat nicht. Bei „Neuer Chat“, beim Verlassen der Seite, nach einer Stunde Inaktivität und beim nächsten Serverstart werden die T3-Chats wieder gelöscht.

## Freizeitraum

- Pingpong, Tischkicker und Spielautomat kommen vor Kaffee und Sofa dran. Am Kicker spielen bis zu vier Agents, weitere schauen zu und jubeln, solange ein Match läuft. Das Sofa ist erst der letzte Platz.

## Gruppen, Geschlecht und Büro-Modus

- Skins und Namenpakete haben ein Geschlecht (neutral, männlich, weiblich). Mit der Automatik unter Settings, Figuren, Gruppen gehen männliche Skins an Jungennamen und weibliche an Mädchennamen.
- Skin-Gruppen lassen sich mit Namengruppen (Namenpakete) verknüpfen. Ein Name kann außerdem direkt einem Skin zugewiesen werden.
- Settings, Allgemein, Büro: alle Agents in einem gemeinsamen Büro oder auf einer Karte mit getrennten Büros pro Projekt. Die Auswahl im Header richtet die Kamera auf ein Büro aus. **Alle Büros** zeigt die Übersicht.
- Im Pixel-Editor kannst du Vorder- und Rückansichten pro Sprite-Zustand zeichnen oder hochladen. Laufen, Arbeiten und Spielen können je zwei wechselnde Bilder nutzen. Für Zustände ohne eigenes Bild greift das Büro auf die Grundpose zurück.

## Eigene Figur und Spieltische

- Button "Eigene Figur" unten links: Du bekommst eine Figur, die du mit WASD durchs Büro steuerst. Sie hält Wände und Möbel ein und nimmt Skins wie jede andere Figur an (Name "Du").
- Direkt am Tischkicker oder Tischtennis erscheint "E drücken". Ein Klick auf den Tisch öffnet die Nahansicht von oben, in der man den Agents zuschaut.
- Im Fenster wechselst du zwischen "Von oben" und "Schräg" (größer) und schaltest mit "Mitspielen" das rote Team auf dich um. Kicker: W/S Stange bewegen, A/D Stange wechseln, Leertaste schießen. Tischtennis: W/S.
