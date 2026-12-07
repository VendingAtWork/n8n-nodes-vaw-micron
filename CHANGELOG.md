# Changelog

## 0.2.0

- New operation **Get Aisles**: product, capacity and current stock per aisle, read only (`GET /ext/device-info`).
- Credential: new **Access** setting. **Read Only** (default) signs every GET and the POST calls that only read; **Full Access** also signs every other POST under the Micron base URL (stock, capacity, goods, doors).
- The credential can now be used in the HTTP Request node (Predefined Credential Type, Micron API). GET query parameters and POST JSON bodies are signed per request.
- BREAKING: everything is renamed to English. Operation values (`orders`, `aisles`), parameter names (`startDate`, `endDate`, `output`, `deviceCodes`, output values `lines` and `orders`) and output field names (for example `order_id`, `device_code`, `goods_name`, `paid_amount`, `aisle_code`, `stock`) have changed. Workflows built on 0.1.0 must be reconfigured.

## 0.1.0

- First version: Get Orders, with a per-request signed credential.
