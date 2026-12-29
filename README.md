# Börsen-Agent (nur Spielgeld)

Prüft Aktien nach festen Regeln, meldet Signale und führt ein virtuelles Depot. Er kann keine echten Orders auslösen. Ein Signal heißt "Regel erfüllt", nicht "kaufen".

## Start

Voraussetzung: Node.js ab 22.18. Es müssen keine Pakete installiert werden.

    npm run backtest   Regeln an bis zu 10 Jahren alter Kurse testen
    npm run scan       Neuen Handelstag prüfen, Spielgeld-Depot fortschreiben
    npm run status     Depot und bisherige Ergebnisse anzeigen
    npm test           Selbsttest

`scan` nutzt nur fertige Tageskerzen: vor 22:30 Uhr die vom Vortag. Verpasste Tage holt er nach. Ein Signal vom Abend wird zur nächsten Eröffnung mit Spielgeld gekauft.

## Aufs Handy (GitHub, läuft ohne PC)

Einmalig am PC:

1. Auf github.com ein neues, leeres Repository `boersen-agent` anlegen: **Public**, ohne README.
2. Im entpackten Ordner:

       git init -b main
       git add .
       git commit -m "Start"
       git remote add origin https://github.com/DEIN-NAME/boersen-agent.git
       git push -u origin main

3. Im Repository unter Settings > Pages bei "Source" **GitHub Actions** wählen.
4. Unter Actions > Boersen-Agent auf "Run workflow" tippen, erst mit `backtest`, danach mit `scan`.

Danach am Handy `https://DEIN-NAME.github.io/boersen-agent/` in Chrome öffnen und im Menü "Zum Startbildschirm hinzufügen" wählen.

Der Scan läuft montags bis freitags automatisch gegen 22:47 Uhr (im Sommer 23:47 Uhr), GitHub startet manchmal etwas später. Bei einem Fehler zeigt Actions einen roten Lauf.

- **Öffentlich:** Mit kostenlosem Konto braucht die Seite ein öffentliches Repository. Regeln und Spielgeld-Depot kann also jeder sehen. Keine echten Depotdaten eintragen.
- **Discord:** Webhook-Adresse nie in eine Datei schreiben, sondern unter Settings > Secrets and variables > Actions als `DISCORD_WEBHOOK_URL` anlegen.
- **Nur an einem Ort scannen:** PC und GitHub führen sonst zwei verschiedene Depots.

## Alternativ: täglich am PC (Windows, Eingabeaufforderung)

    schtasks /create /tn BoersenAgent /sc weekly /d MON,TUE,WED,THU,FRI /st 22:45 /tr "cmd /c cd /d C:\Pfad\zu\boersen-agent && npm run scan >> state\scan.log 2>&1"

Den Ordner `state` legt der erste manuelle Lauf an. Der PC muss zur Startzeit laufen.

## Discord-Meldungen (optional)

Webhook in den Kanaleinstellungen anlegen, dann `setx DISCORD_WEBHOOK_URL "deine-adresse"` ausführen und ein neues Fenster öffnen. Die Adresse geheim halten.

## Dateien

- `config.json`: Aktienliste und alle Grenzwerte
- `earnings.json`: Quartalstermine, von Hand pflegen. Ohne Termin kommt das Signal mit Warnung. Den Nvidia-Termin (geschätzt) und die anderen bitte prüfen.
- `state/ereignisse.jsonl`: alle Meldungen als JSON
- `state/depot.json`: Spielgeld-Depot, zum Zurücksetzen löschen
- `state/backtest_*.csv`: Trades und Depotverlauf des Backtests

## So sind offene Punkte der Regeln umgesetzt

- Stop: 2 x ATR(14). Alternativ `"stopMode": "swing"` für das Tief der letzten 12 Tage.
- Ziel: nächstes markantes Zwischenhoch der letzten 52 Wochen. Fehlt es, gilt bei A die Höhe der 20-Tage-Spanne, bei B das 52-Wochen-Hoch.
- RSI: bei A nur 50 bis 72. Der offene Bereich 72 bis 75 zählt als nicht erfüllt.
- MACD: das Histogramm muss genau an diesem Tag positiv werden.
- "SMA 200 gerade zurückerobert": in den letzten 5 Tagen lag ein Schlusskurs darunter.
- Zwischen 24. Dezember und 1. Januar gibt es keine neuen Signale.
- Zusätzlich: höchstens 5 Positionen, je höchstens 25 % des Depots, 1 € Gebühr je Order, 0,1 % Kursabschlag.
- Nicht umgesetzt: Analysten-Kursziele, Orderbuch und Spread, weil dafür keine freie Datenquelle angebunden ist. Als Ersatz dient der Mindestumsatz.

## Daten

Die Kurse kommen von einer inoffiziellen Yahoo-Schnittstelle, die sich ändern oder ausfallen kann. Für privates Testen gedacht. Vor einer Veröffentlichung brauchst du eine lizenzierte Datenquelle. Alternativ `"source": "csv"` setzen und Dateien wie `data/SAP.DE.csv` ablegen (Date,Open,High,Low,Close,Volume). Für US-Aktien wird auch `data/EURUSD=X.csv` gebraucht.
