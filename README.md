# n8n-nodes-vaw-micron

n8n-node om bonnen ("bonnen") op te halen uit de Micron-API (Weimi). Elke aanvraag krijgt een SHA-1-handtekening (SIGN); de geheime sleutel staat versleuteld in een n8n-credential en is niet leesbaar vanuit workflows, Code-nodes of expressies.

## Wat het doet

Eén node, **Micron**, met één bewerking: **Bonnen ophalen**.

- **Van** en **Tot**: datums in Nederlandse tijd, Tot telt mee, maximaal 62 dagen.
- Per NL-dag (00:00 tot 23:59:59 Europe/Amsterdam, omgerekend naar Asia/Shanghai) worden de betaalde bonnen (`payStatus` 4) opgehaald, per pagina van 100. Tussen aanvragen zit 250 ms pauze; bij een netwerkfout, 429 en 5xx wordt een aanvraag in totaal 3 keer geprobeerd, met oplopende wachttijd (1 s, 2 s). Andere fouten (ook een omleiding of een configuratiefout) worden niet herhaald.
- **Uitvoer**: per bonregel (standaard) of per bon (ruw, zoals Micron het geeft).

Uitvoer per bonregel: `bon_id`, `machine_id`, `machine_naam`, `verkoopdag`, `verkooptijd` (ISO, NL), `product_code`, `productnaam`, `aantal`, `betaald_bedrag` (in euro; de API geeft centen, de node deelt door 100 en rondt af op 2 decimalen), `terugbetaald`.

## Installeren

In n8n: **Settings → Community nodes → Install** en vul `n8n-nodes-vaw-micron` in.

## Credential "Micron API" invullen

| Veld | Waarde |
|---|---|
| App ID | De APP_ID van Micron (letters, cijfers, `_` en `-`, hoogstens 64 tekens) |
| Secret Key | De geheime sleutel (wachtwoordveld, zonder spaties) |

Er is bewust geen veld voor het adres: de credential kent alleen het vaste adres in de code (zie hieronder). Een App ID dat de secret bevat, wordt geweigerd. Een Secret Key die als letterlijke waarde met "=" begint, wordt ook geweigerd; een expressie die tot een waarde wordt uitgewerkt, wordt wel gewoon gebruikt.

De knop **Test** doet een kleine aanroep van `history-order-page` (één regel, een venster van één minuut) en toont alleen "OK" of "Mislukt (HTTP x / code y)", nooit tekst van Micron.

## Wie mag de credential bewerken

Zet de `micronApi`-credential in een project waar alleen de eigenaar of beheerder hem kan bewerken. Deel hem met de workflow-bouwers met alleen gebruiksrechten, nooit met bewerkrechten. Wie de credential kan bewerken, kan de secret teken voor teken raden via expressies (`$self`) en het resultaat OK/Mislukt van de knop Test.

## Allow-list

De credential ondertekent alleen **POST https://micron.weimi24.com/v8/third-center-web/ext/history-order-page**. Dat adres staat als constante in de code en is niet instelbaar. Elke andere aanvraag geeft een fout voordat er iets wordt verstuurd, ook via de HTTP Request-node. Het volledige adres moet exact kloppen: geen gebruikersnaam, fragment, query, `qs`, `uri`, punt-segmenten of procent-codes. Omleidingen worden niet gevolgd. Zo kan de credential geen voorraad, prijzen of deuren aansturen en gaat de handtekening nooit naar een ander adres.

Per aanvraag bouwt `authenticate` de `paramJson` (compacte JSON, sleutels alfabetisch ook genest, `null` weg), stuurt precies die tekst als body en zet de headers `Client-Type: EXTERNAL`, `APP_ID`, `SIGN`, `TIMESTAMP` (UTC-ms), `NONCE` en `Content-Type`.

Foutmeldingen bevatten alleen onze eigen tekst met de HTTP-status of de numerieke `code` van Micron, nooit antwoordtekst, App ID of andere waarden uit de credential.

## Ontwikkelen

```
npm install
npm run build
npm run lint
npm test
```

De tests gebruiken alleen verzonnen waarden en een nep-server (nock); er gaat niets naar Micron. Eén test gaat langs het echte http-pad van n8n (`httpRequest` uit `@n8n/backend-network`).

## Publiceren (door Tiemen zelf)

Gekozen route: **via GitHub Actions met npm provenance**, met het meegeleverde `.github/workflows/publish.yml`. Reden: n8n eist sinds 1 mei 2026 dat community-nodes zo gepubliceerd worden (zie de kop van `publish.yml`). Een losse `npm publish` werkt ook niet: `prepublishOnly` (`n8n-node prerelease`) blokkeert die.

Eenmalig:

1. Maak zelf een GitHub-repo en push deze map. Zet daarna `repository` in `package.json` op die repo (provenance controleert dat).
2. Geef op npmjs.com (eigen account, `npm login`) de repo en `publish.yml` rechten via een Trusted Publisher, of zet een Automation-token als `NPM_TOKEN` in de GitHub-secrets (dat is nodig voor de allereerste publicatie, als het pakket nog niet bestaat).

Per versie: `npm run release` lokaal (lint, build, versie, tag, push). De tag start de workflow die publiceert. Er staat geen token in deze repo.
