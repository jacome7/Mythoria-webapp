# One-click marketing unsubscribe

Deploy the WebApp receiver before Notification Engine starts sending the new headers. Both services use the same Secret Manager version of `SURVEY_LINK_SECRET` with a separate signing prefix. Rotating this key invalidates outstanding signed links.

Notification Engine sends `POST /api/e/one-click?t=<kind>.<uuid>.<signature>` as the HTTPS target for mail clients. The signature is base64url HMAC-SHA256 over `unsubscribe:v1:<kind>.<uuid>`. Treat this URL as a bearer credential. Do not log it.

Mail clients send the form field `List-Unsubscribe=One-Click` without cookies or a login. Successful requests return 204. Leads change to `unsub` and users to `essential`. Repeated requests leave those values unchanged. The existing browser GET links remain available. Previously delivered unsigned links cannot authorize a one-click POST.
