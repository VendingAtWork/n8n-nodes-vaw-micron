# n8n-nodes-vaw-micron

n8n node for the Micron (Weimi) vending API: orders and aisles, with a per-request signed credential that also works in the HTTP Request node. Every request gets a SHA-1 signature (SIGN); the secret key is stored encrypted in an n8n credential and cannot be read from workflows, Code nodes or expressions.

## What it does

One node, **Micron**, with two operations.

### Get Orders

Gets paid orders for a period.

- **Start Date** and **End Date**: dates in Europe/Amsterdam time. The end date is included. Maximum 62 days.
- For each local day (00:00 to 23:59:59 Europe/Amsterdam, converted to Asia/Shanghai) the paid orders (`payStatus` 4) are fetched, 100 per page. There is a 250 ms pause between requests. On a network error, 429 or 5xx a request is tried 3 times in total, with an increasing wait (1 s, 2 s). Other errors (including a redirect or a configuration error) are not retried.
- **Output**: **One Item per Order Line** (default) or **One Item per Order (Raw)**, as Micron returns it.

Fields per order line: `order_id`, `device_code`, `device_name`, `sale_date`, `sale_time` (ISO, Europe/Amsterdam), `goods_id`, `goods_name`, `quantity`, `paid_amount` (euros; the API gives cents, the node divides by 100 and rounds to 2 decimals), `refunded`.

### Get Aisles

Gets product, capacity and current stock per aisle (read only, `GET /ext/device-info`).

- **Device Codes**: device codes separated by commas. Empty = all devices.
- One item per aisle, sorted by device, cabinet and aisle. Capacity and stock are the state at the moment of the request; Micron keeps no history.

Fields per aisle: `device_code`, `device_name`, `cabinet`, `aisle_code`, `aisle_name`, `goods_id`, `goods_custom_code`, `goods_name`, `capacity`, `stock`, `unit` (`piece` or `gram`), `empty`.

## Install

In n8n: **Settings → Community nodes → Install** and enter `n8n-nodes-vaw-micron`.

## Credential "Micron API"

| Field | Value |
|---|---|
| App ID | The Micron APP_ID (letters, digits, `_` and `-`, at most 64 characters) |
| Secret Key | The secret key (password field, no spaces) |
| Access | **Read Only** (default) or **Full Access** |

There is deliberately no field for the address: the credential only knows the fixed address in the code (see below). An App ID that contains the secret is refused. A Secret Key that starts with "=" as a literal value is refused too; an expression that resolves to a value is used normally.

The **Test** button makes one small call to `history-order-page` (one row, a window of one minute) and only shows "OK" or "Failed (HTTP x / code y)", never text from Micron.

### Access: read only or full

- **Read Only** signs every GET under the base URL, and only the POST calls that read data: `/ext/history-order-page`, `/ext/today-order-page`, `/ext/order-detail`, `/ext/goods/page`, `/ext/goods/sale/page` and `/ext/gravity/open/door/state`. Every other POST is refused before anything is sent.
- **Full Access** signs every GET and every POST under the base URL, including calls that change stock, capacity or goods, or open doors (for example `/ext/aisle/stock/update`, `/ext/aisle/capacity/update`, `/ext/save/goods`, `/ext/gravity/device-open-door`, `/ext/replenish/open/door`).

Anyone who can USE the credential in a workflow can make exactly these calls, in the Micron node and in the HTTP Request node. Share the credential with use-only rights, and only pick Full Access deliberately, for a credential that is used by people and workflows you trust to change data and open doors.

Anyone who can edit the credential can also guess the secret character by character through expressions (`$self`) and the result of the Test button, so keep edit rights with the owner or an administrator.

## Using the credential in the HTTP Request node

The credential can sign requests made by the HTTP Request node, so you can call Micron endpoints the Micron node does not cover.

1. Add an **HTTP Request** node.
2. Set **Authentication** to **Predefined Credential Type** and **Credential Type** to **Micron API**, then pick your credential.
3. Use the base URL `https://micron.weimi24.com/v8/third-center-web` followed by the path, for example `https://micron.weimi24.com/v8/third-center-web/ext/device-info`.
4. For a **GET**, add parameters with **Send Query Parameters** (values must be text, numbers or true/false). They are signed and put in the URL.
5. For a **POST**, use **Send Body** with **JSON**. The body is signed and sent as exactly that text. A POST has no query parameters.

Example: get all aisles of one device.

- Method `GET`
- URL `https://micron.weimi24.com/v8/third-center-web/ext/device-info`
- Send Query Parameters: `deviceCodes` = `12345678`

Example: get orders (a read-only POST).

- Method `POST`
- URL `https://micron.weimi24.com/v8/third-center-web/ext/history-order-page`
- Send Body, JSON: `{ "current": 1, "size": 100, "payStatus": 4, "tradeStartTimeS": "2026-07-01 06:00:00", "tradeStartTimeE": "2026-07-02 05:59:59" }`

## Allow-list

The credential only signs requests that pass these rules. Everything else fails before anything is sent.

- Only `https` to `micron.weimi24.com`, under the path `/v8/third-center-web/`. The address is a constant in the code and cannot be configured.
- Only `GET` and `POST`. A missing method means GET. `PUT`, `DELETE` and others are refused.
- **GET**: any path under the base. Query parameters come from the URL and/or the `qs` option; names may only contain letters, digits and `_`; values must be text, numbers or true/false; a name that appears twice is refused. A GET has no body. The parameters are signed and moved into the URL.
- **POST**: the body is a JSON object (or a JSON string of one). A POST has no query parameters. With Read Only access the path must be one of the read-only calls above; with Full Access any path under the base is allowed.
- Not allowed in the URL: a user name or password, a fragment (`#`), percent codes (`%`), `;`, dot segments (`.` or `..`), backslashes, spaces and control characters. The `uri` option and a `baseURL` for another host are refused.
- Redirects are never followed, so the signature cannot be sent to another address.

For each request `authenticate` builds the `paramJson` (compact JSON, keys sorted alphabetically also when nested, `null` left out) of the query (GET) or the body (POST) and sets the headers `Client-Type: EXTERNAL`, `APP_ID`, `SIGN`, `TIMESTAMP` (UTC ms), `NONCE` and `Content-Type`.

Error messages only contain our own text with the HTTP status or the numeric `code` from Micron, never response text, the App ID or other values from the credential.

## Development

```
npm install
npm run build
npm run lint
npm test
```

The tests only use made-up values and a fake server (nock); nothing goes to Micron. Two tests go through the real n8n http path (`httpRequest` from `@n8n/backend-network`), one for a POST and one for a GET.

## Publishing

Publishing goes through **GitHub Actions with npm provenance**, using the included `.github/workflows/publish.yml`. n8n requires community nodes to be published this way since 1 May 2026 (see the header of `publish.yml`). A plain `npm publish` does not work: `prepublishOnly` (`n8n-node prerelease`) blocks it.

One time:

1. Push this repository to GitHub and set `repository` in `package.json` to it (provenance checks this).
2. On npmjs.com, add the repository and `publish.yml` as a Trusted Publisher for the package. If the package does not exist yet, the very first publication needs a granular access token set as the `NPM_TOKEN` secret in GitHub.

For each version: run `npm run release` locally (lint, build, version, tag, push). Pushing the version tag starts the workflow that publishes. No token is stored in this repository.
