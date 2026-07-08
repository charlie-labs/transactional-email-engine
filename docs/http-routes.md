# HTTP routes

Only `/unsubscribe` is implemented. Unknown paths are checked before methods.

| Request | Behavior |
| --- | --- |
| `GET /unsubscribe?token=…` | Validates token and policy; returns a `200` confirmation form. No provider write. |
| `HEAD /unsubscribe?token=…` | GET validation and status/headers with no body. |
| `POST /unsubscribe` | Requires `token` and `confirm=unsubscribe`; writes configured HubSpot policy and returns generic success. |
| Unsupported method on `/unsubscribe` | `405`, `Method not allowed`, `Allow: GET, HEAD, POST`. |
| Any other path | `404` generic HTML. |

This is a confirmation flow, not RFC one-click unsubscribe: the sender does not emit `List-Unsubscribe-Post`.

The GET page distinguishes selected-subscription and account-wide actions without displaying the address. POST re-verifies the encrypted token and exact policy.

Missing, expired, tampered, legacy, malformed, unscoped, unsupported-version, policy-mismatched, configuration, network, and upstream failures collapse into the same `400` page: “Unable to unsubscribe. The request could not be completed.”

## Response headers

HTML pages include:

```text
Cache-Control: no-store
Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'
Content-Type: text/html; charset=utf-8
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
```

The plain-text `405` includes `Allow`, `Cache-Control`, `Referrer-Policy`, and `X-Content-Type-Options`, but not the HTML CSP. No public origin is committed.
