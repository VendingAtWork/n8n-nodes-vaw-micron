# n8n-nodes-vaw-micron

n8n-node om bonnen ("bonnen") op te halen uit de Micron-API (Weimi). Elke aanvraag krijgt een SHA-1-handtekening (SIGN); de geheime sleutel staat versleuteld in een n8n-credential en is niet leesbaar vanuit workflows, Code-nodes of expressies.

## Wat het doet

Eén node, **Micron**, met één bewerking: **Bonnen ophalen**.

- **Van** en **Tot**: datums in Nederlandse tijd, Tot telt mee, maximaal 62 dagen.
- Per NL-dag (00:00 tot 23:59:59 Europe/Amsterdam, omgerekend naar Asia/Shanghai) worden de betaalde bonnen (`payStatus` 4) opgehaald, per pagina van 100. Tussen aanvragen zit 250 ms pauze; bij een netwerkfout, 429 en 5xx wordt een aanvraag in totaal 3 keer geprobeerd, met oplopende wachttijd (1 s, 2 s).
- **Uitvoer**: per bonregel (standaard) of per bon (ruw, zoals Micron het geeft).

Uitvoer per bonregel: `bon_id`, `machine_id`, `machine_naam`, `verkoopdag`, `verkooptijd` (ISO, NL), `product_code`, `productnaam`, `aantal`, `betaald_bedrag` (in euro; de API geeft centen, de node deelt door 100 en rondt af op 2 decimalen), `terugbetaald`.

## Installeren

In n8n: **Settings → Community nodes → Install** en vul `n8n-nodes-vaw-micron` in.

## Credential "Micron API" invullen

| Veld | Waarde |
|---|---|
| App ID | De APP_ID van Micron |
| Secret Key | De geheime sleutel (wachtwoordveld) |
| Basis-URL | Standaard `https://micron.weimi24.com/v8/third-center-web` |

De knop **Test** doet een kleine aanroep van `history-order-page` (één regel, een venster van één minuut).

## Allow-list

De credential ondertekent alleen **POST {Basis-URL}/ext/history-order-page** (https, zonder querystring). Elke andere aanvraag, ook via de HTTP Request-node, geeft een fout voordat er iets wordt verstuurd. Zo kan de credential geen voorraad, prijzen of deuren aansturen.

Per aanvraag bouwt `authenticate` de `paramJson` (compacte JSON, sleutels alfabetisch ook genest, `null` weg), stuurt precies die tekst als body en zet de headers `Client-Type: EXTERNAL`, `APP_ID`, `SIGN`, `TIMESTAMP` (UTC-ms), `NONCE` en `Content-Type`.

## Ontwikkelen

```
npm install
npm run build
npm run lint
npm test
```

De tests gebruiken alleen verzonnen waarden en een nep-server (nock); er gaat niets naar Micron.

## Publiceren (door Tiemen zelf)

```
npm login
npm publish
```

Dat gaat met Tiemens eigen npm-account; er staat geen token in deze repo.
