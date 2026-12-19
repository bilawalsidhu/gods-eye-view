- API-key voice, typed chat, places, news and the other key-spending routes
  work behind a reverse proxy you list in `GEV_TRUSTED_PROXY_IPS` by address
  or CIDR block. It may add one `X-Forwarded-For` and one `X-Forwarded-Proto`.
  Other recognized forwarding headers and foreign origins are refused.
  Mistyped entries grant no access. Provider Settings, ChatGPT sign-in and the
  Street View camera fallback still serve only direct requests (VG31OP, #1013).
